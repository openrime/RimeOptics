import { constants as fsConstants } from 'node:fs'
import { lstat, mkdir, open, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execute, runtimeEnvironment, type CommandRecord } from './engine'
import type { Workspace } from './workspace'
import { assertSafeTaskDirectory, assertSafeTaskWrite, createTaskDirectory } from './task-path'
import { sha256 } from './resource-notices'
import {
  buildDefaultToleranceConfig,
  compileKitToleranceSpec,
  computeQuantiles,
  isValueWithinBounds,
  renderToleranceHistogramSvg,
  resolvePhysicalGroupsPartition,
  validateToleranceConfig,
  type SensitivityParameterRow,
  type ToleranceDistributionStage,
  type ToleranceInterventionGroupRow,
  type ToleranceInterventionReport,
  type ToleranceNormalizedReport,
  type ToleranceSampleRecord,
  type ToleranceSpecConfig,
  type ToleranceTier,
} from '../shared/tolerance'

function sameProjectPath(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return process.platform === 'win32'
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b)
}

const SENSOR_MTF_STUDY_PYTHON = `
import copy, csv, json, math, pathlib, sys
import numpy as np
from os_optics.local.json_api import call_method
import os_optics_kit.edit_project as kit_edit

input_path = pathlib.Path(sys.argv[1])
cfg_path = pathlib.Path(sys.argv[2])
out_dir = pathlib.Path(sys.argv[3])
study_kind = sys.argv[4]

base_doc = json.loads(input_path.read_text(encoding='utf-8'))
cfg = json.loads(cfg_path.read_text(encoding='utf-8'))
out_dir.mkdir(parents=True, exist_ok=True)

mtf_cfg = cfg['mtf']
comp_cfg = cfg['compensation']
active_params = [p for p in cfg['parameters'] if p.get('enabled')]

obs_id = mtf_cfg['observationId']
freq = float(mtf_cfg['frequencyCycPerMm'])
min_mtf = float(mtf_cfg['minimumMtf'])
max_mtf = float(mtf_cfg.get('maximumMtf', 1.0))
angles = [float(a) for a in mtf_cfg['fieldAnglesDeg']]
wls = sorted(list({round(float(w), 6): float(w) for w in mtf_cfg['wavelengthsNm']}.values()))
ref_wl = float(mtf_cfg['referenceWavelengthNm'])
pupil_samples = int(mtf_cfg['pupilSamples'])
stop_id = mtf_cfg.get('stopSurfaceId')

comp_shifts = []
eval_shifts = [0.0]
if study_kind == 'tolerance' and comp_cfg.get('enabled'):
    lo, hi = float(comp_cfg['focusShimBoundsMm'][0]), float(comp_cfg['focusShimBoundsMm'][1])
    steps = max(3, int(comp_cfg.get('focusShimSteps', 9)))
    raw_grid = [
        lo if k == 0 else (hi if k == steps - 1 else lo + (hi - lo) * k / (steps - 1))
        for k in range(steps)
    ]
    grid = [min(hi, max(lo, x)) for x in raw_grid]
    if lo <= 0.0 <= hi and all(x != 0.0 for x in grid):
        grid.append(0.0)
    comp_shifts = sorted(set(grid))
    eval_shifts = sorted(set([0.0] + comp_shifts))

def apply_perturbations(doc, deltas):
    ops = []
    for p in active_params:
        name = p['name']
        delta = float(deltas.get(name, 0.0))
        kind = p['kind']
        if kind in ('surface_radius', 'surface_vertex_z'):
            if not p.get('modelId') or p.get('surfaceIndex') is None or p.get('nominalValue') is None:
                raise ValueError(f"Surface parameter '{name}' is missing modelId, surfaceIndex, or nominalValue.")
        else:
            if not p.get('instanceId'):
                raise ValueError(f"Component parameter '{name}' is missing instanceId.")
        if abs(delta) <= 1e-15:
            continue
        if kind == 'surface_radius':
            nom = float(p['nominalValue'])
            ops.append({
                'op': 'set_optical_model_value',
                'model_id': p['modelId'],
                'path': f"/surfaces/{int(p['surfaceIndex'])}/radius_mm",
                'value': nom + delta,
            })
        elif kind == 'surface_vertex_z':
            nom = float(p['nominalValue'])
            ops.append({
                'op': 'set_optical_model_value',
                'model_id': p['modelId'],
                'path': f"/surfaces/{int(p['surfaceIndex'])}/vertex_z_mm",
                'value': nom + delta,
            })
        elif kind == 'component_axial':
            cid = p['instanceId']
            ops.append({
                'op': 'transform',
                'selector': {'ids': [cid]},
                'frame': {'component': cid},
                'translation_mm': [0.0, 0.0, delta],
            })
        elif kind == 'component_decenter_x':
            cid = p['instanceId']
            ops.append({
                'op': 'transform',
                'selector': {'ids': [cid]},
                'frame': {'component': cid},
                'translation_mm': [delta, 0.0, 0.0],
            })
        elif kind == 'component_decenter_y':
            cid = p['instanceId']
            ops.append({
                'op': 'transform',
                'selector': {'ids': [cid]},
                'frame': {'component': cid},
                'translation_mm': [0.0, delta, 0.0],
            })
        elif kind in ('component_tilt_x', 'component_tilt_y'):
            cid = p['instanceId']
            axis = [1.0, 0.0, 0.0] if kind == 'component_tilt_x' else [0.0, 1.0, 0.0]
            ops.append({
                'op': 'transform',
                'selector': {'ids': [cid]},
                'frame': {'component': cid},
                'pivot': 'frame_origin',
                'rotation': {'axis': axis, 'angle_deg': delta},
            })
    if not ops:
        return doc
    edited = kit_edit.apply_edits(doc, ops, validate=True)
    return edited['project']

def auto_find_stop(doc):
    for comp in (doc.get('components') or []):
        cid = comp.get('instance_id')
        mid = comp.get('optical_model_id')
        if not cid or not mid:
            continue
        for m in (doc.get('optical_models') or []):
            if m.get('model_id') != mid:
                continue
            mod = m.get('model') or {}
            if mod.get('model_kind') == 'APERTURE_STOP':
                return None
            if mod.get('model_kind') == 'COMPOUND':
                for mem in (mod.get('members') or []):
                    cm = next((x for x in (doc.get('optical_models') or []) if x.get('model_id') == mem.get('model_id')), None)
                    if cm and (cm.get('model') or {}).get('model_kind') == 'APERTURE_STOP':
                        return None
    for comp in (doc.get('components') or []):
        cid = comp.get('instance_id')
        mid = comp.get('optical_model_id')
        if not cid or not mid:
            continue
        m = next((x for x in (doc.get('optical_models') or []) if x.get('model_id') == mid), None)
        mod = (m or {}).get('model') or {}
        if mod.get('model_kind') == 'SURFACE_SEQUENCE' and (mod.get('surfaces') or []):
            sid = mod['surfaces'][0].get('surface_id') or 'S1'
            return f"{cid}/{sid}"
        if mod.get('model_kind') == 'COMPOUND':
            for mem in (mod.get('members') or []):
                cm = next((x for x in (doc.get('optical_models') or []) if x.get('model_id') == mem.get('model_id')), None)
                cmod = (cm or {}).get('model') or {}
                if cmod.get('model_kind') == 'SURFACE_SEQUENCE' and (cmod.get('surfaces') or []):
                    sid = cmod['surfaces'][0].get('surface_id') or 'S1'
                    return f"{cid}/{mem.get('member_id')}-{sid}"
    return None

effective_stop = stop_id or auto_find_stop(base_doc)

def evaluate_worst_mtf(doc, eval_shifts):
    p_lo = max(17, min(65, pupil_samples))
    p_hi = min(129, max(p_lo + 16, p_lo * 2 - 1))
    sreq = {
        'schema_version': '1.0',
        'observation_id': obs_id,
        'spectrum': [{'wavelength_nm': w, 'weight': 2.0 if abs(w - ref_wl) < 1.0 else 1.0} for w in wls],
        'reference_wavelength_nm': ref_wl,
        'fields': [{'field_id': f'f{idx}', 'angle_deg': ang, 'azimuth_deg': 0.0} for idx, ang in enumerate(angles)],
        'frequencies_cyc_per_mm': [freq],
        'pupil_samples': [p_lo, p_hi],
        'convergence': {'mtf_absolute': 0.025, 'relative_illumination_absolute': 0.05},
        'relative_illumination': False,
        'bulk_loss': False,
        'sensor_shifts_mm': eval_shifts,
    }
    if effective_stop:
        sreq['stop_surface_id'] = effective_stop
    ans, _ = call_method('sensor_imaging', {'document': doc, 'request': sreq})
    if not isinstance(ans, dict) or ans.get('ok') is False:
        err = (ans or {}).get('error') or {}
        code = err.get('code') if isinstance(err, dict) else 'EVAL_FAILED'
        msg = err.get('message') if isinstance(err, dict) else str(err)
        return {'ok': False, 'code': str(code or 'EVAL_FAILED'), 'message': str(msg or 'sensor_imaging refused')}
    by_shift = {}
    pos_list = ans.get('positions') or []
    for idx_pos, sh_expected in enumerate(eval_shifts):
        pos_entry = pos_list[idx_pos] if idx_pos < len(pos_list) else None
        if not isinstance(pos_entry, dict):
            by_shift[sh_expected] = None
            continue
        vals = []
        missing = False
        for fld in (pos_entry.get('fields') or []):
            mtf_list = fld.get('mtf') or []
            if not mtf_list:
                missing = True
                break
            m0 = mtf_list[0]
            mv = ((m0.get('meridional') or {}).get('value'))
            sv = ((m0.get('sagittal') or {}).get('value'))
            if isinstance(mv, (int, float)) and isinstance(sv, (int, float)) and math.isfinite(mv) and math.isfinite(sv):
                vals.append(min(float(mv), float(sv)))
            else:
                missing = True
                break
        by_shift[sh_expected] = min(vals) if (vals and not missing) else None
    return {'ok': True, 'by_shift': by_shift}

nom_eval = evaluate_worst_mtf(base_doc, [0.0])
nominal_val = nom_eval['by_shift'].get(0.0) if nom_eval.get('ok') else None

if study_kind == 'sensitivity':
    rows = []
    for p in active_params:
        scale = float(p['scale'])
        h = max(1e-4, scale * 0.25)
        try:
            ep = evaluate_worst_mtf(apply_perturbations(base_doc, {p['name']: +h}), [0.0])
            em = evaluate_worst_mtf(apply_perturbations(base_doc, {p['name']: -h}), [0.0])
        except Exception:
            ep = {'ok': False}
            em = {'ok': False}
        fp = ep['by_shift'].get(0.0) if ep.get('ok') else None
        fm = em['by_shift'].get(0.0) if em.get('ok') else None
        flags = []
        if fp is not None and fm is not None and nominal_val is not None:
            deriv = (fp - fm) / (2.0 * h)
            sec_diff = (fp - 2.0 * nominal_val + fm) / (h * h)
            lin = abs(deriv) * scale
            quad = 0.5 * abs(sec_diff) * (scale ** 2)
            taylor = lin + quad
            if quad > lin and quad > 1e-4:
                flags.append('NEAR_EXTREMUM')
        else:
            deriv = None
            sec_diff = None
            lin = None
            quad = None
            taylor = None
            flags.append('PARTIAL_DOMAIN')
        rows.append({
            'parameter': p['name'],
            'label': p['label'],
            'derivative': deriv,
            'secondDifference': sec_diff,
            'scale': scale,
            'linearTerm': lin,
            'quadraticTerm': quad,
            'taylorChangeAtScale': taylor,
            'unit': f"MTF/{p['unit']}",
            'method': 'central',
            'flags': flags,
        })
    rows.sort(key=lambda r: -(r['taylorChangeAtScale'] if r['taylorChangeAtScale'] is not None else -1.0))
    for idx, r in enumerate(rows):
        r['rank'] = idx + 1
    summary = {
        'schema': 'rimeoptics.sensor_mtf_sensitivity',
        'schema_version': 1,
        'nominal_value': nominal_val,
        'frequency_cyc_per_mm': freq,
        'rows': rows,
    }
    (out_dir / 'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    sys.stdout.write(json.dumps(summary, ensure_ascii=True))
    sys.exit(0)

seed = int(cfg['seed'])
n_samples = int(cfg['samples'])

def draw_samples(rng_seed):
    rng = np.random.Generator(np.random.PCG64(rng_seed))
    use_pg = bool(cfg.get('usePhysicalGroups')) or bool(cfg.get('physicalGroups'))
    pg_list = cfg.get('ResolvedPhysicalGroups') or cfg.get('physicalGroups') or []
    drawn = []
    for _ in range(n_samples):
        vec = {}
        if use_pg and pg_list:
            for g in pg_list:
                kind = g.get('kind', 'shared')
                lim = float(g.get('limit', 0.0))
                dist = g.get('distribution') or {'kind': 'uniform'}
                dk = dist.get('kind', 'uniform')
                tsig = float(dist.get('truncateSigma', 2.0))
                ch = g.get('channels') or {}
                if kind == 'radial':
                    if dk == 'uniform':
                        rad = math.sqrt(float(rng.uniform(0.0, 1.0)))
                        ang = float(rng.uniform(0.0, 2.0 * math.pi))
                        zx, zy = rad * math.cos(ang), rad * math.sin(ang)
                    else:
                        zx, zy = 0.0, 0.0
                        for _try in range(64):
                            cx = float(rng.normal(0.0, 1.0 / max(0.5, tsig)))
                            cy = float(rng.normal(0.0, 1.0 / max(0.5, tsig)))
                            if cx * cx + cy * cy <= 1.0:
                                zx, zy = cx, cy
                                break
                        else:
                            nrm = math.hypot(cx, cy) or 1.0
                            zx, zy = cx / nrm, cy / nrm
                    for nm in (ch.get('x') or []):
                        vec[nm] = zx * lim
                    for nm in (ch.get('y') or []):
                        vec[nm] = zy * lim
                else:
                    if dk == 'uniform':
                        z = float(rng.uniform(-1.0, 1.0))
                    else:
                        z = max(-1.0, min(1.0, float(rng.normal(0.0, 1.0 / max(0.5, tsig)))))
                    for names in ch.values():
                        for nm in (names or []):
                            vec[nm] = z * lim
            for p in active_params:
                vec.setdefault(p['name'], 0.0)
        else:
            for p in active_params:
                b = float(p['bound'])
                if p['distribution'] == 'uniform':
                    val = float(rng.uniform(-b, b))
                else:
                    sig = float(p['sigmaOrHalfWidth'])
                    val = float(rng.normal(0.0, sig))
                    val = max(-b, min(b, val))
                vec[p['name']] = val
        drawn.append(vec)
    return drawn

sample_vectors = draw_samples(seed)
seed_verified = False
if cfg.get('verifySeed'):
    replay = draw_samples(seed)
    if replay != sample_vectors:
        raise RuntimeError('PCG64 seed verification mismatch.')
    seed_verified = True

records = []
csv_rows = []
for idx, vec in enumerate(sample_vectors):
    s_idx = idx + 1
    try:
        cand = apply_perturbations(base_doc, vec)
        ev = evaluate_worst_mtf(cand, eval_shifts)
    except Exception as exc:
        ev = {'ok': False, 'code': 'MODEL_EDIT_OUT_OF_BOUNDS', 'message': str(exc)}
    if not ev.get('ok'):
        code = ev.get('code', '')
        outcome = 'OUT_OF_MODEL' if 'MODEL' in code or 'CLIP' in code or 'PUPIL' in code else 'ERROR'
        rec = {
            'sampleIndex': s_idx,
            'outcome': outcome,
            'asBuiltValue': None,
            'compensatedValue': None,
            'bestShiftMm': None,
            'perturbations': vec,
            'reason': ev.get('message'),
        }
    else:
        by_sh = ev['by_shift']
        as_built = by_sh.get(0.0)
        best_sh = None
        best_val = None
        if comp_cfg.get('enabled'):
            lo_b, hi_b = float(comp_cfg['focusShimBoundsMm'][0]), float(comp_cfg['focusShimBoundsMm'][1])
            for sh in comp_shifts:
                if sh < lo_b or sh > hi_b:
                    continue
                v = by_sh.get(sh)
                if v is not None and (best_val is None or v > best_val):
                    best_val = v
                    best_sh = sh
        judged = best_val if comp_cfg.get('enabled') else as_built
        if judged is None:
            outcome = 'OUT_OF_MODEL'
        elif min_mtf - 1e-12 <= judged <= max_mtf + 1e-12:
            outcome = 'PASS'
        else:
            outcome = 'FAIL'
        rec = {
            'sampleIndex': s_idx,
            'outcome': outcome,
            'asBuiltValue': as_built,
            'compensatedValue': best_val if comp_cfg.get('enabled') else None,
            'bestShiftMm': best_sh if comp_cfg.get('enabled') else None,
            'perturbations': vec,
        }
    records.append(rec)
    row_dict = {'sample_index': s_idx, 'outcome': rec['outcome'], 'as_built_mtf': rec['asBuiltValue'], 'compensated_mtf': rec['compensatedValue'], 'best_shift_mm': rec['bestShiftMm']}
    for p in active_params:
        row_dict[p['name']] = vec[p['name']]
    csv_rows.append(row_dict)

with (out_dir / 'samples.csv').open('w', newline='', encoding='utf-8') as fh:
    fieldnames = ['sample_index', 'outcome', 'as_built_mtf', 'compensated_mtf', 'best_shift_mm'] + [p['name'] for p in active_params]
    writer = csv.DictWriter(fh, fieldnames=fieldnames)
    writer.writeheader()
    writer.writerows(csv_rows)

summary = {
    'schema': 'rimeoptics.sensor_mtf_tolerance',
    'schema_version': 1,
    'seed': seed,
    'seed_verified': seed_verified,
    'requested_samples': n_samples,
    'frequency_cyc_per_mm': freq,
    'bounds': {'minimum': min_mtf, 'maximum': max_mtf},
    'nominal_value': nominal_val,
    'records': records,
}
(out_dir / 'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
sys.stdout.write(json.dumps(summary, ensure_ascii=True))
`

