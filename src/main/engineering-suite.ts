import { constants as fsConstants } from 'node:fs'
import { lstat, mkdir, open, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execute, runtimeEnvironment } from './engine'
import type { Workspace } from './workspace'
import { assertSafeTaskDirectory, assertSafeTaskWrite, createTaskDirectory } from './task-path'
import { sha256 } from './resource-notices'
import { preserveNativeOmissions } from './model-editor'
import { assertEquivalent } from './native-edit'
import { verificationPassed, type AssemblyPlanOptions, type LinearNetworkOptions, type OptimizeReport } from '../shared/optimization'
import {
  buildFirstPrinciplesLedger,
  compileCustomOptimizeSpec,
  compileGenericOptimizeSpec,
  compileKitSweepSpec,
  validateCustomOptimizeConfig,
  validateGenericOptimizeConfig,
  validateSweepConfig,
  type CustomOptimizeConfig,
  type DfxNormalizedReport,
  type DfxRuleFindingRow,
  type DfxRuleOutcome,
  type GenericOptimizeConfig,
  type SweepNormalizedReport,
  type SweepSamplePoint,
  type SweepSpecConfig,
} from '../shared/engineering-ledger'

export interface GlassCatalogSearchQuery {
  query?: string
  manufacturer?: string
  ndMin?: number
  ndMax?: number
  vdMin?: number
  vdMax?: number
  targetNd?: number
  targetVd?: number
  coversNm?: [number, number]
  atNm?: number
  thicknessMm?: number
  availability?: 'CURRENT' | 'LEGACY' | 'NOT_STATED'
  includeModelMaterial?: boolean
  limit?: number
}

export interface GlassCatalogSearchItem {
  materialId: string
  displayName: string
  manufacturer: string | null
  designation: string | null
  catalogueTags: string[]
  availability: string | null
  validBandNm: { minNm: number | null; maxNm: number | null }
  dispersionKind: string | null
  nd: number | null
  vd: number | null
  nF: number | null
  nC: number | null
  hasBulkLoss: boolean
  atWavelength?: Record<string, unknown> | null
  modelMaterial?: Record<string, unknown>
}

export interface GlassCatalogSearchResult {
  catalogVersion: string
  totalCatalogMaterials: number
  totalMatched: number
  returned: number
  materials: GlassCatalogSearchItem[]
}

function sameProjectPath(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return process.platform === 'win32'
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b)
}

const SOLIDS_EXTRACT_PYTHON = `
import json, sys
from pathlib import Path
from os_optics.local.json_api import call_method

doc = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
sol, _ = call_method('inspect_optical_solids', {'document': doc})
sys.stdout.write(json.dumps(sol if isinstance(sol, dict) else {}, ensure_ascii=True))
`

const RECONSTRUCT_GENERIC_CANDIDATE_PYTHON = `
import json, sys
from pathlib import Path
import os_optics_kit.optimize as kopt
from os_optics_kit.study import evaluation_adapter as ea

req_path = Path(sys.argv[1])
cand_vec = json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
loaded = kopt.load_spec(req_path, spec_dir=req_path.parent)
adapter = ea.Adapter(loaded['problem'], session=None)
project = adapter.candidate(cand_vec)
sys.stdout.write(json.dumps(project, ensure_ascii=True))
`

const SEARCH_GLASS_CATALOG_PYTHON = `
import json, math, sys
from decimal import Decimal
import os_optics.catalog as catmod
import os_optics.catalog_materials as cm
from os_optics.native_library.materials import PublicOpticalCatalogV2, copy_catalog_material, design_index

q = json.loads(sys.argv[1])
rel, raw = catmod.release_bytes(None)
cat = PublicOpticalCatalogV2.model_validate_json(raw)

covers = q.get('coversNm')
covers_min = Decimal(str(covers[0])) if isinstance(covers, list) and len(covers) == 2 else None
covers_max = Decimal(str(covers[1])) if isinstance(covers, list) and len(covers) == 2 else None

candidates = cm.find_materials(
    cat.materials,
    manufacturer=q.get('manufacturer') or None,
    search=q.get('query') or None,
    covers_min_nm=covers_min,
    covers_max_nm=covers_max,
    availability=q.get('availability') or None,
)

d_nm = Decimal('587.5618')
F_nm = Decimal('486.1327')
C_nm = Decimal('656.2725')

nd_min = q.get('ndMin')
nd_max = q.get('ndMax')
vd_min = q.get('vdMin')
vd_max = q.get('vdMax')
target_nd = q.get('targetNd')
target_vd = q.get('targetVd')
at_nm = q.get('atNm')
thickness_mm = q.get('thicknessMm')
include_model = bool(q.get('includeModelMaterial'))
limit = int(q.get('limit') or 12)

def eval_visible(mat):
    try:
        nd = float(design_index(mat, mat.dispersion, d_nm))
        nF = float(design_index(mat, mat.dispersion, F_nm))
        nC = float(design_index(mat, mat.dispersion, C_nm))
        if not (math.isfinite(nd) and math.isfinite(nF) and math.isfinite(nC)):
            return None, None, None, None
        vd = (nd - 1.0) / (nF - nC) if abs(nF - nC) > 1e-12 else None
        if vd is not None and not math.isfinite(vd):
            vd = None
        return nd, vd, nF, nC
    except Exception:
        return None, None, None, None

matched = []
for mat in candidates:
    nd, vd, nF, nC = eval_visible(mat)
    if nd_min is not None and (nd is None or nd < nd_min - 1e-9):
        continue
    if nd_max is not None and (nd is None or nd > nd_max + 1e-9):
        continue
    if vd_min is not None and (vd is None or vd < vd_min - 1e-9):
        continue
    if vd_max is not None and (vd is None or vd > vd_max + 1e-9):
        continue

    ident = getattr(mat, 'identity', None)
    maker = getattr(ident, 'manufacturer', None) if ident else None
    desig = getattr(ident, 'designation', None) if ident else None
    tags = list(getattr(ident, 'catalogue_tags', None) or []) if ident else []
    ord_status = getattr(ident, 'ordering_status', None) if ident else None
    avail = getattr(ord_status, 'design_availability', None) if ord_status else None
    if avail is not None and hasattr(avail, 'value'):
        avail = avail.value

    if target_nd is not None or target_vd is not None:
        dist = 0.0
        if target_nd is not None:
            dist += ((nd - target_nd) / 0.05) ** 2 if nd is not None else 1e6
        if target_vd is not None:
            dist += ((vd - target_vd) / 10.0) ** 2 if vd is not None else 1e6
        rank = (0 if avail == 'CURRENT' else 1, dist, str(mat.material_id))
    else:
        exact_boost = 0
        qtext = (q.get('query') or '').strip().lower()
        if qtext:
            mid_low = str(mat.material_id).lower()
            des_low = str(desig or '').lower()
            if mid_low == qtext or des_low == qtext:
                exact_boost = -2
            elif mid_low.startswith(qtext) or des_low.startswith(qtext):
                exact_boost = -1
        rank = (exact_boost, 0 if avail == 'CURRENT' else 1, str(mat.material_id))

    matched.append((rank, mat, nd, vd, nF, nC, maker, desig, tags, avail))

matched.sort(key=lambda item: item[0])
total_matched = len(matched)
selected = matched[:limit]

items = []
for _, mat, nd, vd, nF, nC, maker, desig, tags, avail in selected:
    vb = getattr(mat, 'valid_band_nm', None)
    min_nm = float(vb.min_nm) if vb is not None and getattr(vb, 'min_nm', None) is not None else None
    max_nm = float(vb.max_nm) if vb is not None and getattr(vb, 'max_nm', None) is not None else None
    disp_kind = getattr(getattr(mat, 'dispersion', None), 'kind', None)
    if disp_kind is not None and hasattr(disp_kind, 'value'):
        disp_kind = disp_kind.value
    row = {
        'materialId': str(mat.material_id),
        'displayName': str(getattr(mat, 'display_name', mat.material_id)),
        'manufacturer': maker,
        'designation': desig,
        'catalogueTags': tags,
        'availability': avail,
        'validBandNm': {
            'minNm': round(min_nm, 3) if min_nm is not None else None,
            'maxNm': round(max_nm, 3) if max_nm is not None else None,
        },
        'dispersionKind': disp_kind,
        'nd': round(nd, 6) if nd is not None else None,
        'vd': round(vd, 3) if vd is not None else None,
        'nF': round(nF, 6) if nF is not None else None,
        'nC': round(nC, 6) if nC is not None else None,
        'hasBulkLoss': getattr(mat, 'bulk_loss', None) is not None,
    }
    if at_nm is not None:
        ir_info = cm.ir_selection(mat, at_nm=float(at_nm), thickness_mm=float(thickness_mm) if thickness_mm is not None else None)
        row['atWavelength'] = ir_info.get('at') if isinstance(ir_info, dict) else None
    if include_model:
        copied = copy_catalog_material(mat, catalog_version=cat.catalog_version)
        row['modelMaterial'] = copied.model_dump(mode='json', exclude_none=True)
    items.append(row)

out = {
    'catalogVersion': str(cat.catalog_version),
    'totalCatalogMaterials': len(cat.materials),
    'totalMatched': total_matched,
    'returned': len(items),
    'materials': items,
}
sys.stdout.write(json.dumps(out, ensure_ascii=True))
`