const SENSOR_MTF_INTERVENE_PYTHON = `
import json, math, sys
from pathlib import Path
from os_optics.local.json_api import call_method
import os_optics_kit.edit_project as kit_edit

input_path = Path(sys.argv[1])
cfg_path = Path(sys.argv[2])
tol_summary_path = Path(sys.argv[3])
groups_path = Path(sys.argv[4])
out_dir = Path(sys.argv[5])
out_dir.mkdir(parents=True, exist_ok=True)

base_doc = json.loads(input_path.read_text(encoding='utf-8'))
cfg = json.loads(cfg_path.read_text(encoding='utf-8'))
tol_summary = json.loads(tol_summary_path.read_text(encoding='utf-8'))
groups_doc = json.loads(groups_path.read_text(encoding='utf-8'))['groups']

mtf_cfg = cfg['mtf']
comp_cfg = cfg['compensation']
active_params = [p for p in cfg['parameters'] if p.get('enabled')]
obs_id = mtf_cfg['observationId']
freq = float(mtf_cfg['frequencyCycPerMm'])
min_mtf = float(mtf_cfg['minimumMtf'])
max_mtf = float(mtf_cfg.get('maximumMtf', 1.0))
angles = [float(a) for a in mtf_cfg['fieldAnglesDeg']]
wls = sorted(list({round(float(w), 6): float(w) for w in mtf_cfg['wavelengthsNm']}.values()))
ref_wl = float(mtf_cfg['referenceWavelengthNm'])
pupil_samples = int(mtf_cfg['pupilSamples'])
stop_id = mtf_cfg.get('stopSurfaceId')

eval_shifts = []
if comp_cfg.get('enabled'):
    lo, hi = float(comp_cfg['focusShimBoundsMm'][0]), float(comp_cfg['focusShimBoundsMm'][1])
    steps = max(3, int(comp_cfg.get('focusShimSteps', 9)))
    raw_grid = [
        lo if k == 0 else (hi if k == steps - 1 else lo + (hi - lo) * k / (steps - 1))
        for k in range(steps)
    ]
    eval_shifts = sorted(set(min(hi, max(lo, x)) for x in raw_grid))
    if lo <= 0.0 <= hi and all(x != 0.0 for x in eval_shifts):
        eval_shifts = sorted(set(eval_shifts + [0.0]))
else:
    eval_shifts = [0.0]

def auto_find_stop(doc):
    for comp in (doc.get('components') or []):
        cid, mid = comp.get('instance_id'), comp.get('optical_model_id')
        if not cid or not mid:
            continue
        m = next((x for x in (doc.get('optical_models') or []) if x.get('model_id') == mid), None)
        mod = (m or {}).get('model') or {}
        if mod.get('model_kind') == 'APERTURE_STOP':
            return None
        if mod.get('model_kind') == 'COMPOUND':
            for mem in (mod.get('members') or []):
                cm = next((x for x in (doc.get('optical_models') or []) if x.get('model_id') == mem.get('model_id')), None)
                if cm and (cm.get('model') or {}).get('model_kind') == 'APERTURE_STOP':
                    return None
    for comp in (doc.get('components') or []):
        cid, mid = comp.get('instance_id'), comp.get('optical_model_id')
        if not cid or not mid:
            continue
        m = next((x for x in (doc.get('optical_models') or []) if x.get('model_id') == mid), None)
        mod = (m or {}).get('model') or {}
        if mod.get('model_kind') == 'SURFACE_SEQUENCE' and (mod.get('surfaces') or []):
            return f"{cid}/{mod['surfaces'][0].get('surface_id') or 'S1'}"
        if mod.get('model_kind') == 'COMPOUND':
            for mem in (mod.get('members') or []):
                cm = next((x for x in (doc.get('optical_models') or []) if x.get('model_id') == mem.get('model_id')), None)
                cmod = (cm or {}).get('model') or {}
                if cmod.get('model_kind') == 'SURFACE_SEQUENCE' and (cmod.get('surfaces') or []):
                    return f"{cid}/{mem.get('member_id')}-{cmod['surfaces'][0].get('surface_id') or 'S1'}"
    return None

effective_stop = stop_id or auto_find_stop(base_doc)

def apply_perturbations(doc, deltas):
    ops = []
    for p in active_params:
        delta = float(deltas.get(p['name'], 0.0))
        if abs(delta) <= 1e-15:
            continue
        kind = p['kind']
        if kind == 'surface_radius':
            ops.append({'op': 'set_optical_model_value', 'model_id': p['modelId'], 'path': f"/surfaces/{int(p['surfaceIndex'])}/radius_mm", 'value': float(p['nominalValue']) + delta})
        elif kind == 'surface_vertex_z':
            ops.append({'op': 'set_optical_model_value', 'model_id': p['modelId'], 'path': f"/surfaces/{int(p['surfaceIndex'])}/vertex_z_mm", 'value': float(p['nominalValue']) + delta})
        elif kind == 'component_axial':
            cid = p['instanceId']
            ops.append({'op': 'transform', 'selector': {'ids': [cid]}, 'frame': {'component': cid}, 'translation_mm': [0.0, 0.0, delta]})
        elif kind == 'component_decenter_x':
            cid = p['instanceId']
            ops.append({'op': 'transform', 'selector': {'ids': [cid]}, 'frame': {'component': cid}, 'translation_mm': [delta, 0.0, 0.0]})
        elif kind == 'component_decenter_y':
            cid = p['instanceId']
            ops.append({'op': 'transform', 'selector': {'ids': [cid]}, 'frame': {'component': cid}, 'translation_mm': [0.0, delta, 0.0]})
        elif kind in ('component_tilt_x', 'component_tilt_y'):
            cid = p['instanceId']
            axis = [1.0, 0.0, 0.0] if kind == 'component_tilt_x' else [0.0, 1.0, 0.0]
            ops.append({'op': 'transform', 'selector': {'ids': [cid]}, 'frame': {'component': cid}, 'pivot': 'frame_origin', 'rotation': {'axis': axis, 'angle_deg': delta}})
    return kit_edit.apply_edits(doc, ops, validate=True)['project'] if ops else doc

def eval_sample(doc):
    p_lo = max(17, min(65, pupil_samples))
    p_hi = min(129, max(p_lo + 16, p_lo * 2 - 1))
    sreq = {
        'schema_version': '1.0',
        'observation_id': obs_id,
        'spectrum': [{'wavelength_nm': w, 'weight': 2.0 if abs(w - ref_wl) < 1.0 else 1.0} for w in wls],
        'reference_wavelength_nm': ref_wl,
        'fields': [{'field_id': f'f{idx}', 'angle_deg': ang, 'azimuth_deg': 0.0} for idx, ang in enumerate(angles)],
        'frequencies_cyc_per_mm': [freq],
        'pupil_samples': [p_lo, p_hi],
        'convergence': {'mtf_absolute': 0.025, 'relative_illumination_absolute': 0.05},
        'relative_illumination': False,
        'bulk_loss': False,
        'sensor_shifts_mm': eval_shifts,
    }
    if effective_stop:
        sreq['stop_surface_id'] = effective_stop
    ans, _ = call_method('sensor_imaging', {'document': doc, 'request': sreq})
    if not isinstance(ans, dict) or ans.get('ok') is False:
        return None
    best = None
    for pos in (ans.get('positions') or []):
        vals = []
        ok = True
        for fld in (pos.get('fields') or []):
            ml = fld.get('mtf') or []
            if not ml:
                ok = False; break
            mv = (ml[0].get('meridional') or {}).get('value')
            sv = (ml[0].get('sagittal') or {}).get('value')
            if isinstance(mv, (int, float)) and isinstance(sv, (int, float)) and math.isfinite(mv) and math.isfinite(sv):
                vals.append(min(float(mv), float(sv)))
            else:
                ok = False; break
        if ok and vals:
            v = min(vals)
            if best is None or v > best:
                best = v
    return best

records = tol_summary.get('records') or []
n_req = max(1, int(tol_summary.get('requested_samples') or len(records) or 1))
base_vals = []
base_pass = 0
for rec in records:
    v = rec.get('compensatedValue') if comp_cfg.get('enabled') else rec.get('asBuiltValue')
    if isinstance(v, (int, float)) and math.isfinite(v):
        base_vals.append(float(v))
        if min_mtf - 1e-12 <= float(v) <= max_mtf + 1e-12:
            base_pass += 1

def median_of(arr):
    if not arr:
        return None
    s = sorted(arr)
    m = len(s) // 2
    return s[m] if len(s) % 2 == 1 else 0.5 * (s[m - 1] + s[m])

base_med = median_of(base_vals)
base_frac = base_pass / n_req

rows = []
for gid, reset_names in groups_doc.items():
    if gid == 'control' or not reset_names:
        continue
    reset_set = set(reset_names)
    ivals = []
    ipass = 0
    deltas = []
    for rec in records:
        pert = dict(rec.get('perturbations') or {})
        for nm in reset_set:
            pert[nm] = 0.0
        try:
            v = eval_sample(apply_perturbations(base_doc, pert))
        except Exception:
            v = None
        if isinstance(v, (int, float)) and math.isfinite(v):
            ivals.append(float(v))
            if min_mtf - 1e-12 <= float(v) <= max_mtf + 1e-12:
                ipass += 1
            bv = rec.get('compensatedValue') if comp_cfg.get('enabled') else rec.get('asBuiltValue')
            if isinstance(bv, (int, float)) and math.isfinite(bv):
                deltas.append(float(v) - float(bv))
    ifrac = ipass / n_req
    rows.append({
        'groupId': gid,
        'label': gid,
        'members': list(reset_names),
        'baselinePassFraction': base_frac,
        'intervenedPassFraction': ifrac,
        'yieldGain': ifrac - base_frac,
        'baselineMedian': base_med,
        'intervenedMedian': median_of(ivals),
        'meanImprovement': (sum(deltas) / len(deltas)) if deltas else None,
        'status': 'COMPLETED',
    })

rows.sort(key=lambda r: (-(r['yieldGain'] or 0.0), -(r['meanImprovement'] or 0.0)))
out = {'schema': 'rimeoptics.tolerance_intervene', 'rows': rows}
(out_dir / 'summary.json').write_text(json.dumps(out, indent=2), encoding='utf-8')
sys.stdout.write(json.dumps(out, ensure_ascii=True))
`