const SENSOR_MTF_SWEEP_PYTHON = `
import csv, json, math, sys
from pathlib import Path
from os_optics.local.json_api import call_method
import os_optics_kit.edit_project as kit_edit

input_path = Path(sys.argv[1])
cfg = json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
out_dir = Path(sys.argv[3])
out_dir.mkdir(parents=True, exist_ok=True)
base_doc = json.loads(input_path.read_text(encoding='utf-8'))

mtf_cfg = cfg['mtf']
axes = cfg['axes']
obs_id = mtf_cfg['observationId']
freq = float(mtf_cfg['frequencyCycPerMm'])
min_mtf = float(mtf_cfg['minimumMtf'])
max_mtf = float(mtf_cfg.get('maximumMtf', 1.0))
angles = [float(a) for a in mtf_cfg['fieldAnglesDeg']]
wls = sorted(list({round(float(w), 6): float(w) for w in mtf_cfg['wavelengthsNm']}.values()))
ref_wl = float(mtf_cfg['referenceWavelengthNm'])
pupil_samples = int(mtf_cfg['pupilSamples'])
stop_id = mtf_cfg.get('stopSurfaceId')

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

def axis_grid(ax):
    start, stop, count = float(ax['start']), float(ax['stop']), int(ax['count'])
    if count <= 1:
        return [round(start, 6)]
    return [round(start + (stop - start) * k / (count - 1), 6) for k in range(count)]

grid0 = axis_grid(axes[0])
grid1 = axis_grid(axes[1]) if len(axes) > 1 else [None]

def apply_axis_values(doc, pairs):
    ops = []
    for ax, val in pairs:
        kind = ax['kind']
        if kind == 'surface_radius':
            ops.append({'op': 'set_optical_model_value', 'model_id': ax['modelId'], 'path': f"/surfaces/{int(ax['surfaceIndex'])}/radius_mm", 'value': float(val)})
        elif kind == 'surface_vertex_z':
            ops.append({'op': 'set_optical_model_value', 'model_id': ax['modelId'], 'path': f"/surfaces/{int(ax['surfaceIndex'])}/vertex_z_mm", 'value': float(val)})
        elif kind == 'surface_conic':
            ops.append({'op': 'set_optical_model_value', 'model_id': ax['modelId'], 'path': f"/surfaces/{int(ax['surfaceIndex'])}/conic", 'value': float(val)})
        elif kind == 'component_axial':
            cid = ax['instanceId']
            ops.append({'op': 'transform', 'selector': {'ids': [cid]}, 'frame': {'component': cid}, 'translation_mm': [0.0, 0.0, float(val)]})
        elif kind == 'component_decenter_x':
            cid = ax['instanceId']
            ops.append({'op': 'transform', 'selector': {'ids': [cid]}, 'frame': {'component': cid}, 'translation_mm': [float(val), 0.0, 0.0]})
        elif kind == 'component_decenter_y':
            cid = ax['instanceId']
            ops.append({'op': 'transform', 'selector': {'ids': [cid]}, 'frame': {'component': cid}, 'translation_mm': [0.0, float(val), 0.0]})
        elif kind in ('component_tilt_x', 'component_tilt_y'):
            cid = ax['instanceId']
            axis_v = [1.0, 0.0, 0.0] if kind == 'component_tilt_x' else [0.0, 1.0, 0.0]
            ops.append({'op': 'transform', 'selector': {'ids': [cid]}, 'frame': {'component': cid}, 'pivot': 'frame_origin', 'rotation': {'axis': axis_v, 'angle_deg': float(val)}})
    return kit_edit.apply_edits(doc, ops, validate=True)['project']

def eval_mtf(doc):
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
        'sensor_shifts_mm': [0.0],
    }
    if effective_stop:
        sreq['stop_surface_id'] = effective_stop
    ans, _ = call_method('sensor_imaging', {'document': doc, 'request': sreq})
    if not isinstance(ans, dict) or ans.get('ok') is False:
        return None, 'OUT_OF_MODEL'
    pos_list = ans.get('positions') or []
    if not pos_list:
        return None, 'OUT_OF_MODEL'
    vals = []
    for fld in (pos_list[0].get('fields') or []):
        mtf_list = fld.get('mtf') or []
        if not mtf_list:
            return None, 'OUT_OF_MODEL'
        m0 = mtf_list[0]
        mv = (m0.get('meridional') or {}).get('value')
        sv = (m0.get('sagittal') or {}).get('value')
        if isinstance(mv, (int, float)) and isinstance(sv, (int, float)) and math.isfinite(mv) and math.isfinite(sv):
            vals.append(min(float(mv), float(sv)))
        else:
            return None, 'OUT_OF_MODEL'
    if not vals:
        return None, 'OUT_OF_MODEL'
    v = min(vals)
    outcome = 'PASS' if (min_mtf - 1e-12 <= v <= max_mtf + 1e-12) else 'FAIL'
    return v, outcome

samples = []
idx = 0
for yv in grid1:
    for xv in grid0:
        idx += 1
        pairs = [(axes[0], xv)] + ([(axes[1], yv)] if yv is not None else [])
        try:
            cand = apply_axis_values(base_doc, pairs)
            val, outcome = eval_mtf(cand)
        except Exception:
            val, outcome = None, 'OUT_OF_MODEL'
        pt = {
            'sampleIndex': idx,
            'x': xv,
            **({'y': yv} if yv is not None else {}),
            'value': val,
            'outcome': outcome,
            'feasible': outcome == 'PASS',
        }
        samples.append(pt)

out_doc = {
    'axes': [
        {'name': axes[0]['name'], 'label': axes[0]['label'], 'unit': axes[0]['unit'], 'values': grid0},
        *([{'name': axes[1]['name'], 'label': axes[1]['label'], 'unit': axes[1]['unit'], 'values': grid1}] if len(axes) > 1 else []),
    ],
    'samples': samples,
}
(out_dir / 'summary.json').write_text(json.dumps(out_doc, indent=2), encoding='utf-8')
sys.stdout.write(json.dumps(out_doc, ensure_ascii=True))
`