export class ToleranceService {
  private lastToleranceTaskId: string | null = null
  private lastSensitivityTaskId: string | null = null

  constructor(readonly workspace: Workspace) {}

  latestTaskIds(): { toleranceTaskId: string | null; sensitivityTaskId: string | null } {
    return {
      toleranceTaskId: this.lastToleranceTaskId,
      sensitivityTaskId: this.lastSensitivityTaskId,
    }
  }

  defaultConfig(tier: ToleranceTier = 'standard'): ToleranceSpecConfig {
    const store = this.workspace.store
    if (!store.loaded) throw new Error('Open a project first.')
    return buildDefaultToleranceConfig(store.snapshot().text, tier)
  }

  private async fileBytes(directory: string, name: string): Promise<Buffer> {
    const resources = dirname(this.workspace.store.path!)
    const path = join(directory, name)
    await assertSafeTaskWrite(resources, path)
    const before = await lstat(path)
    if (!before.isFile() || before.size > 16 * 1024 * 1024) {
      throw new Error('Tolerance study artifact exceeds limits.')
    }
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
    const handle = await open(path, flags)
    try {
      const opened = await handle.stat()
      const unchanged = (stat: typeof before) =>
        stat.isFile() &&
        stat.dev === before.dev &&
        stat.ino === before.ino &&
        stat.size === before.size &&
        stat.mtimeMs === before.mtimeMs &&
        stat.ctimeMs === before.ctimeMs
      if (!unchanged(opened) || opened.size > 16 * 1024 * 1024) {
        throw new Error('Tolerance artifact changed while being opened.')
      }
      const bytes = Buffer.alloc(opened.size + 1)
      let length = 0
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
        if (bytesRead === 0) break
        length += bytesRead
      }
      if (length !== opened.size || !unchanged(await handle.stat())) {
        throw new Error('Tolerance artifact changed while being read.')
      }
      await assertSafeTaskWrite(resources, path)
      if (!unchanged(await lstat(path))) {
        throw new Error('Tolerance artifact changed while being read.')
      }
      return bytes.subarray(0, length)
    } finally {
      await handle.close()
    }
  }

  private async file(directory: string, name: string): Promise<string> {
    return (await this.fileBytes(directory, name)).toString('utf8')
  }

  async runSensitivity(
    rawConfig: unknown,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<ToleranceNormalizedReport> {
    return this.executeStudy('sensitivity', validateToleranceConfig(rawConfig), progress, signal)
  }

  async runTolerance(
    rawConfig: unknown,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<ToleranceNormalizedReport> {
    return this.executeStudy('tolerance', validateToleranceConfig(rawConfig), progress, signal)
  }

  private async executeStudy(
    kind: 'tolerance' | 'sensitivity',
    config: ToleranceSpecConfig,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<ToleranceNormalizedReport> {
    const store = this.workspace.store
    if (!store.loaded || !store.path) throw new Error('Open a project first.')
    const engine = this.workspace.engine
    await engine.doctor()
    const environment = await engine.activeEnvironment()
    const inputBytes = store.bytes()
    const inputHash = sha256(inputBytes)
    const doc = JSON.parse(store.snapshot().text)

    // Auto-fallback to sensor-mtf if kit-targets was selected on a project with zero targets
    const effectiveMode = config.mode === 'kit-targets' && (!Array.isArray(doc?.targets) || doc.targets.length === 0)
      ? 'sensor-mtf'
      : config.mode
    const effectiveConfig: ToleranceSpecConfig = { ...config, mode: effectiveMode }

    const taskId = randomUUID()
    const projectDir = dirname(store.path)
    const directory = await createTaskDirectory(projectDir, taskId)
    const studyDir = join(directory, 'study')
    const put = async (name: string, data: unknown) => {
      const file = join(directory, name)
      await assertSafeTaskWrite(projectDir, file)
      await writeFile(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2))
    }

    await put('input.json', inputBytes.toString('utf8'))
    await put('metadata.json', {
      kind,
      mode: effectiveMode,
      project: store.path,
      inputSha256: inputHash,
      environmentId: environment.envId,
      environmentRoot: environment.root,
    })
    await put('config.json', {
      ...effectiveConfig,
      ...((effectiveConfig.usePhysicalGroups || (effectiveConfig.physicalGroups?.length ?? 0) > 0)
        ? {
            ResolvedPhysicalGroups: resolvePhysicalGroupsPartition(
              effectiveConfig.parameters.filter(p => p.enabled),
              effectiveConfig.physicalGroups,
            ),
          }
        : {}),
    })

    const pythonExe = join(environment.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const commands: CommandRecord[] = []
    let report: ToleranceNormalizedReport

    try {
      if (effectiveMode === 'kit-targets') {
        const kitSpec = compileKitToleranceSpec(effectiveConfig, kind, doc)
        await put('request.json', kitSpec)
        const args = kind === 'sensitivity'
          ? ['-I', '-m', 'os_optics_kit', 'sensitivity', join(directory, 'request.json'), '--out', studyDir, '--base', join(directory, 'input.json'), '--no-plots', '--no-report']
          : ['-I', '-m', 'os_optics_kit', 'tolerance', join(directory, 'request.json'), '--out', studyDir, '--base', join(directory, 'input.json'), '--no-plots', '--no-report', '--workers', String(effectiveConfig.workers)]
        const cmd = await execute(pythonExe, args, directory, runtimeEnvironment(environment.root), progress, signal)
        commands.push(cmd)
        let seedVerified = false
        if (!cmd.cancelled && kind === 'tolerance' && [0, 1].includes(cmd.exitCode ?? -1) && effectiveConfig.verifySeed) {
          const verifyCmd = await execute(
            pythonExe,
            ['-I', '-m', 'os_optics_kit', 'tolerance', '--verify-seed', studyDir],
            directory,
            runtimeEnvironment(environment.root),
            progress,
            signal,
          )
          commands.push(verifyCmd)
          if (verifyCmd.exitCode !== 0) {
            throw new Error(`PCG64 seed verification failed: ${verifyCmd.stderr || verifyCmd.stdout}`)
          }
          seedVerified = true
        }
        await put('commands.json', commands)
        if (cmd.cancelled) throw Object.assign(new Error('Study was cancelled.'), { name: 'AbortError' })
        if (cmd.truncated) throw new Error('Kit study output exceeded safety limits.')
        const validExit = kind === 'tolerance' ? [0, 1].includes(cmd.exitCode ?? -1) : [0, 2].includes(cmd.exitCode ?? -1)
        if (!validExit) {
          throw new Error((cmd.stderr.trim() || cmd.stdout.trim() || `Kit ${kind} refused (exit ${cmd.exitCode}).`).slice(0, 2000))
        }
        const summary = JSON.parse(await this.file(studyDir, 'summary.json'))
        report = kind === 'tolerance'
          ? this.normalizeKitTolerance(taskId, inputHash, cmd.exitCode, effectiveConfig, doc, summary, seedVerified)
          : this.normalizeKitSensitivity(taskId, inputHash, cmd.exitCode, effectiveConfig, summary)
      } else {
        await mkdir(studyDir, { recursive: true })
        const cmd = await execute(
          pythonExe,
          ['-I', '-c', SENSOR_MTF_STUDY_PYTHON, join(directory, 'input.json'), join(directory, 'config.json'), studyDir, kind],
          directory,
          runtimeEnvironment(environment.root),
          progress,
          signal,
        )
        commands.push(cmd)
        await put('commands.json', commands)
        if (cmd.cancelled) throw Object.assign(new Error('Study was cancelled.'), { name: 'AbortError' })
        if (cmd.truncated) throw new Error('Sensor MTF study output exceeded safety limits.')
        if (cmd.exitCode !== 0) {
          throw new Error((cmd.stderr.trim() || cmd.stdout.trim() || `Sensor MTF ${kind} failed (exit ${cmd.exitCode}).`).slice(0, 2000))
        }
        const summary = JSON.parse(await this.file(studyDir, 'summary.json'))
        report = kind === 'tolerance'
          ? this.normalizeSensorMtfTolerance(taskId, inputHash, cmd.exitCode, effectiveConfig, summary)
          : this.normalizeSensorMtfSensitivity(taskId, inputHash, cmd.exitCode, effectiveConfig, summary)
      }
    } catch (e) {
      const wasCancelled = (e as { name?: string })?.name === 'AbortError' || signal?.aborted === true
      report = {
        taskId,
        kind,
        mode: effectiveMode,
        tier: effectiveConfig.tier,
        inputSha256: inputHash,
        execution: 'failed',
        exitCode: commands.at(-1)?.exitCode ?? null,
        error: wasCancelled ? `${kind} study was cancelled.` : (e instanceof Error ? e.message : `${kind} study failed.`),
        ...(wasCancelled ? { cancelled: true } : {}),
        metricId: effectiveConfig.targetId ?? 'mtf',
        metricLabel: effectiveMode === 'sensor-mtf'
          ? `Worst-field MTF @ ${effectiveConfig.mtf.frequencyCycPerMm} lp/mm`
          : (effectiveConfig.targetId ?? 'target'),
        unit: effectiveMode === 'sensor-mtf' ? 'MTF' : '',
        seed: effectiveConfig.seed,
        requestedSamples: effectiveConfig.samples,
        evaluatedSamples: 0,
        bounds: { minimum: null, maximum: null },
        nominalValue: null,
        counts: { pass: 0, fail: 0, error: 0, outOfModel: 0, other: 0 },
        passFraction: 0,
        config: effectiveConfig,
        rawSummary: null,
      }
    }

    await put('tolerance-report.json', report)
    if (report.execution === 'completed') {
      if (kind === 'tolerance') this.lastToleranceTaskId = taskId
      else this.lastSensitivityTaskId = taskId
    }
    return report
  }

  private normalizeKitSensitivity(
    taskId: string,
    inputSha256: string,
    exitCode: number | null,
    config: ToleranceSpecConfig,
    summary: any,
  ): ToleranceNormalizedReport {
    const rawList: any[] = Array.isArray(summary?.sensitivities) ? summary.sensitivities : []
    const targetId = config.targetId ?? String(summary?.selected_targets?.[0] ?? rawList[0]?.target ?? 'target')
    const filtered = rawList.filter(r => !r?.target || r.target === targetId)
    const labelMap = new Map(config.parameters.map(p => [p.name, p.label]))

    const rows: SensitivityParameterRow[] = filtered.map((item, idx) => {
      const paramName = String(item.parameter ?? `p${idx + 1}`)
      const scale = typeof item.scale === 'number' && Number.isFinite(item.scale) ? item.scale : 1
      const deriv = typeof item.derivative === 'number' && Number.isFinite(item.derivative) ? item.derivative : null
      const sec = typeof item.second_difference === 'number' && Number.isFinite(item.second_difference) ? item.second_difference : null
      const linearTerm = deriv !== null ? Math.abs(deriv) * scale : null
      const quadraticTerm = typeof item.second_order_at_scale === 'number' && Number.isFinite(item.second_order_at_scale)
        ? Math.abs(item.second_order_at_scale)
        : (sec !== null ? 0.5 * Math.abs(sec) * scale * scale : null)
      const taylor = typeof item.taylor_change_at_scale === 'number' && Number.isFinite(item.taylor_change_at_scale)
        ? item.taylor_change_at_scale
        : (linearTerm !== null ? linearTerm + (quadraticTerm ?? 0) : null)
      return {
        parameter: paramName,
        label: labelMap.get(paramName) ?? paramName,
        rank: typeof item.rank === 'number' ? item.rank : idx + 1,
        derivative: deriv,
        secondDifference: sec,
        scale,
        linearTerm,
        quadraticTerm,
        taylorChangeAtScale: taylor,
        unit: String(item.derivative_unit ?? item.target_unit ?? ''),
        method: String(item.method ?? 'central'),
        flags: Array.isArray(item.flags) ? item.flags.map(String) : [],
      }
    }).sort((a, b) => (a.rank - b.rank) || ((b.taylorChangeAtScale ?? -1) - (a.taylorChangeAtScale ?? -1)))

    const nominalVal = typeof filtered[0]?.nominal_value === 'number' ? filtered[0].nominal_value : null
    const unit = String(filtered[0]?.target_unit ?? summary?.targets?.[targetId] ?? '')

    return {
      taskId,
      kind: 'sensitivity',
      mode: 'kit-targets',
      tier: config.tier,
      inputSha256,
      execution: 'completed',
      exitCode,
      error: null,
      metricId: targetId,
      metricLabel: `Target ${targetId}`,
      unit,
      seed: config.seed,
      requestedSamples: rows.length * 4 + 1,
      evaluatedSamples: rows.filter(r => r.derivative !== null).length,
      bounds: { minimum: null, maximum: null },
      nominalValue: nominalVal,
      counts: { pass: rows.length, fail: 0, error: 0, outOfModel: 0, other: 0 },
      passFraction: 1,
      sensitivityRows: rows,
      config,
      rawSummary: summary,
    }
  }

  private normalizeKitTolerance(
    taskId: string,
    inputSha256: string,
    exitCode: number | null,
    config: ToleranceSpecConfig,
    doc: any,
    summary: any,
    seedVerified: boolean,
  ): ToleranceNormalizedReport {
    const targetId = config.targetId ?? String(summary?.selected_targets?.[0] ?? Object.keys(summary?.target_distributions ?? {})[0] ?? 'target')
    const docTarget = (doc?.targets ?? []).find((t: any) => t?.target_id === targetId)
    const minimum = typeof docTarget?.minimum === 'number' ? docTarget.minimum : (typeof docTarget?.min === 'number' ? docTarget.min : null)
    const maximum = typeof docTarget?.maximum === 'number' ? docTarget.maximum : (typeof docTarget?.max === 'number' ? docTarget.max : null)
    const bounds = { minimum, maximum }

    const dist = summary?.target_distributions?.[targetId] ?? {}
    const unit = String(dist.unit ?? summary?.targets?.[targetId] ?? docTarget?.unit ?? '')
    const requested = Number(summary?.counts?.requested ?? config.samples)
    const byOutcome = summary?.counts?.by_outcome ?? {}
    const counts = {
      pass: Number(byOutcome.PASS ?? 0),
      fail: Number(byOutcome.FAIL ?? 0),
      error: Number(byOutcome.ERROR ?? 0),
      outOfModel: Number(byOutcome.OUT_OF_MODEL ?? 0),
      other: Number(byOutcome.UNKNOWN ?? 0) + Number(byOutcome.NOT_APPLICABLE ?? 0),
    }

    const nomTargets: any[] = Array.isArray(summary?.nominal?.targets) ? summary.nominal.targets : []
    const nomEntry = nomTargets.find(t => t?.target_id === targetId)
    const nominalValue = typeof nomEntry?.value === 'number' && Number.isFinite(nomEntry.value)
      ? nomEntry.value
      : (typeof summary?.nominal?.[`target:${targetId}`] === 'number' ? summary.nominal[`target:${targetId}`] : null)

    const rawRows: any[] = Array.isArray(summary?.rows) ? summary.rows : []
    const asBuiltValues: number[] = []
    const asBuiltIndices: number[] = []
    const compValues: number[] = []
    const compIndices: number[] = []
    const compShifts: (number | null)[] = []
    const sampleRecords: ToleranceSampleRecord[] = []

    const hasCompCol = rawRows.some(r => Object.hasOwn(r ?? {}, `as_built:target:${targetId}`) || Object.hasOwn(r ?? {}, `compensated:target:${targetId}`))

    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i] ?? {}
      const sNum = i + 1
      const rawAsBuilt = hasCompCol && typeof r[`as_built:target:${targetId}`] === 'number'
        ? r[`as_built:target:${targetId}`]
        : r[`target:${targetId}`]
      const rawComp = hasCompCol
        ? (typeof r[`compensated:target:${targetId}`] === 'number' ? r[`compensated:target:${targetId}`] : r[`target:${targetId}`])
        : null
      const asVal = typeof rawAsBuilt === 'number' && Number.isFinite(rawAsBuilt) ? rawAsBuilt : null
      const cVal = typeof rawComp === 'number' && Number.isFinite(rawComp) ? rawComp : null
      const shiftVal = typeof r['comp:refocus'] === 'number' ? r['comp:refocus'] : null

      if (asVal !== null) {
        asBuiltValues.push(asVal)
        asBuiltIndices.push(sNum)
      }
      if (cVal !== null) {
        compValues.push(cVal)
        compIndices.push(sNum)
        compShifts.push(shiftVal)
      }

      const pert: Record<string, number> = {}
      for (const p of config.parameters) {
        if (typeof r[`param:${p.name}`] === 'number') pert[p.name] = r[`param:${p.name}`]
      }
      const outcomeStr = String(r.outcome ?? 'UNKNOWN')
      const normOutcome: ToleranceSampleRecord['outcome'] =
        outcomeStr === 'PASS' ? 'PASS' : outcomeStr === 'FAIL' ? 'FAIL' : outcomeStr === 'OUT_OF_MODEL' ? 'OUT_OF_MODEL' : 'ERROR'
      sampleRecords.push({
        sampleIndex: sNum,
        outcome: normOutcome,
        asBuiltValue: asVal,
        compensatedValue: cVal,
        bestShiftMm: shiftVal,
        perturbations: pert,
      })
    }

    const asBuiltPass = bounds.minimum !== null || bounds.maximum !== null
      ? asBuiltValues.filter(v => isValueWithinBounds(v, bounds)).length
      : counts.pass
    const asBuiltStage: ToleranceDistributionStage = {
      values: asBuiltValues,
      sampleIndices: asBuiltIndices,
      quantiles: computeQuantiles(asBuiltValues),
      passCount: asBuiltPass,
      passFraction: requested > 0 ? asBuiltPass / requested : 0,
    }

    let compStage: ToleranceDistributionStage | undefined
    if (config.compensation.enabled || hasCompCol) {
      const cPass = compValues.length === 0
        ? 0
        : bounds.minimum !== null || bounds.maximum !== null
          ? compValues.filter(v => isValueWithinBounds(v, bounds)).length
          : counts.pass
      compStage = {
        values: compValues,
        sampleIndices: compIndices,
        shiftsMm: compShifts,
        quantiles: computeQuantiles(compValues),
        passCount: cPass,
        passFraction: requested > 0 ? cPass / requested : 0,
      }
    }

    const worstSamples = [...sampleRecords]
      .sort((a, b) => {
        const rankOut = (o: string) => (o === 'ERROR' || o === 'OUT_OF_MODEL' ? 0 : o === 'FAIL' ? 1 : 2)
        if (rankOut(a.outcome) !== rankOut(b.outcome)) return rankOut(a.outcome) - rankOut(b.outcome)
        const valA = (config.compensation.enabled || hasCompCol ? a.compensatedValue : a.asBuiltValue) ?? null
        const valB = (config.compensation.enabled || hasCompCol ? b.compensatedValue : b.asBuiltValue) ?? null
        if (bounds.maximum !== null && bounds.minimum === null) {
          return (valB ?? Infinity) - (valA ?? Infinity)
        }
        return (valA ?? -Infinity) - (valB ?? -Infinity)
      })
      .slice(0, 8)

    const passFrac = typeof summary?.counts?.pass_fraction?.value === 'number'
      ? summary.counts.pass_fraction.value
      : (compStage ? compStage.passFraction : asBuiltStage.passFraction)

    return {
      taskId,
      kind: 'tolerance',
      mode: 'kit-targets',
      tier: config.tier,
      inputSha256,
      execution: 'completed',
      exitCode,
      error: null,
      metricId: targetId,
      metricLabel: `Target ${targetId}`,
      unit,
      seed: Number(summary?.sampling?.seed ?? config.seed),
      seedVerified,
      requestedSamples: requested,
      evaluatedSamples: asBuiltValues.length,
      bounds,
      nominalValue,
      counts,
      passFraction: passFrac,
      asBuilt: asBuiltStage,
      ...(compStage ? { compensated: compStage } : {}),
      worstSamples,
      config,
      rawSummary: summary,
    }
  }

  private normalizeSensorMtfSensitivity(
    taskId: string,
    inputSha256: string,
    exitCode: number | null,
    config: ToleranceSpecConfig,
    summary: any,
  ): ToleranceNormalizedReport {
    const rows: SensitivityParameterRow[] = Array.isArray(summary?.rows) ? summary.rows : []
    const nominalVal = typeof summary?.nominal_value === 'number' ? summary.nominal_value : null
    return {
      taskId,
      kind: 'sensitivity',
      mode: 'sensor-mtf',
      tier: config.tier,
      inputSha256,
      execution: 'completed',
      exitCode,
      error: null,
      metricId: `mtf_${config.mtf.frequencyCycPerMm}`,
      metricLabel: `Worst-field MTF @ ${config.mtf.frequencyCycPerMm} lp/mm`,
      unit: 'MTF',
      seed: config.seed,
      requestedSamples: rows.length * 2 + 1,
      evaluatedSamples: rows.filter(r => r.derivative !== null).length,
      bounds: { minimum: config.mtf.minimumMtf, maximum: config.mtf.maximumMtf },
      nominalValue: nominalVal,
      counts: { pass: rows.length, fail: 0, error: 0, outOfModel: 0, other: 0 },
      passFraction: 1,
      sensitivityRows: rows,
      config,
      rawSummary: summary,
    }
  }

  private normalizeSensorMtfTolerance(
    taskId: string,
    inputSha256: string,
    exitCode: number | null,
    config: ToleranceSpecConfig,
    summary: any,
  ): ToleranceNormalizedReport {
    const records: ToleranceSampleRecord[] = Array.isArray(summary?.records) ? summary.records : []
    const requested = Number(summary?.requested_samples ?? config.samples)
    const bounds = {
      minimum: typeof summary?.bounds?.minimum === 'number' ? summary.bounds.minimum : config.mtf.minimumMtf,
      maximum: typeof summary?.bounds?.maximum === 'number' ? summary.bounds.maximum : config.mtf.maximumMtf,
    }
    const nominalValue = typeof summary?.nominal_value === 'number' ? summary.nominal_value : null

    const asBuiltValues: number[] = []
    const asBuiltIndices: number[] = []
    const compValues: number[] = []
    const compIndices: number[] = []
    const compShifts: (number | null)[] = []

    const counts = { pass: 0, fail: 0, error: 0, outOfModel: 0, other: 0 }
    for (const r of records) {
      if (r.outcome === 'PASS') counts.pass++
      else if (r.outcome === 'FAIL') counts.fail++
      else if (r.outcome === 'OUT_OF_MODEL') counts.outOfModel++
      else counts.error++

      if (typeof r.asBuiltValue === 'number' && Number.isFinite(r.asBuiltValue)) {
        asBuiltValues.push(r.asBuiltValue)
        asBuiltIndices.push(r.sampleIndex)
      }
      if (typeof r.compensatedValue === 'number' && Number.isFinite(r.compensatedValue)) {
        compValues.push(r.compensatedValue)
        compIndices.push(r.sampleIndex)
        compShifts.push(r.bestShiftMm)
      }
    }

    const asPass = asBuiltValues.filter(v => isValueWithinBounds(v, bounds)).length
    const asBuilt: ToleranceDistributionStage = {
      values: asBuiltValues,
      sampleIndices: asBuiltIndices,
      quantiles: computeQuantiles(asBuiltValues),
      passCount: asPass,
      passFraction: requested > 0 ? asPass / requested : 0,
    }

    let compensated: ToleranceDistributionStage | undefined
    if (config.compensation.enabled) {
      const cPass = compValues.filter(v => isValueWithinBounds(v, bounds)).length
      compensated = {
        values: compValues,
        sampleIndices: compIndices,
        shiftsMm: compShifts,
        quantiles: computeQuantiles(compValues),
        passCount: cPass,
        passFraction: requested > 0 ? cPass / requested : 0,
      }
    }

    const worstSamples = [...records]
      .sort((a, b) => {
        const valA = (config.compensation.enabled ? a.compensatedValue : a.asBuiltValue) ?? -1
        const valB = (config.compensation.enabled ? b.compensatedValue : b.asBuiltValue) ?? -1
        return valA - valB
      })
      .slice(0, 8)

    return {
      taskId,
      kind: 'tolerance',
      mode: 'sensor-mtf',
      tier: config.tier,
      inputSha256,
      execution: 'completed',
      exitCode,
      error: null,
      metricId: `mtf_${config.mtf.frequencyCycPerMm}`,
      metricLabel: `Worst-field MTF @ ${config.mtf.frequencyCycPerMm} lp/mm`,
      unit: 'MTF',
      seed: Number(summary?.seed ?? config.seed),
      seedVerified: Boolean(summary?.seed_verified),
      requestedSamples: requested,
      evaluatedSamples: config.compensation.enabled ? compValues.length : asBuiltValues.length,
      bounds,
      nominalValue,
      counts,
      passFraction: config.compensation.enabled ? compensated!.passFraction : asBuilt.passFraction,
      asBuilt,
      ...(compensated ? { compensated } : {}),
      worstSamples,
      config,
      rawSummary: summary,
    }
  }

  async read(taskId: string): Promise<ToleranceNormalizedReport> {
    if (!/^[a-f0-9-]{36}$/.test(taskId)) throw new Error('Invalid tolerance study taskId.')
    const store = this.workspace.store
    if (!store.loaded || !store.path) throw new Error('Open a project first.')
    const projectDir = dirname(store.path)
    const directory = join(projectDir, '.rimeoptics', 'tasks', taskId)
    await assertSafeTaskDirectory(projectDir, directory)
    const meta = JSON.parse(await this.file(directory, 'metadata.json'))
    if (!['tolerance', 'sensitivity'].includes(meta.kind) || !sameProjectPath(meta.project, store.path)) {
      throw new Error('Tolerance study belongs to another project.')
    }
    const report = JSON.parse(await this.file(directory, 'tolerance-report.json')) as ToleranceNormalizedReport
    const savedInputSha = sha256(await this.fileBytes(directory, 'input.json'))
    if (report.taskId !== taskId || report.inputSha256 !== meta.inputSha256 || savedInputSha !== meta.inputSha256) {
      throw new Error('Tolerance study input identity mismatch.')
    }
    return report
  }

  async resolveStudyForExport(
    toleranceTaskId?: string,
    sensitivityTaskId?: string,
  ): Promise<{
    mode: 'kit-targets' | 'sensor-mtf'
    report: ToleranceNormalizedReport
    studyDir: string
    sensitivityStudyDir?: string
    samplesCsv: Buffer | null
    histogramSvg: string
  }> {
    const tolId = toleranceTaskId ?? this.lastToleranceTaskId
    if (!tolId) {
      throw new Error('Run a Monte Carlo tolerance study on this project before exporting a tolerance report.')
    }
    const report = await this.read(tolId)
    const store = this.workspace.store
    if (report.execution !== 'completed' || report.kind !== 'tolerance') {
      throw new Error('Selected tolerance task did not complete a Monte Carlo tolerance study.')
    }
    if (sha256(store.bytes()) !== report.inputSha256) {
      throw new Error('Project changed since the tolerance study ran; re-run tolerance on the current project before exporting.')
    }
    const projectDir = dirname(store.path!)
    const taskDir = join(projectDir, '.rimeoptics', 'tasks', tolId)
    const studyDir = join(taskDir, 'study')
    await assertSafeTaskDirectory(projectDir, studyDir)

    let sensitivityStudyDir: string | undefined
    const sensId = sensitivityTaskId ?? this.lastSensitivityTaskId
    if (sensId) {
      try {
        const sRep = await this.read(sensId)
        if (sRep.execution === 'completed' && sRep.kind === 'sensitivity' && sRep.inputSha256 === report.inputSha256 && sRep.mode === report.mode) {
          const candDir = join(projectDir, '.rimeoptics', 'tasks', sensId, 'study')
          await assertSafeTaskDirectory(projectDir, candDir)
          sensitivityStudyDir = candDir
        }
      } catch {
        // optional sensitivity study attachment
      }
    }

    let samplesCsv: Buffer | null = null
    try {
      samplesCsv = await this.fileBytes(studyDir, 'samples.csv')
    } catch {
      samplesCsv = null
    }
    const histogramSvg = renderToleranceHistogramSvg(report, { theme: 'light', showCompensated: true })
    return {
      mode: report.mode,
      report,
      studyDir,
      ...(sensitivityStudyDir ? { sensitivityStudyDir } : {}),
      samplesCsv,
      histogramSvg,
    }
  }

  async runIntervention(
    toleranceTaskId?: string,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<ToleranceInterventionReport> {
    const tolId = toleranceTaskId ?? this.lastToleranceTaskId
    if (!tolId) {
      throw new Error('Run a Monte Carlo tolerance study first before running error-group intervention attribution.')
    }
    const sourceReport = await this.read(tolId)
    if (sourceReport.execution !== 'completed' || sourceReport.kind !== 'tolerance') {
      throw new Error('Selected task is not a completed Monte Carlo tolerance study.')
    }
    const store = this.workspace.store
    if (!store.loaded || !store.path) throw new Error('Open a project first.')
    const projectDir = dirname(store.path)
    const sourceTaskDir = join(projectDir, '.rimeoptics', 'tasks', tolId)
    const sourceStudyDir = join(sourceTaskDir, 'study')
    await assertSafeTaskDirectory(projectDir, sourceStudyDir)

    const engine = this.workspace.engine
    await engine.doctor()
    const environment = await engine.activeEnvironment()
    const pythonExe = join(environment.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')

    const taskId = randomUUID()
    const taskDir = await createTaskDirectory(projectDir, taskId)
    const interveneDir = join(taskDir, 'intervene')
    const put = async (name: string, val: unknown) => {
      const f = join(taskDir, name)
      await assertSafeTaskWrite(projectDir, f)
      await writeFile(f, typeof val === 'string' ? val : JSON.stringify(val, null, 2), 'utf8')
    }

    const cfg = sourceReport.config
    const activeParams = cfg.parameters.filter(p => p.enabled)
    const usedPhysical = cfg.usePhysicalGroups === true || (Array.isArray(cfg.physicalGroups) && cfg.physicalGroups.length > 0)
    const groupsMap: Record<string, string[]> = { control: [] }
    const labelByGroup: Record<string, string> = {}

    if (sourceReport.mode === 'kit-targets' && usedPhysical) {
      const pg = resolvePhysicalGroupsPartition(activeParams, cfg.physicalGroups)
      for (const g of pg) {
        groupsMap[g.id] = [g.id]
        const memberNames = Object.values(g.channels).flat()
        labelByGroup[g.id] = `${g.id} (${g.kind}: ${memberNames.join(', ')})`
      }
    } else {
      // Group logically by component instanceId (pose) and modelId (surface tolerances) so multi-DOF groups reveal joint attribution
      for (const p of activeParams) {
        const key = p.instanceId
          ? `${p.instanceId}_pose`
          : p.modelId
            ? `${p.modelId}_surfaces`
            : p.name
        const cleanKey = key.replace(/[^A-Za-z0-9_]+/g, '_').slice(0, 64)
        groupsMap[cleanKey] ??= []
        if (!groupsMap[cleanKey]!.includes(p.name)) groupsMap[cleanKey]!.push(p.name)
        labelByGroup[cleanKey] = p.instanceId
          ? `${p.instanceId} Alignment / Pose`
          : p.modelId
            ? `${p.modelId} Surface Prescription`
            : p.label
      }
    }

    await put('groups.json', { groups: groupsMap })
    await put('metadata.json', {
      kind: 'tolerance-intervene',
      sourceToleranceTaskId: tolId,
      mode: sourceReport.mode,
      project: store.path,
      inputSha256: sourceReport.inputSha256,
    })

    if (sourceReport.mode === 'kit-targets') {
      const cmd = await execute(
        pythonExe,
        ['-I', '-m', 'os_optics_kit', 'sensitivity', join(taskDir, 'groups.json'), '--intervene', sourceStudyDir, '--out', interveneDir, '--workers', String(cfg.workers)],
        taskDir,
        runtimeEnvironment(environment.root),
        progress,
        signal,
      )
      await put('commands.json', [cmd])
      if (cmd.cancelled) throw Object.assign(new Error('Intervention study was cancelled.'), { name: 'AbortError' })
      if (cmd.truncated || ![0, 2].includes(cmd.exitCode ?? -1)) {
        return {
          taskId,
          sourceToleranceTaskId: tolId,
          mode: 'kit-targets',
          inputSha256: sourceReport.inputSha256,
          execution: 'failed',
          exitCode: cmd.exitCode,
          error: (cmd.stderr.trim() || cmd.stdout.trim() || 'os-optics-kit sensitivity --intervene failed.').slice(0, 1800),
          metricId: sourceReport.metricId,
          metricLabel: sourceReport.metricLabel,
          unit: sourceReport.unit,
          rows: [],
          rawSummary: null,
        }
      }
      const summary = JSON.parse(await this.file(interveneDir, 'summary.json'))
      const targetId = sourceReport.metricId
      const baseViews: Record<string, any> = summary?.baseline ?? {}
      const baseEntries = Object.values(baseViews)
      const nTotal = Math.max(1, baseEntries.length || sourceReport.requestedSamples)
      const basePass = baseEntries.filter((v: any) => v?.outcome === 'PASS').length
      const baseVals = baseEntries
        .map((v: any) => v?.values?.[targetId])
        .filter((x: any): x is number => typeof x === 'number' && Number.isFinite(x))
      const baseFrac = basePass / nTotal
      const baseMed = computeQuantiles(baseVals).p50

      const rows: ToleranceInterventionGroupRow[] = []
      const rawGroups: Record<string, any> = summary?.groups ?? {}
      const lowerIsBetter = sourceReport.bounds.maximum !== null && sourceReport.bounds.minimum === null
      for (const [gid, gData] of Object.entries(rawGroups)) {
        if (gid === 'control') continue
        const stages = gData?.stages ?? {}
        const activeViews: Record<string, any> = stages.recompensated ?? stages.held ?? stages.as_built ?? {}
        const entries = Object.values(activeViews)
        const iPass = entries.filter((v: any) => v?.outcome === 'PASS').length
        const iFrac = entries.length > 0 ? iPass / nTotal : null
        const iVals = entries
          .map((v: any) => v?.values?.[targetId])
          .filter((x: any): x is number => typeof x === 'number' && Number.isFinite(x))
        const iMed = computeQuantiles(iVals).p50
        const improvements: number[] = []
        for (const [sid, iv] of Object.entries(activeViews)) {
          const bv = baseViews[sid]?.values?.[targetId]
          const nv = (iv as any)?.values?.[targetId]
          if (typeof bv === 'number' && Number.isFinite(bv) && typeof nv === 'number' && Number.isFinite(nv)) {
            improvements.push(lowerIsBetter ? bv - nv : nv - bv)
          }
        }
        rows.push({
          groupId: gid,
          label: labelByGroup[gid] ?? gid,
          members: Array.isArray(gData?.parameters) ? gData.parameters.map(String) : (groupsMap[gid] ?? []),
          baselinePassFraction: baseFrac,
          intervenedPassFraction: iFrac,
          yieldGain: iFrac !== null ? iFrac - baseFrac : null,
          baselineMedian: baseMed,
          intervenedMedian: iMed,
          meanImprovement: improvements.length > 0 ? improvements.reduce((a, b) => a + b, 0) / improvements.length : null,
          status: String(summary?.status ?? 'COMPLETED'),
        })
      }
      rows.sort((a, b) => ((b.yieldGain ?? -9) - (a.yieldGain ?? -9)) || ((b.meanImprovement ?? -1e9) - (a.meanImprovement ?? -1e9)))
      const outReport: ToleranceInterventionReport = {
        taskId,
        sourceToleranceTaskId: tolId,
        mode: 'kit-targets',
        inputSha256: sourceReport.inputSha256,
        execution: 'completed',
        exitCode: cmd.exitCode,
        error: null,
        metricId: sourceReport.metricId,
        metricLabel: sourceReport.metricLabel,
        unit: sourceReport.unit,
        rows,
        rawSummary: summary,
      }
      await put('intervene-report.json', outReport)
      return outReport
    }

    const cmd = await execute(
      pythonExe,
      [
        '-I',
        '-c',
        SENSOR_MTF_INTERVENE_PYTHON,
        join(sourceTaskDir, 'input.json'),
        join(sourceTaskDir, 'config.json'),
        join(sourceStudyDir, 'summary.json'),
        join(taskDir, 'groups.json'),
        interveneDir,
      ],
      taskDir,
      runtimeEnvironment(environment.root),
      progress,
      signal,
    )
    await put('commands.json', [cmd])
    if (cmd.cancelled) throw Object.assign(new Error('Intervention study was cancelled.'), { name: 'AbortError' })
    if (cmd.truncated || cmd.exitCode !== 0) {
      return {
        taskId,
        sourceToleranceTaskId: tolId,
        mode: 'sensor-mtf',
        inputSha256: sourceReport.inputSha256,
        execution: 'failed',
        exitCode: cmd.exitCode,
        error: (cmd.stderr.trim() || cmd.stdout.trim() || 'Sensor-MTF intervention attribution failed.').slice(0, 1800),
        metricId: sourceReport.metricId,
        metricLabel: sourceReport.metricLabel,
        unit: sourceReport.unit,
        rows: [],
        rawSummary: null,
      }
    }
    const summary = JSON.parse(await this.file(interveneDir, 'summary.json'))
    const rows: ToleranceInterventionGroupRow[] = (Array.isArray(summary?.rows) ? summary.rows : []).map((r: any) => ({
      ...r,
      label: labelByGroup[r.groupId] ?? r.label ?? r.groupId,
    }))
    const outReport: ToleranceInterventionReport = {
      taskId,
      sourceToleranceTaskId: tolId,
      mode: 'sensor-mtf',
      inputSha256: sourceReport.inputSha256,
      execution: 'completed',
      exitCode: 0,
      error: null,
      metricId: sourceReport.metricId,
      metricLabel: sourceReport.metricLabel,
      unit: sourceReport.unit,
      rows,
      rawSummary: summary,
    }
    await put('intervene-report.json', outReport)
    return outReport
  }
}