function parseCsvRows(csvText: string): Record<string, string>[] {
  const lines = csvText.split(/\r?\n/).filter(l => l.trim().length > 0)
  if (lines.length < 2) return []
  const split = (line: string): string[] => {
    const out: string[] = []
    let cur = ''
    let inQ = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++ }
        else inQ = !inQ
      } else if (ch === ',' && !inQ) {
        out.push(cur); cur = ''
      } else cur += ch
    }
    out.push(cur)
    return out
  }
  const headers = split(lines[0]!)
  return lines.slice(1).map(line => {
    const cells = split(line)
    const row: Record<string, string> = {}
    headers.forEach((h, i) => { row[h] = cells[i] ?? '' })
    return row
  })
}

function parsePageUnknownError(raw: string): { message: string; known: string[] } | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed)
    const err = parsed?.error
    if (err?.code !== 'PAGE_UNKNOWN' || !Array.isArray(err.known)) return null
    const known = err.known.filter((k: unknown): k is string => typeof k === 'string' && k.length > 0)
    return {
      message: typeof err.message === 'string' ? err.message : 'Unknown optical skill page.',
      known,
    }
  } catch {
    return null
  }
}

export function resolveUniqueSkillPageAlias(requested: string, known: readonly string[]): string | null {
  const req = requested.trim().replace(/^\/+/, '').toLowerCase()
  if (!req) return null
  const reqWithMd = req.endsWith('.md') ? req : `${req}.md`
  const exact = known.filter(k => {
    const low = k.toLowerCase()
    return low === req || low === reqWithMd
  })
  if (exact.length === 1) return exact[0]!

  const base = reqWithMd.split('/').pop() ?? ''
  if (base) {
    const byBase = known.filter(k => (k.toLowerCase().split('/').pop() ?? '') === base)
    if (byBase.length === 1) return byBase[0]!
  }
  return null
}

export function suggestSkillPages(requested: string, known: readonly string[], limit = 8): string[] {
  const tokens = requested
    .toLowerCase()
    .replace(/\.md$/i, '')
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 2 && t !== 'tools' && t !== 'guides' && t !== 'workflows')
  if (tokens.length === 0) return known.slice(0, limit)
  const scored = known
    .map(page => {
      const low = page.toLowerCase()
      const base = low.split('/').pop() ?? low
      let score = 0
      for (const tok of tokens) {
        if (base === `${tok}.md`) score += 10
        else if (base.includes(tok)) score += 5
        else if (low.includes(tok)) score += 2
      }
      return { page, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || a.page.localeCompare(b.page))
  return scored.slice(0, limit).map(x => x.page)
}

export class EngineeringSuiteService {
  constructor(readonly workspace: Workspace) {}

  private requireOpenProject(): { projectPath: string; resourcesDir: string; bytes: Buffer; text: string; doc: any } {
    if (!this.workspace.store.loaded || !this.workspace.store.path) {
      throw new Error('Open or create a native project first.')
    }
    const projectPath = this.workspace.store.path
    const resourcesDir = dirname(projectPath)
    const bytes = this.workspace.store.bytes()
    const text = this.workspace.store.snapshot().text
    return { projectPath, resourcesDir, bytes, text, doc: JSON.parse(text) }
  }

  private async safeReadBytes(resourcesDir: string, filePath: string, maxBytes = 8 * 1024 * 1024): Promise<Buffer> {
    await assertSafeTaskWrite(resourcesDir, filePath)
    const before = await lstat(filePath)
    if (!before.isFile() || before.isSymbolicLink() || before.size > maxBytes) {
      throw new Error('Engineering study artifact is missing or exceeds safety bound.')
    }
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
    const handle = await open(filePath, flags)
    try {
      const opened = await handle.stat()
      const same = (st: typeof before) =>
        st.isFile() && st.dev === before.dev && st.ino === before.ino && st.size === before.size && st.mtimeMs === before.mtimeMs
      if (!same(opened) || opened.size > maxBytes) throw new Error('Artifact changed while opening.')
      const buf = Buffer.alloc(opened.size + 1)
      let len = 0
      while (len < buf.length) {
        const { bytesRead } = await handle.read(buf, len, buf.length - len, len)
        if (bytesRead === 0) break
        len += bytesRead
      }
      if (len !== opened.size || !same(await handle.stat())) throw new Error('Artifact changed while reading.')
      return buf.subarray(0, len)
    } finally {
      await handle.close()
    }
  }

  async consultSkill(
    reference?: string,
    signal?: AbortSignal,
  ): Promise<{ mode: 'list' | 'show'; reference: string | null; content: unknown }> {
    await this.workspace.engine.doctor()
    const environment = await this.workspace.engine.activeEnvironment()
    const python = join(environment.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const env = runtimeEnvironment(environment.root)
    const trimmed = typeof reference === 'string' ? reference.trim() : ''

    if (!trimmed || trimmed === 'list') {
      const r = await execute(python, ['-X', 'utf8', '-I', '-m', 'os_optics_kit', 'skills', 'list'], environment.root, env, undefined, signal)
      if (r.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      if (r.exitCode !== 0 || r.truncated) throw new Error(r.stderr.trim() || 'os-optics-kit skills list failed.')
      return { mode: 'list', reference: null, content: JSON.parse(r.stdout) }
    }

    // Strict allowlist on skill topic / relative page identifier (no .., drives, or control chars)
    if (!/^[a-z0-9][a-z0-9/_.-]{0,96}$/i.test(trimmed) || trimmed.includes('..') || trimmed.startsWith('/')) {
      throw new Error('Invalid optical skill reference name.')
    }
    const args = trimmed === 'SKILL.md' || trimmed === 'entry'
      ? ['-X', 'utf8', '-I', '-m', 'os_optics_kit', 'skills', 'show']
      : ['-X', 'utf8', '-I', '-m', 'os_optics_kit', 'skills', 'show', trimmed]
    const r = await execute(python, args, environment.root, env, undefined, signal)
    if (r.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    if (r.exitCode !== 0 || r.truncated) {
      const rawErr = (r.stderr || r.stdout).trim()
      const unknown = parsePageUnknownError(rawErr)
      if (unknown && unknown.known.length > 0) {
        const resolved = resolveUniqueSkillPageAlias(trimmed, unknown.known)
        if (resolved && resolved !== trimmed) {
          const retry = await execute(
            python,
            resolved === 'SKILL.md'
              ? ['-X', 'utf8', '-I', '-m', 'os_optics_kit', 'skills', 'show']
              : ['-X', 'utf8', '-I', '-m', 'os_optics_kit', 'skills', 'show', resolved],
            environment.root,
            env,
            undefined,
            signal,
          )
          if (retry.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
          if (retry.exitCode === 0 && !retry.truncated) {
            return { mode: 'show', reference: resolved, content: retry.stdout }
          }
        }
        const suggestions = suggestSkillPages(trimmed, unknown.known)
        const hint = suggestions.length > 0
          ? ` Closest known pages: ${suggestions.join(', ')}.`
          : ''
        throw new Error(`${unknown.message}.${hint} Call consult_optical_skill with reference="list" to inspect all available pages.`)
      }
      throw new Error(rawErr || `Unknown optical skill reference '${trimmed}'.`)
    }
    return { mode: 'show', reference: trimmed, content: r.stdout }
  }

  async runDfx(
    configuration?: string | null,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<DfxNormalizedReport> {
    if (configuration !== undefined && configuration !== null) {
      if (typeof configuration !== 'string' || !configuration.trim() || configuration.length > 128 || /[\x00-\x1f/\\]/.test(configuration) || configuration.startsWith('-')) {
        throw new Error('Invalid DFX configuration identifier.')
      }
    }
    const { projectPath, resourcesDir, bytes, doc } = this.requireOpenProject()
    const configs = Array.isArray(doc?.configurations) ? doc.configurations : []
    if (configuration !== undefined && configuration !== null) {
      if (!configs.some((c: any) => c?.configuration_id === configuration)) {
        throw new Error(`Unknown native configuration '${configuration}'.`)
      }
    }
    const effectiveCfg =
      configuration !== undefined && configuration !== null
        ? configuration
        : configs.length > 0
          ? String(configs[0]?.configuration_id ?? '')
          : null

    await this.workspace.engine.doctor()
    const environment = await this.workspace.engine.activeEnvironment()
    const python = join(environment.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const env = runtimeEnvironment(environment.root)
    const inputHash = sha256(bytes)
    const taskId = randomUUID()
    const taskDir = await createTaskDirectory(resourcesDir, taskId)
    const put = async (name: string, val: unknown) => {
      const f = join(taskDir, name)
      await assertSafeTaskWrite(resourcesDir, f)
      await writeFile(f, typeof val === 'string' ? val : JSON.stringify(val, null, 2), 'utf8')
    }

    await put('input.json', bytes.toString('utf8'))
    await put('metadata.json', {
      kind: 'dfx',
      project: projectPath,
      inputSha256: inputHash,
      configurationId: effectiveCfg,
      environmentId: environment.envId,
      environmentRoot: environment.root,
    })

    let solidsReport: any = null
    try {
      const solCmd = await execute(python, ['-X', 'utf8', '-I', '-c', SOLIDS_EXTRACT_PYTHON, join(taskDir, 'input.json')], taskDir, env, undefined, signal)
      if (!solCmd.cancelled && !solCmd.truncated && solCmd.exitCode === 0 && solCmd.stdout.trim()) {
        solidsReport = JSON.parse(solCmd.stdout)
      }
    } catch {
      solidsReport = null
    }

    const ledger = buildFirstPrinciplesLedger(doc, { configurationId: effectiveCfg, solidsReport })
    const dfxOut = join(taskDir, 'dfx')
    await assertSafeTaskWrite(resourcesDir, dfxOut)
    const dfxArgs = [
      '-X',
      'utf8',
      '-I',
      '-m',
      'os_optics_kit',
      'dfx',
      'check',
      join(taskDir, 'input.json'),
      '--out',
      dfxOut,
      ...(effectiveCfg ? ['--configuration', effectiveCfg] : []),
    ]
    const cmd = await execute(python, dfxArgs, taskDir, env, progress, signal)
    await put('commands.json', [cmd])

    if (cmd.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    if (cmd.truncated || cmd.exitCode !== 0) {
      const errReport: DfxNormalizedReport = {
        taskId,
        inputSha256: inputHash,
        configurationId: effectiveCfg,
        execution: 'failed',
        exitCode: cmd.exitCode,
        error: cmd.stderr.trim() || cmd.stdout.trim() || 'os-optics-kit dfx check failed.',
        profileId: 'public-screening',
        profileVersion: '',
        profileStatus: 'PUBLIC_SCREENING',
        worstStatus: 'ERROR',
        familyStatuses: {},
        counts: {},
        notices: [],
        findings: [],
        ledger,
      }
      await put('dfx-normalized.json', errReport)
      return errReport
    }

    const stdoutSummary = JSON.parse(cmd.stdout)
    const dfxDoc = JSON.parse((await this.safeReadBytes(resourcesDir, join(dfxOut, 'dfx.json'))).toString('utf8'))

    const rankOrder: Record<string, number> = {
      FAIL: 0,
      MANUAL_REVIEW: 1,
      ADVISORY: 2,
      NOT_EVALUATED: 3,
      UNKNOWN: 4,
      PASS: 5,
      NOT_APPLICABLE: 6,
    }

    const findings: DfxRuleFindingRow[] = (Array.isArray(dfxDoc?.rows) ? dfxDoc.rows : [])
      .filter((r: any) => r?.status !== 'NOT_APPLICABLE')
      .map((r: any): DfxRuleFindingRow => ({
        ruleId: String(r?.rule_id ?? ''),
        family: String(r?.family ?? 'DFM'),
        subjectId: String(r?.subject?.element_id ?? r?.subject?.id ?? 'project'),
        subjectKind: String(r?.subject?.kind ?? ''),
        title: String(r?.title ?? r?.rule_id ?? ''),
        status: (String(r?.status ?? 'UNKNOWN') as DfxRuleOutcome),
        metricId: typeof r?.metric?.id === 'string' ? r.metric.id : null,
        metricValue: r?.metric?.value !== undefined && r?.metric?.value !== null ? String(r.metric.value) : null,
        metricUnit: typeof r?.metric?.unit === 'string' ? r.metric.unit : null,
        comparator: typeof r?.limit?.comparator === 'string' ? r.limit.comparator : null,
        limitValue: r?.limit?.value_in_metric_unit !== undefined && r?.limit?.value_in_metric_unit !== null
          ? String(r.limit.value_in_metric_unit)
          : r?.limit?.value !== undefined && r?.limit?.value !== null
            ? String(r.limit.value)
            : null,
        policy: typeof r?.limit?.policy === 'string' ? r.limit.policy : null,
        process: typeof r?.metric?.context?.process === 'string' ? r.metric.context.process : null,
        message: String(r?.message ?? ''),
      }))
      .sort((a: DfxRuleFindingRow, b: DfxRuleFindingRow) => (rankOrder[a.status] ?? 9) - (rankOrder[b.status] ?? 9))

    const report: DfxNormalizedReport = {
      taskId,
      inputSha256: inputHash,
      configurationId: effectiveCfg,
      execution: 'completed',
      exitCode: cmd.exitCode,
      error: null,
      profileId: String(stdoutSummary?.profile?.id ?? dfxDoc?.profile?.id ?? 'public-screening'),
      profileVersion: String(stdoutSummary?.profile?.version ?? dfxDoc?.profile?.version ?? ''),
      profileStatus: String(stdoutSummary?.profile?.status ?? dfxDoc?.profile?.status ?? 'PUBLIC_SCREENING'),
      worstStatus: String(stdoutSummary?.worst_status ?? 'UNKNOWN'),
      familyStatuses: (stdoutSummary?.families && typeof stdoutSummary.families === 'object') ? stdoutSummary.families : {},
      counts: (stdoutSummary?.counts && typeof stdoutSummary.counts === 'object') ? stdoutSummary.counts : {},
      notices: Array.isArray(stdoutSummary?.notices) ? stdoutSummary.notices.map(String) : [],
      findings,
      ledger,
    }
    await put('dfx-normalized.json', report)
    return report
  }

  async runSweep(
    rawConfig: unknown,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<SweepNormalizedReport> {
    const config = validateSweepConfig(rawConfig)
    const { projectPath, resourcesDir, bytes, doc } = this.requireOpenProject()
    await this.workspace.engine.doctor()
    const environment = await this.workspace.engine.activeEnvironment()
    const python = join(environment.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const env = runtimeEnvironment(environment.root)
    const inputHash = sha256(bytes)
    const taskId = randomUUID()
    const taskDir = await createTaskDirectory(resourcesDir, taskId)
    const studyDir = join(taskDir, 'sweep')
    await mkdir(studyDir, { recursive: true })
    const put = async (name: string, val: unknown) => {
      const f = join(taskDir, name)
      await assertSafeTaskWrite(resourcesDir, f)
      await writeFile(f, typeof val === 'string' ? val : JSON.stringify(val, null, 2), 'utf8')
    }

    await put('input.json', bytes.toString('utf8'))
    await put('config.json', config)
    await put('metadata.json', {
      kind: 'sweep',
      mode: config.mode,
      project: projectPath,
      inputSha256: inputHash,
      environmentId: environment.envId,
      environmentRoot: environment.root,
    })

    const dimensions: 1 | 2 = config.axes.length === 2 ? 2 : 1
    const totalRequested = config.axes.reduce((p, a) => p * a.count, 1)

    if (config.mode === 'kit-targets') {
      const kitSpec = compileKitSweepSpec(config)
      await put('kit-sweep-spec.json', kitSpec)
      const cmd = await execute(
        python,
        ['-X', 'utf8', '-I', '-m', 'os_optics_kit', 'sweep', join(taskDir, 'kit-sweep-spec.json'), '--base', join(taskDir, 'input.json'), '--out', studyDir, '--evaluator', 'session', '--overwrite'],
        taskDir,
        env,
        progress,
        signal,
      )
      await put('commands.json', [cmd])
      if (cmd.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      if (cmd.truncated || ![0, 1, 2, 3].includes(cmd.exitCode ?? -1)) {
        throw new Error(cmd.stderr.trim() || cmd.stdout.trim() || 'os-optics-kit sweep failed.')
      }

      const summary = JSON.parse((await this.safeReadBytes(resourcesDir, join(studyDir, 'summary.json'))).toString('utf8'))
      const csvRows = parseCsvRows((await this.safeReadBytes(resourcesDir, join(studyDir, 'table.csv'))).toString('utf8'))

      const rawTargets: any[] = Array.isArray(doc?.targets) ? doc.targets : []
      const chosenTarget = (config.targetId ? rawTargets.find(t => t?.target_id === config.targetId) : rawTargets[0]) ?? rawTargets[0]
      const tid = String(chosenTarget?.target_id ?? config.targetId ?? 'target')
      const bounds = {
        minimum: typeof chosenTarget?.minimum === 'number' ? chosenTarget.minimum : null,
        maximum: typeof chosenTarget?.maximum === 'number' ? chosenTarget.maximum : null,
      }
      const unit = String(summary?.units?.targets?.[tid] ?? chosenTarget?.unit ?? '')

      const ax0 = config.axes[0]!
      const ax1 = config.axes[1]
      const makeGrid = (ax: typeof ax0) =>
        Array.from({ length: ax.count }, (_, k) => Number((ax.start + ((ax.stop - ax.start) * k) / Math.max(1, ax.count - 1)).toFixed(6)))

      const samples: SweepSamplePoint[] = csvRows.map((row, idx) => {
        const xv = Number(row[`param:${ax0.name}`] ?? 0)
        const yv = ax1 ? Number(row[`param:${ax1.name}`] ?? 0) : undefined
        const targetColKey = Object.keys(row).find(k => k === `target:${tid}` || k.startsWith(`target:${tid}:`))
        const rawVal = targetColKey && row[targetColKey] !== '' ? Number(row[targetColKey]) : NaN
        const val = Number.isFinite(rawVal) ? rawVal : null
        const rawOut = String(row.outcome ?? '').toUpperCase()
        const outcome: SweepSamplePoint['outcome'] =
          rawOut === 'PASS' ? 'PASS' : rawOut === 'FAIL' ? 'FAIL' : rawOut === 'OUT_OF_MODEL' ? 'OUT_OF_MODEL' : rawOut === 'ERROR' ? 'ERROR' : 'OTHER'
        return {
          sampleIndex: idx + 1,
          x: xv,
          ...(yv !== undefined ? { y: yv } : {}),
          value: val,
          outcome,
          feasible: outcome === 'PASS',
        }
      })

      const counts = {
        pass: samples.filter(s => s.outcome === 'PASS').length,
        fail: samples.filter(s => s.outcome === 'FAIL').length,
        outOfModel: samples.filter(s => s.outcome === 'OUT_OF_MODEL').length,
        error: samples.filter(s => s.outcome === 'ERROR').length,
      }
      const evaluated = samples.filter(s => s.value !== null)
      let bestSample: SweepSamplePoint | null = null
      for (const s of evaluated) {
        if (!bestSample || bestSample.value === null) bestSample = s
        else if (config.sense === 'minimize' ? s.value! < bestSample.value : s.value! > bestSample.value) bestSample = s
      }

      const report: SweepNormalizedReport = {
        taskId,
        mode: 'kit-targets',
        dimensions,
        inputSha256: inputHash,
        execution: 'completed',
        exitCode: cmd.exitCode,
        error: null,
        metricId: tid,
        metricLabel: `Target ${tid}`,
        unit,
        sense: config.sense,
        bounds,
        requestedSamples: totalRequested,
        evaluatedSamples: evaluated.length,
        counts,
        axes: [
          { name: ax0.name, label: ax0.label, unit: ax0.unit, values: makeGrid(ax0) },
          ...(ax1 ? [{ name: ax1.name, label: ax1.label, unit: ax1.unit, values: makeGrid(ax1) }] : []),
        ],
        samples,
        bestSample,
        config,
      }
      await put('sweep-normalized.json', report)
      return report
    }

    // sensor-mtf mode
    const cmd = await execute(
      python,
      ['-X', 'utf8', '-I', '-c', SENSOR_MTF_SWEEP_PYTHON, join(taskDir, 'input.json'), join(taskDir, 'config.json'), studyDir],
      taskDir,
      env,
      progress,
      signal,
    )
    await put('commands.json', [cmd])
    if (cmd.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    if (cmd.truncated || cmd.exitCode !== 0) {
      throw new Error(cmd.stderr.trim() || cmd.stdout.trim() || 'sensor-mtf parameter sweep failed.')
    }

    const parsed = JSON.parse((await this.safeReadBytes(resourcesDir, join(studyDir, 'summary.json'))).toString('utf8'))
    const samples: SweepSamplePoint[] = Array.isArray(parsed.samples) ? parsed.samples : []
    const evaluated = samples.filter(s => s.value !== null && Number.isFinite(s.value))
    let bestSample: SweepSamplePoint | null = null
    for (const s of evaluated) {
      if (!bestSample || bestSample.value === null) bestSample = s
      else if (config.sense === 'minimize' ? s.value! < bestSample.value : s.value! > bestSample.value) bestSample = s
    }

    const report: SweepNormalizedReport = {
      taskId,
      mode: 'sensor-mtf',
      dimensions,
      inputSha256: inputHash,
      execution: 'completed',
      exitCode: cmd.exitCode,
      error: null,
      metricId: `mtf_${config.mtf.frequencyCycPerMm}`,
      metricLabel: `Worst-field polychromatic MTF @ ${config.mtf.frequencyCycPerMm} lp/mm`,
      unit: 'MTF',
      sense: config.sense,
      bounds: { minimum: config.mtf.minimumMtf, maximum: config.mtf.maximumMtf },
      requestedSamples: totalRequested,
      evaluatedSamples: evaluated.length,
      counts: {
        pass: samples.filter(s => s.outcome === 'PASS').length,
        fail: samples.filter(s => s.outcome === 'FAIL').length,
        outOfModel: samples.filter(s => s.outcome === 'OUT_OF_MODEL').length,
        error: samples.filter(s => s.outcome === 'ERROR').length,
      },
      axes: parsed.axes,
      samples,
      bestSample,
      config,
    }
    await put('sweep-normalized.json', report)
    return report
  }

  async readSweep(taskId: string): Promise<SweepNormalizedReport> {
    if (!/^[a-f0-9-]{36}$/.test(taskId)) throw new Error('Invalid sweep task identity.')
    const { projectPath, resourcesDir } = this.requireOpenProject()
    const taskDir = join(resourcesDir, '.rimeoptics/tasks', taskId)
    await assertSafeTaskDirectory(resourcesDir, taskDir)
    const meta = JSON.parse((await this.safeReadBytes(resourcesDir, join(taskDir, 'metadata.json'))).toString('utf8'))
    if (meta.kind !== 'sweep' || !sameProjectPath(meta.project, projectPath)) {
      throw new Error('Sweep study belongs to another project.')
    }
    return JSON.parse((await this.safeReadBytes(resourcesDir, join(taskDir, 'sweep-normalized.json'))).toString('utf8'))
  }

  async searchGlassCatalog(
    rawQuery: GlassCatalogSearchQuery = {},
    signal?: AbortSignal,
  ): Promise<GlassCatalogSearchResult> {
    const clean: Record<string, unknown> = {}
    if (typeof rawQuery.query === 'string' && rawQuery.query.trim()) {
      const q = rawQuery.query.trim()
      if (q.length > 80 || /[\x00-\x1f]/.test(q)) throw new Error('Invalid glass catalog query text.')
      clean.query = q
    }
    if (typeof rawQuery.manufacturer === 'string' && rawQuery.manufacturer.trim()) {
      const m = rawQuery.manufacturer.trim()
      if (m.length > 64 || /[\x00-\x1f]/.test(m)) throw new Error('Invalid glass manufacturer filter.')
      clean.manufacturer = m
    }
    for (const [k, lo, hi] of [
      ['ndMin', 1.0, 6.0],
      ['ndMax', 1.0, 6.0],
      ['vdMin', 1.0, 200.0],
      ['vdMax', 1.0, 200.0],
      ['targetNd', 1.0, 6.0],
      ['targetVd', 1.0, 200.0],
      ['atNm', 100.0, 25000.0],
      ['thicknessMm', 0.01, 500.0],
    ] as const) {
      const v = rawQuery[k]
      if (v !== undefined) {
        if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
          throw new Error(`Invalid glass catalog filter '${k}'.`)
        }
        clean[k] = v
      }
    }
    if (typeof clean.ndMin === 'number' && typeof clean.ndMax === 'number' && clean.ndMin > clean.ndMax) {
      throw new Error('ndMin must be <= ndMax.')
    }
    if (typeof clean.vdMin === 'number' && typeof clean.vdMax === 'number' && clean.vdMin > clean.vdMax) {
      throw new Error('vdMin must be <= vdMax.')
    }
    if (rawQuery.coversNm !== undefined) {
      if (
        !Array.isArray(rawQuery.coversNm) ||
        rawQuery.coversNm.length !== 2 ||
        !rawQuery.coversNm.every(x => typeof x === 'number' && Number.isFinite(x) && x >= 100 && x <= 25000) ||
        rawQuery.coversNm[0] > rawQuery.coversNm[1]
      ) {
        throw new Error('coversNm must be [minNm, maxNm] with 100 <= minNm <= maxNm <= 25000.')
      }
      clean.coversNm = rawQuery.coversNm
    }
    if (rawQuery.availability !== undefined) {
      if (!['CURRENT', 'LEGACY', 'NOT_STATED'].includes(rawQuery.availability)) {
        throw new Error('availability must be CURRENT, LEGACY, or NOT_STATED.')
      }
      clean.availability = rawQuery.availability
    }
    const includeModelMaterial = rawQuery.includeModelMaterial === true
    const maxLimit = includeModelMaterial ? 6 : 30
    const rawLimit = typeof rawQuery.limit === 'number' && Number.isInteger(rawQuery.limit) ? rawQuery.limit : (includeModelMaterial ? 4 : 12)
    clean.limit = Math.max(1, Math.min(maxLimit, rawLimit))
    clean.includeModelMaterial = includeModelMaterial

    await this.workspace.engine.doctor()
    const environment = await this.workspace.engine.activeEnvironment()
    const python = join(environment.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const env = runtimeEnvironment(environment.root)
    const r = await execute(
      python,
      ['-X', 'utf8', '-I', '-c', SEARCH_GLASS_CATALOG_PYTHON, JSON.stringify(clean)],
      environment.root,
      env,
      undefined,
      signal,
    )
    if (r.cancelled) throw Object.assign(new Error('Glass catalog search was aborted.'), { name: 'AbortError' })
    if (r.truncated || r.exitCode !== 0 || !r.stdout.trim()) {
      throw new Error((r.stderr || r.stdout || 'Public optical glass catalog query failed.').trim().slice(0, 1200))
    }
    return JSON.parse(r.stdout) as GlassCatalogSearchResult
  }

  private async executeGenericOptimizeSpec(
    spec: Record<string, unknown>,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<OptimizeReport> {
    const { projectPath, resourcesDir, bytes } = this.requireOpenProject()
    await this.workspace.engine.doctor()
    const environment = await this.workspace.engine.activeEnvironment()
    const python = join(environment.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const env = runtimeEnvironment(environment.root)
    const inputHash = sha256(bytes)
    const taskId = randomUUID()
    const directory = await createTaskDirectory(resourcesDir, taskId)
    const put = async (name: string, val: unknown) => {
      const f = join(directory, name)
      await assertSafeTaskWrite(resourcesDir, f)
      await writeFile(f, typeof val === 'string' ? val : JSON.stringify(val, null, 2), 'utf8')
    }

    await put('input.json', bytes.toString('utf8'))
    await put('metadata.json', {
      kind: 'generic-optimization',
      project: projectPath,
      inputSha256: inputHash,
      environmentId: environment.envId,
      environmentRoot: environment.root,
    })
    await put('request.json', spec)
    await put('state.json', { state: 'running' })

    let result: any = null
    let error: string | null = null
    let command: any = null
    let wasCancelled = false

    try {
      command = await execute(
        python,
        ['-X', 'utf8', '-I', '-m', 'os_optics_kit', 'optimize', join(directory, 'request.json'), '--out', join(directory, 'optimize')],
        directory,
        env,
        progress,
        signal,
      )
      await put('commands.json', [command])
      if (command.cancelled) {
        wasCancelled = true
        throw new Error('Optimization was cancelled.')
      }
      if (command.truncated) throw new Error('Kit optimization output exceeded bounds.')
      if (![0, 1, 2].includes(command.exitCode ?? -1)) {
        const rawDiag = (command.stderr || command.stdout || '').trim()
        let msg = rawDiag || `os-optics-kit optimize failed with exit code ${command.exitCode}.`
        try {
          const parsed = JSON.parse(rawDiag)
          if (parsed?.error?.code) {
            const prob = Array.isArray(parsed.error.problems) && parsed.error.problems.length > 0
              ? ` (${parsed.error.problems.map((p: any) => p?.message ?? JSON.stringify(p)).slice(0, 3).join('; ')})`
              : ''
            msg = `${parsed.error.code}: ${parsed.error.message ?? rawDiag}${prob}`
          }
        } catch {}
        throw new Error(msg.slice(0, 1800))
      }
      result = JSON.parse((await this.safeReadBytes(resourcesDir, join(directory, 'optimize', 'result.json'))).toString('utf8'))
      if (result.schema !== 'os-optics-kit.optimize' || result.schema_version !== 1) {
        throw new Error('Kit optimization did not complete its result contract.')
      }
      if (result?.best) {
        const bestBytes = await this.safeReadBytes(resourcesDir, join(directory, 'optimize', 'best-project.json'))
        await put('metadata.json', {
          kind: 'generic-optimization',
          project: projectPath,
          inputSha256: inputHash,
          bestCandidateSha256: sha256(bestBytes),
          environmentId: environment.envId,
          environmentRoot: environment.root,
        })
      }
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') wasCancelled = true
      error = wasCancelled ? 'Optimization was cancelled.' : (e instanceof Error ? e.message : 'Optimization failed.')
    }

    const report: OptimizeReport = {
      taskId,
      inputSha256: inputHash,
      execution: error ? 'failed' : 'completed',
      exitCode: command?.exitCode ?? null,
      verified: !error && verificationPassed(result),
      candidateAvailable: !!result?.best,
      result,
      error,
      ...(wasCancelled ? { cancelled: true } : {}),
    }
    await put('optimization.json', report)
    await put('state.json', { state: wasCancelled ? 'cancelled' : report.execution })
    return report
  }

  async runGenericOptimize(
    rawConfig: unknown,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<OptimizeReport> {
    const config = validateGenericOptimizeConfig(rawConfig)
    const { doc } = this.requireOpenProject()
    const rawTargets: any[] = Array.isArray(doc?.targets) ? doc.targets : []
    if (!rawTargets.some(t => t?.target_id === config.objectiveTargetId)) {
      throw new Error(`Project does not declare target '${config.objectiveTargetId}'. Add a target first or pass explicit paraxial/solids objectives.`)
    }
    const spec = compileGenericOptimizeSpec(config, doc, 'input.json')
    return this.executeGenericOptimizeSpec(spec, progress, signal)
  }

  async runCustomOptimize(
    rawConfig: unknown,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<OptimizeReport> {
    const config: CustomOptimizeConfig = validateCustomOptimizeConfig(rawConfig)
    const { doc } = this.requireOpenProject()
    const spec = compileCustomOptimizeSpec(config, doc, 'input.json')
    return this.executeGenericOptimizeSpec(spec, progress, signal)
  }

  async readGenericOptimize(taskId: string): Promise<OptimizeReport> {
    if (!/^[a-f0-9-]{36}$/.test(taskId)) throw new Error('Invalid optimization identity.')
    const { projectPath, resourcesDir } = this.requireOpenProject()
    const directory = join(resourcesDir, '.rimeoptics/tasks', taskId)
    await assertSafeTaskDirectory(resourcesDir, directory)
    const meta = JSON.parse((await this.safeReadBytes(resourcesDir, join(directory, 'metadata.json'))).toString('utf8'))
    if (meta.kind !== 'generic-optimization' || !sameProjectPath(meta.project, projectPath)) {
      throw new Error('Optimization belongs to another project.')
    }
    const report = JSON.parse((await this.safeReadBytes(resourcesDir, join(directory, 'optimization.json'))).toString('utf8')) as OptimizeReport
    const inputBytes = await this.safeReadBytes(resourcesDir, join(directory, 'input.json'))
    if (report.taskId !== taskId || report.inputSha256 !== meta.inputSha256 || sha256(inputBytes) !== meta.inputSha256) {
      throw new Error('Optimization input identity mismatch.')
    }
    if (report.result !== null) {
      const diskResult = JSON.parse((await this.safeReadBytes(resourcesDir, join(directory, 'optimize', 'result.json'))).toString('utf8'))
      assertEquivalent(JSON.stringify(report.result), JSON.stringify(diskResult))
    }
    report.verified = report.execution === 'completed' && verificationPassed(report.result)
    return report
  }

  async adoptGenericOptimize(taskId: string) {
    const report = await this.readGenericOptimize(taskId)
    const { projectPath, resourcesDir, bytes, text } = this.requireOpenProject()
    if (!report.verified || sha256(bytes) !== report.inputSha256) {
      throw new Error('Adoption requires both REPRODUCED and dense verification gates on unchanged project input.')
    }
    const directory = join(resourcesDir, '.rimeoptics/tasks', taskId)
    const meta = JSON.parse((await this.safeReadBytes(resourcesDir, join(directory, 'metadata.json'))).toString('utf8'))
    const candidateBytes = await this.safeReadBytes(resourcesDir, join(directory, 'optimize', 'best-project.json'))
    if (typeof meta.bestCandidateSha256 === 'string' && sha256(candidateBytes) !== meta.bestCandidateSha256) {
      throw new Error('Candidate project bytes do not match the hash recorded during optimization verification.')
    }
    const candidateVector = report.result?.best?.candidate
    if (!candidateVector || typeof candidateVector !== 'object' || Array.isArray(candidateVector)) {
      throw new Error('Verified optimization report is missing recorded best.candidate parameters.')
    }

    // Reconstruct the expected candidate directly from verified input.json + request.json + best.candidate
    // and assert semantic equivalence with best-project.json before running os-optics project check.
    await this.workspace.engine.doctor()
    const environment = await this.workspace.engine.activeEnvironment()
    const python = join(environment.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const recordedVecPath = join(directory, 'adopt-candidate-vector.json')
    await assertSafeTaskWrite(resourcesDir, recordedVecPath)
    await writeFile(recordedVecPath, JSON.stringify(candidateVector), 'utf8')
    const replayCmd = await execute(
      python,
      ['-X', 'utf8', '-I', '-c', RECONSTRUCT_GENERIC_CANDIDATE_PYTHON, join(directory, 'request.json'), recordedVecPath],
      directory,
      runtimeEnvironment(environment.root),
    )
    if (replayCmd.cancelled || replayCmd.truncated || replayCmd.exitCode !== 0 || !replayCmd.stdout.trim()) {
      throw new Error(`Unable to replay verified optimization candidate parameters: ${(replayCmd.stderr || replayCmd.stdout).slice(0, 800)}`)
    }
    try {
      assertEquivalent(replayCmd.stdout, candidateBytes.toString('utf8'))
    } catch {
      throw new Error('Candidate project does not match the recorded verified optimization solution.')
    }

    const afterText = preserveNativeOmissions(text, candidateBytes.toString('utf8'))
    const stagedCheck = join(directory, 'adopt-check.json')
    await assertSafeTaskWrite(resourcesDir, stagedCheck)
    await writeFile(stagedCheck, afterText, 'utf8')
    const checkCmd = await execute(
      python,
      ['-X', 'utf8', '-I', '-m', 'os_optics', 'project', 'check', stagedCheck, '--pattern-dir', resourcesDir],
      resourcesDir,
      runtimeEnvironment(environment.root),
    )
    if (checkCmd.cancelled || checkCmd.truncated || checkCmd.exitCode !== 0) {
      throw new Error(`Engine project check refused optimization candidate: ${checkCmd.stderr.trim() || checkCmd.stdout.slice(0, 800)}`)
    }

    const adopted = await this.workspace.store.replaceFromEngine(afterText)
    const marker = join(directory, 'adoption.json')
    await assertSafeTaskWrite(resourcesDir, marker)
    await writeFile(
      marker,
      JSON.stringify({
        kind: 'adoption',
        project: projectPath,
        taskId,
        inputSha256: report.inputSha256,
        candidateSha256: sha256(candidateBytes),
      }),
      'utf8',
    )
    return adopted
  }

  async runAssemblyPlan(
    options: AssemblyPlanOptions = {},
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<{
    taskId: string
    inputSha256: string
    execution: 'completed' | 'failed'
    exitCode: number | null
    error: string | null
    planSummary: unknown
    planDocument: unknown
    designBom: unknown
    purchaseBom: unknown
  }> {
    const { projectPath, resourcesDir, bytes } = this.requireOpenProject()
    await this.workspace.engine.doctor()
    const environment = await this.workspace.engine.activeEnvironment()
    const inputHash = sha256(bytes)
    const taskId = randomUUID()
    const taskDir = await createTaskDirectory(resourcesDir, taskId)
    const planDir = join(taskDir, 'assembly-plan')
    const put = async (name: string, val: unknown) => {
      const f = join(taskDir, name)
      await assertSafeTaskWrite(resourcesDir, f)
      await writeFile(f, typeof val === 'string' ? val : JSON.stringify(val, null, 2), 'utf8')
    }

    const inputPath = join(taskDir, 'input.json')
    await put('input.json', bytes.toString('utf8'))
    await put('metadata.json', {
      kind: 'assembly-plan',
      project: projectPath,
      inputSha256: inputHash,
      environmentId: environment.envId,
      hasCustomMechanicalCatalog: Boolean(options.mechanicalCatalog),
    })

    let mechArgs: string[] = []
    if (options.mechanicalCatalog && typeof options.mechanicalCatalog === 'object') {
      const mechPath = join(taskDir, 'user-mechanical-catalog.json')
      await put('user-mechanical-catalog.json', options.mechanicalCatalog)
      mechArgs = ['--mechanical', mechPath]
    }

    const deriveArgs = [
      'assembly',
      'plan',
      'derive',
      inputPath,
      '--out',
      planDir,
      ...mechArgs,
      ...(typeof options.beamHeightMm === 'number' ? ['--beam-height-mm', String(options.beamHeightMm)] : []),
      ...(Array.isArray(options.maxBoardSizeMm) ? ['--max-board-size-mm', String(options.maxBoardSizeMm[0]), String(options.maxBoardSizeMm[1])] : []),
    ]
    const deriveCmd = await this.workspace.engine.command(deriveArgs, resourcesDir, progress, signal)
    const commands = [deriveCmd]
    if (deriveCmd.cancelled) throw Object.assign(new Error('Assembly plan derivation was aborted.'), { name: 'AbortError' })
    if (deriveCmd.truncated || ![0, 1, 2].includes(deriveCmd.exitCode ?? -1)) {
      await put('commands.json', commands)
      let structuredErr = deriveCmd.stderr.trim() || deriveCmd.stdout.trim() || 'os-optics assembly plan derive refused this project.'
      try {
        const parsed = JSON.parse(deriveCmd.stdout.trim() || deriveCmd.stderr.trim())
        if (parsed?.error?.code) {
          structuredErr = `${parsed.error.code}: ${parsed.error.message ?? structuredErr}`
        }
      } catch {}
      return {
        taskId,
        inputSha256: inputHash,
        execution: 'failed',
        exitCode: deriveCmd.exitCode,
        error: structuredErr.slice(0, 1800),
        planSummary: null,
        planDocument: null,
        designBom: null,
        purchaseBom: null,
      }
    }

    let planSummary: unknown = null
    try { planSummary = JSON.parse(deriveCmd.stdout) } catch { planSummary = { text: deriveCmd.stdout.slice(0, 4000) } }

    let planDocument: unknown = null
    try {
      planDocument = JSON.parse((await this.safeReadBytes(resourcesDir, join(planDir, 'plan.json'))).toString('utf8'))
    } catch {
      planDocument = null
    }

    let designBom: unknown = null
    const designBomPath = join(taskDir, 'design-bom.json')
    await assertSafeTaskWrite(resourcesDir, designBomPath)
    const dBomCmd = await this.workspace.engine.command(['assembly', 'plan', 'bom', '--design', '--out', designBomPath, ...mechArgs, planDir], resourcesDir, progress, signal)
    commands.push(dBomCmd)
    if (!dBomCmd.cancelled && !dBomCmd.truncated && dBomCmd.exitCode === 0) {
      try { designBom = JSON.parse((await this.safeReadBytes(resourcesDir, designBomPath)).toString('utf8')) } catch {}
    }

    let purchaseBom: unknown = null
    if (options.includePurchaseBom !== false) {
      const purchaseBomPath = join(taskDir, 'purchase-bom.json')
      await assertSafeTaskWrite(resourcesDir, purchaseBomPath)
      const pBomCmd = await this.workspace.engine.command(['assembly', 'plan', 'bom', '--purchase', '--out', purchaseBomPath, ...mechArgs, planDir], resourcesDir, progress, signal)
      commands.push(pBomCmd)
      if (!pBomCmd.cancelled && !pBomCmd.truncated && pBomCmd.exitCode === 0) {
        try { purchaseBom = JSON.parse((await this.safeReadBytes(resourcesDir, purchaseBomPath)).toString('utf8')) } catch {}
      }
    }

    await put('commands.json', commands)
    const report = {
      taskId,
      inputSha256: inputHash,
      execution: 'completed' as const,
      exitCode: deriveCmd.exitCode,
      error: null,
      planSummary,
      planDocument,
      designBom,
      purchaseBom,
    }
    await put('assembly-report.json', report)
    return report
  }

  async exportLinearNetwork(
    options: LinearNetworkOptions = {},
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<{
    taskId: string
    inputSha256: string
    execution: 'completed' | 'failed'
    exitCode: number | null
    error: string | null
    network: unknown
  }> {
    const { projectPath, resourcesDir, bytes } = this.requireOpenProject()
    await this.workspace.engine.doctor()
    const inputHash = sha256(bytes)
    const taskId = randomUUID()
    const taskDir = await createTaskDirectory(resourcesDir, taskId)
    const inputPath = join(taskDir, 'input.json')
    const outPath = join(taskDir, 'linear-network.json')
    await assertSafeTaskWrite(resourcesDir, inputPath)
    await assertSafeTaskWrite(resourcesDir, outPath)
    await writeFile(inputPath, bytes)
    await writeFile(join(taskDir, 'metadata.json'), JSON.stringify({ kind: 'linear-network', project: projectPath, inputSha256: inputHash, options }, null, 2))

    const args = [
      'project',
      'network',
      inputPath,
      '--pattern-dir',
      resourcesDir,
      '--out',
      outPath,
      ...(typeof options.wavelengthNm === 'number' ? ['--wavelength-nm', String(options.wavelengthNm)] : []),
      ...(options.observationId ? ['--observation', options.observationId] : []),
      ...(options.sourceId ? ['--source', options.sourceId] : []),
      ...(options.configuration ? ['--configuration', options.configuration] : []),
    ]
    const cmd = await this.workspace.engine.command(args, resourcesDir, progress, signal)
    await writeFile(join(taskDir, 'commands.json'), JSON.stringify([cmd], null, 2))
    if (cmd.cancelled) throw Object.assign(new Error('Linear network export was aborted.'), { name: 'AbortError' })
    if (cmd.truncated || cmd.exitCode !== 0) {
      return {
        taskId,
        inputSha256: inputHash,
        execution: 'failed',
        exitCode: cmd.exitCode,
        error: (cmd.stderr.trim() || cmd.stdout.trim() || 'os-optics project network refused this project.').slice(0, 1800),
        network: null,
      }
    }
    const network = JSON.parse((await this.safeReadBytes(resourcesDir, outPath)).toString('utf8'))
    return {
      taskId,
      inputSha256: inputHash,
      execution: 'completed',
      exitCode: 0,
      error: null,
      network,
    }
  }
}
