import { validateTemplateId, type ProjectTemplateId } from '../shared/project'
import { assertPlotShape } from '../shared/science-shapes'
import { existsSync } from 'node:fs'
import { readFile, writeFile, readdir, lstat, unlink, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { createTaskDirectory, assertSafeTaskDirectory, assertSafeTaskWrite } from './task-path'
import { readScientific, scientificJson, validateAnalysis, sensorSettings, chromaticSettings, validateAnalysisReport } from './science'
import { Engine, runArgs, type CommandRecord } from './engine'
import { ProjectStore, atomicWrite, inspectBytes } from './project-store'
import { assertEquivalent, assertOnlyPoseChanged, poseOperation, validateEdit } from './native-edit'
import { planModelEdit, assertPlannedResult, preserveNativeOmissions } from './model-editor'
const DIFFRACTION_IMAGING_PYTHON = `
import json, sys
import os_optics.results as ores

run_dir = sys.argv[1]
monitor = sys.argv[2]
try:
    rr = ores.load_run(run_dir, verify=True)
    raw_ans = rr.imaging(monitor)
    doc = raw_ans.model_dump(mode='json', by_alias=True) if hasattr(raw_ans, 'model_dump') else (raw_ans.dict(by_alias=True) if hasattr(raw_ans, 'dict') else raw_ans)
except Exception as exc:
    code = getattr(exc, 'code', None) or exc.__class__.__name__
    sys.stdout.write(json.dumps({'ok': False, 'error': {'code': str(code), 'message': str(exc)}}, ensure_ascii=True))
    sys.exit(1)

arrays = doc.get('arrays') if isinstance(doc, dict) else None
if isinstance(arrays, dict):
    for key, val in list(arrays.items()):
        if not key.endswith('.psf') or not isinstance(val, dict):
            continue
        kernel = val.get('kernel')
        if not isinstance(kernel, list) or len(kernel) <= 64 or not isinstance(kernel[0], list):
            continue
        n = len(kernel)
        m = 64
        down = []
        for r in range(m):
            r0 = (r * n) // m
            r1 = max(r0 + 1, ((r + 1) * n) // m)
            row_out = []
            for c in range(m):
                c0 = (c * n) // m
                c1 = max(c0 + 1, ((c + 1) * n) // m)
                total = 0.0
                cnt = 0
                for rr_i in range(r0, r1):
                    krow = kernel[rr_i]
                    for cc_i in range(c0, c1):
                        total += float(krow[cc_i])
                        cnt += 1
                row_out.append(round(total / max(1, cnt), 8))
            down.append(row_out)
        val['native_samples'] = int(val.get('samples') or n)
        val['kernel'] = down

sys.stdout.write(json.dumps(doc, ensure_ascii=True))
`
const CHROMATIC_ANALYSIS_PYTHON = `
import json, math, sys
import os_optics.results as ores
from os_optics.local.json_api import call_method

run_dir = sys.argv[1]
req_path = sys.argv[2]
with open(req_path, 'r', encoding='utf-8') as fh:
    cfg = json.load(fh)

rr = ores.load_run(run_dir, verify=True)
doc = rr.project
monitor = cfg['observation_id']
ref_wl = float(cfg['reference_wavelength_nm'])
user_wls = [float(w) for w in cfg['wavelengths_nm']]
stop_id = cfg.get('stop_surface_id')
fields = cfg['fields']

wl_map = {round(w, 6): w for w in user_wls}
ref_key = round(ref_wl, 6)
if ref_key not in wl_map:
    wl_map[ref_key] = ref_wl
else:
    ref_wl = wl_map[ref_key]
eval_wls = [wl_map[k] for k in sorted(wl_map.keys())]

mono = {}
lateral_error = None
for wl in [ref_wl] + [w for w in eval_wls if round(w, 6) != ref_key]:
    sreq = {
        'schema_version': '1.0',
        'observation_id': monitor,
        'spectrum': [{'wavelength_nm': wl, 'weight': 1.0}],
        'reference_wavelength_nm': wl,
        'fields': fields,
        'frequencies_cyc_per_mm': [],
        'mtf': False,
        'relative_illumination': False,
        'pupil_samples': [16],
    }
    if stop_id:
        sreq['stop_surface_id'] = stop_id
    try:
        mono[round(wl, 6)] = rr.sensor_imaging(sreq)
    except Exception as exc:
        if lateral_error is None:
            lateral_error = str(exc)

ref_ans = mono.get(ref_key)
train_components = []
if isinstance(ref_ans, dict):
    for surf in ((ref_ans.get('train') or {}).get('surfaces') or []):
        if isinstance(surf, str) and '/' in surf:
            cid = surf.split('/', 1)[0]
            if cid not in train_components:
                train_components.append(cid)
if not train_components and isinstance(doc, dict):
    for comp in (doc.get('components') or []):
        if isinstance(comp, dict) and isinstance(comp.get('instance_id'), str) and (comp.get('optical_model_id') or comp.get('product')):
            train_components.append(comp['instance_id'])

sensor_origin = None
sensor_normal = None
if isinstance(ref_ans, dict) and isinstance(ref_ans.get('sensor'), dict):
    so = ref_ans['sensor'].get('origin_mm')
    sn = ref_ans['sensor'].get('normal')
    if isinstance(so, list) and len(so) == 3:
        sensor_origin = [float(x) for x in so]
    if isinstance(sn, list) and len(sn) == 3:
        sensor_normal = [float(x) for x in sn]

lateral_fields = []
max_disp = None
if isinstance(ref_ans, dict) and isinstance((ref_ans.get('positions') or [None])[0], dict):
    ref_pfields = ref_ans['positions'][0].get('fields') or []
    for idx, fspec in enumerate(fields):
        fid = str(fspec['field_id'])
        ang = float(fspec['angle_deg'])
        az = float(fspec['azimuth_deg'])
        rf = ref_pfields[idx] if idx < len(ref_pfields) else {}
        rcr = rf.get('chief_ray') if isinstance(rf, dict) else None
        rhit_raw = rcr.get('value') if isinstance(rcr, dict) else None
        rhit = [float(rhit_raw[0]), float(rhit_raw[1])] if isinstance(rhit_raw, list) and len(rhit_raw) == 2 else None
        rheight = math.hypot(rhit[0], rhit[1]) if rhit is not None else None
        if rhit is not None and rheight is not None and rheight > 1e-9:
            eru, erv = rhit[0] / rheight, rhit[1] / rheight
        else:
            az_rad = math.radians(az)
            eru, erv = math.cos(az_rad), math.sin(az_rad)
        samples = []
        for wl in eval_wls:
            wkey = round(wl, 6)
            wans = mono.get(wkey)
            wpf = ((wans.get('positions') or [{}])[0].get('fields') or []) if isinstance(wans, dict) else []
            wf = wpf[idx] if idx < len(wpf) else {}
            wcr = wf.get('chief_ray') if isinstance(wf, dict) else None
            whit_raw = wcr.get('value') if isinstance(wcr, dict) else None
            whit = [float(whit_raw[0]), float(whit_raw[1])] if isinstance(whit_raw, list) and len(whit_raw) == 2 else None
            status = str(wcr.get('status')) if isinstance(wcr, dict) and isinstance(wcr.get('status'), str) else ('MODELED' if whit is not None else 'UNAVAILABLE')
            reason = str(wcr.get('reason')) if isinstance(wcr, dict) and isinstance(wcr.get('reason'), str) else None
            inside = wcr.get('inside_sensor') if isinstance(wcr, dict) and isinstance(wcr.get('inside_sensor'), bool) else None
            if whit is not None and rhit is not None:
                if wkey == ref_key:
                    du, dv = 0.0, 0.0
                else:
                    du, dv = whit[0] - rhit[0], whit[1] - rhit[1]
                rad_shift = du * eru + dv * erv
                mag = math.hypot(du, dv)
                if max_disp is None or mag > max_disp:
                    max_disp = mag
                samples.append({
                    'wavelength_nm': wl,
                    'status': status,
                    'hit_mm': whit,
                    'delta_uv_mm': [du, dv],
                    'radial_shift_mm': rad_shift,
                    'lateral_magnitude_mm': mag,
                    'inside_sensor': inside,
                    'reason': reason,
                })
            else:
                samples.append({
                    'wavelength_nm': wl,
                    'status': 'UNAVAILABLE',
                    'hit_mm': whit,
                    'delta_uv_mm': None,
                    'radial_shift_mm': None,
                    'lateral_magnitude_mm': None,
                    'inside_sensor': inside,
                    'reason': reason or lateral_error or 'CHIEF_RAY_UNAVAILABLE',
                })
        lateral_fields.append({
            'field_id': fid,
            'angle_deg': ang,
            'azimuth_deg': az,
            'reference_hit_mm': rhit,
            'reference_height_mm': rheight,
            'samples': samples,
        })
    lateral_doc = {
        'status': 'MODELED' if max_disp is not None else 'UNAVAILABLE',
        'basis': 'os-optics sensor_imaging geometric chief ray through aperture stop centre on observation plane relative to reference wavelength',
        'unit': 'mm',
        'reason': None if max_disp is not None else (lateral_error or 'NO_VALID_CHIEF_RAYS'),
        'max_displacement_mm': max_disp,
        'fields': lateral_fields,
    }
else:
    lateral_doc = {
        'status': 'UNAVAILABLE',
        'basis': 'os-optics sensor_imaging geometric chief ray through aperture stop centre on observation plane relative to reference wavelength',
        'unit': 'mm',
        'reason': lateral_error or 'SENSOR_IMAGING_UNAVAILABLE',
        'max_displacement_mm': None,
        'fields': [],
    }

long_samples = []
long_status = 'UNAVAILABLE'
long_reason = None
afocal = False
ref_bfl = None
ref_efl = None
axial_span = None
explicit_tol_cfg = cfg.get('coaxial_tolerance')
used_tol = None
if isinstance(explicit_tol_cfg, dict) and isinstance(explicit_tol_cfg.get('lateral_mm'), (int, float)) and isinstance(explicit_tol_cfg.get('tilt_rad'), (int, float)):
    used_tol = {
        'lateral_mm': float(explicit_tol_cfg['lateral_mm']),
        'tilt_rad': float(explicit_tol_cfg['tilt_rad']),
    }
long_basis = (
    f"os-optics paraxial_analysis with explicit relaxed coaxial_tolerance (lateral <= {used_tol['lateral_mm']} mm, tilt <= {used_tol['tilt_rad']} rad)"
    if used_tol is not None
    else 'os-optics paraxial_analysis rear_focal_point_mm projected along outgoing optical axis relative to reference wavelength'
)
modeled_sample_status = 'APPROXIMATE_COAXIAL' if used_tol is not None else 'MODELED'

if train_components and isinstance(doc, dict):
    def eval_parax(wl_nm, tol):
        preq = {'components': train_components, 'wavelength_nm': wl_nm}
        if tol is not None:
            preq['coaxial_tolerance'] = tol
        reply, _ = call_method('paraxial_analysis', {'document': doc, 'request': preq})
        return reply

    pref = eval_parax(ref_wl, used_tol)

    sys_ref = pref.get('system') if isinstance(pref, dict) else None
    if pref.get('ok') is False or not isinstance(sys_ref, dict):
        err = (pref.get('error') or {}) if isinstance(pref, dict) else {}
        probs = err.get('problems') or []
        long_reason = (probs[0].get('message') if probs and isinstance(probs[0], dict) else None) or err.get('code') or 'PARAXIAL_UNAVAILABLE'
    elif sys_ref.get('afocal') is True or not isinstance(sys_ref.get('rear_focal_point_mm'), list):
        afocal = bool(sys_ref.get('afocal'))
        long_reason = 'AFOCAL_SYSTEM' if afocal else 'NO_FINITE_REAR_FOCUS'
    else:
        ref_rear = [float(x) for x in sys_ref['rear_focal_point_mm']]
        ref_bfl = float(sys_ref['bfl_mm']) if isinstance(sys_ref.get('bfl_mm'), (int, float)) else None
        ref_efl = float(sys_ref['efl_mm']) if isinstance(sys_ref.get('efl_mm'), (int, float)) else None
        stretches = pref.get('axis_path') or []
        raw_axis = (stretches[-1].get('direction') if stretches and isinstance(stretches[-1], dict) else None) or pref.get('optical_axis') or [0.0, 0.0, 1.0]
        ax_norm = math.hypot(raw_axis[0], math.hypot(raw_axis[1], raw_axis[2])) or 1.0
        out_axis = [float(raw_axis[0]) / ax_norm, float(raw_axis[1]) / ax_norm, float(raw_axis[2]) / ax_norm]
        shifts = []
        for wl in eval_wls:
            wkey = round(wl, 6)
            mans = mono.get(wkey)
            sefl = float(mans['focal_length']['value']) if isinstance(mans, dict) and isinstance(mans.get('focal_length'), dict) and isinstance(mans['focal_length'].get('value'), (int, float)) else None
            pw = pref if wkey == ref_key else eval_parax(wl, used_tol)
            sw = pw.get('system') if isinstance(pw, dict) and pw.get('ok') is not False else None
            if isinstance(sw, dict) and isinstance(sw.get('rear_focal_point_mm'), list) and len(sw['rear_focal_point_mm']) == 3:
                rear = [float(x) for x in sw['rear_focal_point_mm']]
                fshift = 0.0 if wkey == ref_key else sum((rear[k] - ref_rear[k]) * out_axis[k] for k in range(3))
                sdefocus = sum((rear[k] - sensor_origin[k]) * sensor_normal[k] for k in range(3)) if sensor_origin and sensor_normal else None
                shifts.append(fshift)
                long_samples.append({
                    'wavelength_nm': wl,
                    'status': modeled_sample_status,
                    'efl_mm': float(sw['efl_mm']) if isinstance(sw.get('efl_mm'), (int, float)) else None,
                    'sensor_efl_mm': sefl,
                    'bfl_mm': float(sw['bfl_mm']) if isinstance(sw.get('bfl_mm'), (int, float)) else None,
                    'focus_shift_mm': fshift,
                    'sensor_defocus_mm': sdefocus,
                    'reason': None,
                })
            else:
                long_samples.append({
                    'wavelength_nm': wl,
                    'status': 'UNAVAILABLE',
                    'efl_mm': None,
                    'sensor_efl_mm': sefl,
                    'bfl_mm': None,
                    'focus_shift_mm': None,
                    'sensor_defocus_mm': None,
                    'reason': 'WAVELENGTH_OUT_OF_BAND_OR_PARAXIAL_REFUSED',
                })
        if shifts:
            long_status = modeled_sample_status
            axial_span = max(shifts) - min(shifts)
else:
    long_reason = 'NO_OPTICAL_TRAIN_COMPONENTS'

if not long_samples:
    for wl in eval_wls:
        wkey = round(wl, 6)
        mans = mono.get(wkey)
        sefl = float(mans['focal_length']['value']) if isinstance(mans, dict) and isinstance(mans.get('focal_length'), dict) and isinstance(mans['focal_length'].get('value'), (int, float)) else None
        long_samples.append({
            'wavelength_nm': wl,
            'status': 'UNAVAILABLE',
            'efl_mm': None,
            'sensor_efl_mm': sefl,
            'bfl_mm': None,
            'focus_shift_mm': None,
            'sensor_defocus_mm': None,
            'reason': long_reason,
        })

out_doc = {
    'schema': 'rimeoptics.chromatic_aberration',
    'schema_version': '1.0',
    'observation_id': monitor,
    'reference_wavelength_nm': ref_wl,
    'wavelengths_nm': eval_wls,
    'train_components': train_components,
    'longitudinal': {
        'status': long_status,
        'basis': long_basis,
        'unit': 'mm',
        'reason': long_reason,
        'afocal': afocal,
        'coaxial_tolerance': used_tol,
        'reference_bfl_mm': ref_bfl,
        'reference_efl_mm': ref_efl,
        'axial_span_mm': axial_span,
        'samples': long_samples,
    },
    'lateral': lateral_doc,
}
sys.stdout.write(json.dumps(out_doc))
`

const PROTOTYPE_SECTION_PYTHON = `
import json, sys
from os_optics.local.json_api import call_method

input_path = sys.argv[1]
targets = json.loads(sys.argv[2])
with open(input_path, 'r', encoding='utf-8') as fh:
    doc = json.load(fh)

solids = None
try:
    sol_ans, _ = call_method('inspect_optical_solids', {'document': doc})
    if isinstance(sol_ans, dict) and sol_ans.get('ok') is not False:
        solids = sol_ans
except Exception:
    solids = None

out = {}
for key, run_dir in targets:
    entry = {'schema': 'rimeoptics.prototype_section', 'schema_version': '1.0', 'section': None, 'other_axes': [], 'solids': solids}
    try:
        sec_ans, _ = call_method('optical_section', {'document_or_run': run_dir, 'instance_id': 'ALL', 'plane': 'XZ', 'svg': False})
        if isinstance(sec_ans, dict) and sec_ans.get('ok'):
            entry['section'] = sec_ans.get('section')
            entry['other_axes'] = sec_ans.get('other_axes') or []
    except Exception:
        pass
    out[key] = entry

sys.stdout.write(json.dumps(out, ensure_ascii=True))
`

export class Workspace {
  private runs = new Map<string, { directory: string; resources: string; inputSha256: string; envId: string; root: string; configurations?: Record<string, string> }>()
  private latestRunReport: any = null
  constructor(readonly store: ProjectStore, readonly engine: Engine) {}
  currentRunReport(): any | null {
    if (!this.latestRunReport || !this.store.loaded) return null
    const currentHash = createHash('sha256').update(this.store.bytes()).digest('hex')
    return this.latestRunReport.inputSha256 === currentHash ? this.latestRunReport : null
  }
  private async task(path = this.store.path, bytes = this.store.bytes()) {
    if (!path) throw new Error('Open a project first.')
    const environment = this.engine.currentEnvironment() ?? await this.engine.activeEnvironment()
    const directory = await createTaskDirectory(dirname(path), randomUUID())
    const write = async (file: string, data: string | Buffer) => {
      await assertSafeTaskWrite(dirname(path), file)
      await writeFile(file, data)
    }
    await write(join(directory, 'metadata.json'), JSON.stringify({ formatVersion: 1, startedAt: new Date().toISOString(), inputSha256: createHash('sha256').update(bytes).digest('hex'), environmentId: environment.envId, environmentRoot: environment.root }))
    const input = join(directory, 'input.json')
    await write(input, bytes)
    return { directory, input, resources: dirname(path), environmentId: environment.envId, environmentRoot: environment.root }
  }
  private taskCommand(task: { environmentId: string; environmentRoot: string }, args: string[], cwd: string, progress?: (text: string) => void, signal?: AbortSignal) {
    return this.engine.inEnvironment({ envId: task.environmentId, root: task.environmentRoot }, () => this.engine.command(args, cwd, progress, signal))
  }
  private async taskWrite(path: string, data: string | Buffer) {
    await assertSafeTaskWrite(dirname(this.store.path!), path)
    await writeFile(path, data)
  }
  private async record(directory: string, records: CommandRecord[]) {
    await this.taskWrite(join(directory, 'commands.json'), JSON.stringify(records, null, 2))
  }
  async create(path: string, imagingOrTemplate: boolean | ProjectTemplateId = false, progress?: (text: string) => void) {
    const template: ProjectTemplateId = typeof imagingOrTemplate === 'boolean'
      ? (imagingOrTemplate ? 'sensor_imaging' : 'beam_expander')
      : validateTemplateId(imagingOrTemplate)
    const imaging = template === 'sensor_imaging'
    // Refuse an existing destination upfront before polluting .rimeoptics/tasks/.
    try {
      await lstat(path)
      throw Object.assign(new Error('Destination file already exists; choose a new project filename.'), { code: 'EEXIST' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await this.engine.doctor()
    const catalog = imaging ? [] : await this.engine.prepareCatalog(progress)
    const result = imaging ? null : await this.engine.command(['project', 'example', '--kind', template], dirname(path), progress)
    if (result && (result.exitCode !== 0 || result.truncated)) throw new Error('Native example creation failed.')
    const bytes = imaging ? await readFile(join(this.engine.examples, 'sensor-imaging.json')) : Buffer.from(result!.stdout, 'utf8')
    inspectBytes(bytes)
    // Stage every fallible task write against B, without changing the active A.
    const task = await this.task(path, bytes)
    await assertSafeTaskWrite(task.resources, join(task.directory, 'commands.json'))
    await writeFile(join(task.directory, 'commands.json'), JSON.stringify([...catalog, ...(result ? [result] : [])], null, 2))
    // Never overwrite an existing design. Commit the store only after setup succeeds.
    let created = false
    try {
      const file = await open(path, 'wx')
      created = true
      try { await file.writeFile(bytes); await file.sync() } finally { await file.close() }
      await this.store.load(path)
    } catch (error) {
      if (created) await unlink(path).catch(() => {})
      throw error
    }
    return this.store.snapshot()
  }
  async edit(value: unknown) {
    const edit = validateEdit(value)
    if (JSON.parse(this.store.snapshot().text).configurations?.length) throw new Error('Configurations exist. Base pose edits are blocked until overrides are resolved explicitly.')
    await this.engine.doctor()
    const task = await this.task(), records: CommandRecord[] = []
    await assertSafeTaskDirectory(task.resources, task.directory)
    const check = await this.taskCommand(task, ['project', 'check', task.input, '--pattern-dir', task.resources], task.resources)
    records.push(check); await this.record(task.directory, records)
    const hash = JSON.parse(check.stdout).project_hash
    if (!hash || check.exitCode !== 0) throw new Error(`Native check refused this project; editing is unavailable. ${check.stdout.slice(0, 2000)}`)
    const ops = join(task.directory, 'ops.json'), output = join(task.directory, 'updated.json')
    await this.taskWrite(ops, JSON.stringify([poseOperation(edit)]))
    await assertSafeTaskWrite(task.resources, output)
    const update = await this.taskCommand(task, ['project', 'update', task.input, '--ops', ops, '--expect-hash', hash, '--require-check', '--pattern-dir', task.resources, '-o', output], task.resources)
    records.push(update); await this.record(task.directory, records)
    if (update.exitCode !== 0) throw new Error(`Native update refused. ${update.stdout.slice(0, 2000)}`)
    const before = this.store.snapshot().text, after = preserveNativeOmissions(this.store.snapshot().text, await readFile(output, 'utf8'))
    assertOnlyPoseChanged(before, after, edit)
    // Verify the exact inverse too before enabling a reversible transaction.
    const old = JSON.parse(before).components.find((c: any) => c.instance_id === edit.instanceId).nominal_pose.position_mm
    const inverse = join(task.directory, 'inverse.json'), restored = join(task.directory, 'restored.json')
    const updatedHash = JSON.parse(update.stdout).project_hash
    if (!updatedHash) throw new Error('Native update did not return a project hash.')
    await this.taskWrite(inverse, JSON.stringify([poseOperation({ ...edit, position: old })]))
    await assertSafeTaskWrite(task.resources, restored)
    const reverse = await this.taskCommand(task, ['project', 'update', output, '--ops', inverse, '--expect-hash', updatedHash, '--require-check', '--pattern-dir', task.resources, '-o', restored], task.resources)
    records.push(reverse); await this.record(task.directory, records)
    if (reverse.exitCode !== 0) throw new Error('Native inverse validation failed; original retained.')
    assertEquivalent(before, preserveNativeOmissions(before, await readFile(restored, 'utf8')))
    return this.store.replaceFromEngine(after)
  }
  async editModel(value: unknown) {
    await this.engine.doctor()
    const before = this.store.snapshot().text, task = await this.task(), records: CommandRecord[] = []
    const command = async (args: string[]) => { const result = await this.taskCommand(task, args, task.resources); records.push(result); await this.record(task.directory, records); if (result.exitCode !== 0 || result.truncated) throw new Error(`Native model operation refused; original retained. ${result.stdout.slice(0, 1500)}`); return JSON.parse(result.stdout) }
    const checked = await command(['project','check',task.input,'--pattern-dir',task.resources])
    if (!checked.project_hash) throw new Error('Native check did not return a hash.')
    let catalog: any
    if ((value as any)?.kind === 'catalog') {
      // Validate intent before using its component identity in a CLI operation.
      const v = value as any
      if (Object.keys(v).sort().join() !== 'instanceId,kind' || typeof v.instanceId !== 'string') throw new Error('Invalid catalog intent.')
      const c = JSON.parse(before).components?.find((c:any)=>c.instance_id===v.instanceId)
      if (!c?.product?.optical_sku || c.optical_model_id) throw new Error('Select a catalog component.')
      catalog = await command(['project','model-from-catalog',c.product.optical_sku,'--model-id',`catalog-${randomUUID()}`])
      if (c.product.catalog_version && c.product.catalog_version !== catalog.catalog_version) throw new Error('Catalog release differs from component pin; conversion refused.')
    }
    const plan = planModelEdit(before,value,catalog)
    const output=join(task.directory,'updated.json'), ops=join(task.directory,'ops.json')
    await this.taskWrite(ops,JSON.stringify(plan.ops)); await assertSafeTaskWrite(task.resources,output)
    const result=await command(['project','update',task.input,'--ops',ops,'--expect-hash',checked.project_hash,'--require-check','--pattern-dir',task.resources,'-o',output])
    const after=preserveNativeOmissions(before,await readFile(output,'utf8')); assertPlannedResult(plan,after)
    if(!result.project_hash) throw new Error('Native update did not return a hash.')
    const inverse=join(task.directory,'inverse.json'), restored=join(task.directory,'restored.json')
    await this.taskWrite(inverse,JSON.stringify(plan.inverse)); await assertSafeTaskWrite(task.resources,restored)
    await command(['project','update',output,'--ops',inverse,'--expect-hash',result.project_hash,'--require-check','--pattern-dir',task.resources,'-o',restored])
    assertEquivalent(before,preserveNativeOmissions(before,await readFile(restored,'utf8')))
    return this.store.replaceFromEngine(after)
  }
  async run(progress?: (text: string) => void, signal?: AbortSignal) {
    await this.engine.doctor()
    const task = await this.task(), output = join(task.directory, 'run')
    await assertSafeTaskDirectory(task.resources, task.directory)
    await assertSafeTaskWrite(task.resources, output)
    const result = await this.taskCommand(task, runArgs(task.input, output, task.resources), task.resources, progress, signal)
    await this.record(task.directory, [result])
    let summary: unknown
    try { summary = JSON.parse(result.stdout) } catch { summary = { error: 'Engine did not return valid JSON. Inspect command logs.', stdout: result.stdout } }
    const artifacts: { path: string; sha256: string; bytes: number }[] = []
    let totalBytes = 0
    const walk = async (directory: string, relative = '', depth = 0) => {
      if (depth > 8 || artifacts.length >= 256) return
      await assertSafeTaskDirectory(task.resources, directory)
      for (const entry of (await readdir(directory, { withFileTypes: true })).slice(0,256)) {
        if (artifacts.length >= 256) break
        const path = join(directory, entry.name), name = relative ? `${relative}/${entry.name}` : entry.name
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) await walk(path, name, depth + 1)
        else if (entry.isFile()) { const stat = await lstat(path); if (stat.size > 32 * 1024 * 1024 || totalBytes + stat.size > 64 * 1024 * 1024) continue; totalBytes += stat.size; artifacts.push({ path: name, bytes: stat.size, sha256: createHash('sha256').update(await readFile(path)).digest('hex') }) }
      }
    }
    try { await walk(output) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    const science: Record<string, unknown> = {}, scienceErrors: string[] = []
    const configurationScience: Record<string, Record<string, unknown>> = {}
    const configurationDirectories: Record<string, string> = {}
    let runConfigurations: string[] = []
    let activeConfiguration: string | undefined
    try {
      const manifestFile = join(output, 'manifest.json')
      await assertSafeTaskWrite(task.resources, manifestFile)
      const manifestStat = await lstat(manifestFile)
      if (manifestStat.isFile() && !manifestStat.isSymbolicLink() && manifestStat.size <= 8 * 1024 * 1024) {
        const manifest = scientificJson(await readFile(manifestFile, 'utf8')) as any
        if (Array.isArray(manifest?.configurations) && manifest.configurations.length > 0) {
          for (const entry of manifest.configurations.slice(0, 64)) {
            const cfgId = entry?.configuration_id
            if (typeof cfgId !== 'string' || !cfgId.length || cfgId.length > 128 || cfgId === '.' || cfgId === '..' || /[\x00-\x1f/\\]/.test(cfgId)) continue
            const cfgDir = join(output, 'configurations', cfgId)
            try {
              await assertSafeTaskDirectory(task.resources, cfgDir)
              const cfgData: Record<string, unknown> = {}
              for (const name of ['optical_scene.json', 'simulation_result.json', 'ray_data.json'] as const) {
                try { cfgData[name] = await readScientific(task.resources, cfgDir, name) } catch (e) { scienceErrors.push(`${cfgId}/${e instanceof Error ? e.message : name}`) }
              }
              configurationDirectories[cfgId] = cfgDir
              configurationScience[cfgId] = cfgData
              runConfigurations.push(cfgId)
            } catch (e) { scienceErrors.push(`${cfgId}: ${e instanceof Error ? e.message : 'unavailable'}`) }
          }
        }
      }
    } catch { /* single-configuration or missing manifest falls back to root science files */ }
    if (runConfigurations.length > 0) {
      activeConfiguration = runConfigurations[0]
      Object.assign(science, configurationScience[activeConfiguration])
    } else {
      for (const name of ['optical_scene.json', 'simulation_result.json', 'ray_data.json'] as const) {
        try { science[name] = await readScientific(task.resources, output, name) } catch (e) { scienceErrors.push(e instanceof Error ? e.message : name) }
      }
    }
    const taskId = task.directory.split(/[\\/]/).pop()!
    const inputSha256 = createHash('sha256').update(await readFile(task.input)).digest('hex')
    const validRunExit = !result.cancelled && typeof result.exitCode === 'number' && [0, 1, 2, 3].includes(result.exitCode)
    if (validRunExit) {
      try {
        const pythonPath = join(task.environmentRoot, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
        if (existsSync(pythonPath)) {
          const targets = runConfigurations.length > 0
            ? runConfigurations.map(cfgId => [cfgId, configurationDirectories[cfgId]])
            : [['__root__', output]]
          const secCmd = await this.engine.inEnvironment(
            { envId: task.environmentId, root: task.environmentRoot },
            () => this.engine.pythonCommand(['-c', PROTOTYPE_SECTION_PYTHON, task.input, JSON.stringify(targets)], task.resources, undefined, signal),
          )
          if (!secCmd.cancelled && !secCmd.truncated && secCmd.exitCode === 0 && secCmd.stdout.trim()) {
            const parsedSec = scientificJson(secCmd.stdout) as Record<string, unknown>
            if (runConfigurations.length > 0) {
              for (const cfgId of runConfigurations) {
                if (parsedSec?.[cfgId]) {
                  configurationScience[cfgId]['prototype_section.json'] = parsedSec[cfgId]
                }
              }
              if (activeConfiguration && configurationScience[activeConfiguration]?.['prototype_section.json']) {
                science['prototype_section.json'] = configurationScience[activeConfiguration]['prototype_section.json']
              }
            } else if (parsedSec?.__root__) {
              science['prototype_section.json'] = parsedSec.__root__
            }
          }
        }
      } catch {
        // Optional section/solids enrichment never blocks primary simulation results
      }
      if (this.runs.size >= 32) this.runs.delete(this.runs.keys().next().value!)
      this.runs.set(taskId, { directory: output, resources: task.resources, inputSha256, envId: task.environmentId, root: task.environmentRoot, ...(runConfigurations.length ? { configurations: configurationDirectories } : {}) })
    }
    const report = { taskId, createdAt: new Date().toISOString(), environmentId: task.environmentId, environmentRoot: task.environmentRoot, science, scienceErrors, ...(runConfigurations.length ? { runConfigurations, activeConfiguration, configurationScience } : {}), taskDirectory: task.directory, inputSha256, artifactDisplayLimits: 'At most 256 files, depth 8, 32 MiB/file, 64 MiB total hashed; scientific JSON 8 MiB/file; omissions do not imply absent physics.', command: result, summary, artifacts }
    if (validRunExit) this.latestRunReport = report
    await assertSafeTaskWrite(task.resources, join(task.directory, 'report.json'))
    await atomicWrite(join(task.directory, 'report.json'), Buffer.from(JSON.stringify(report, null, 2)))
    return report
  }
  async history(pin?: unknown) {
    if (!this.store.path) return []
    const resources = dirname(this.store.path), directory = await createTaskDirectory(resources, 'history')
    const file = join(directory, 'pins.json')
    await assertSafeTaskWrite(resources, file)
    let refs: string[] = []
    try { const v = JSON.parse(await readFile(file,'utf8')); if(Array.isArray(v)) refs = v.filter(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)).slice(-2) } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') console.warn('Skipped unreadable persisted pins:', e) }
    if(pin!==undefined) {
      if(typeof pin!=='string'||!/^[a-f0-9-]{36}$/.test(pin)) throw new Error('Invalid analysis identity.')
      await this.analysisById(pin)
      refs = [...refs.filter(id=>id!==pin),pin].slice(-2)
      await atomicWrite(file,Buffer.from(JSON.stringify(refs)))
    }
    const answers = []
    for(const id of refs) { try { answers.push(await this.analysisById(id)) } catch(e) { console.warn(`Skipped invalid persisted analysis ${id}:`, e instanceof Error ? e.message : e) } }
    return answers
  }
  async analysisById(id: unknown) {
    if(!this.store.path||typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid analysis identity.')
    const resources=dirname(this.store.path), directory=join(resources,'.rimeoptics','tasks',id)
    await assertSafeTaskDirectory(resources,directory)
    const file=join(directory,'analysis.json'); await assertSafeTaskWrite(resources,file)
    const stat=await lstat(file); if(stat.size>8*1024*1024) throw new Error('Analysis exceeds export limit.')
    const data=scientificJson(await readFile(file,'utf8')) as any
    validateAnalysisReport(data,id)
    // Bind persisted analysis to the immutable run input, not merely its own claimed ID.
    const taskDirectory=join(resources,'.rimeoptics','tasks',data.taskId)
    await assertSafeTaskDirectory(resources,taskDirectory)
    const input=join(taskDirectory,'input.json'), metadata=join(taskDirectory,'metadata.json')
    await assertSafeTaskWrite(resources,input); await assertSafeTaskWrite(resources,metadata)
    const inputStat=await lstat(input), metaStat=await lstat(metadata)
    if(!inputStat.isFile()||inputStat.size>32*1024*1024||!metaStat.isFile()||metaStat.size>1024*1024) throw new Error('Invalid persisted task input.')
    const hash=createHash('sha256').update(await readFile(input)).digest('hex')
    const meta=scientificJson(await readFile(metadata,'utf8')) as any
    if(hash!==data.inputSha256||meta?.inputSha256!==hash) throw new Error('Analysis input identity mismatch.')
    return data
  }
  async analyze(value: unknown, progress?: (text: string) => void, signal?: AbortSignal) {
    const request = validateAnalysis(value), run = this.runs.get(request.taskId)
    if (!run) throw new Error('Unknown task identity. Run this project in this session first.')
    if (this.store.path) {
      const activeDir = resolve(dirname(this.store.path))
      const runDir = resolve(run.resources)
      const matchesDir = process.platform === 'win32' ? activeDir.toLowerCase() === runDir.toLowerCase() : activeDir === runDir
      if (!matchesDir) throw new Error('Task belongs to another project directory. Run the active project first.')
    }
    let targetDirectory = run.directory
    if (run.configurations) {
      const cfgKeys = Object.keys(run.configurations)
      const chosen = request.configuration ?? cfgKeys[0]
      if (!chosen || !Object.hasOwn(run.configurations, chosen)) throw new Error('Select a valid run configuration for analysis.')
      targetDirectory = run.configurations[chosen]
    } else if (request.configuration !== undefined) {
      throw new Error('This calculation has no named configurations.')
    }
    await assertSafeTaskDirectory(run.resources, targetDirectory)
    const directory = await createTaskDirectory(run.resources, randomUUID())
    let settings: unknown = request
    let command: CommandRecord
    if (request.kind === 'chromatic-aberration') {
      const file = join(directory, 'request.json')
      settings = chromaticSettings(request)
      await assertSafeTaskWrite(run.resources, file)
      await writeFile(file, JSON.stringify(settings))
      command = await this.engine.inEnvironment(
        { envId: run.envId, root: run.root },
        () => this.engine.pythonCommand(['-c', CHROMATIC_ANALYSIS_PYTHON, targetDirectory, file], run.resources, progress, signal),
      )
    } else if (request.kind === 'imaging') {
      command = await this.engine.inEnvironment(
        { envId: run.envId, root: run.root },
        () => this.engine.pythonCommand(['-X', 'utf8', '-c', DIFFRACTION_IMAGING_PYTHON, targetDirectory, request.monitor!], run.resources, progress, signal),
      )
    } else if (request.kind === 'ray-fans') {
      const outFile = join(directory, 'fans.json')
      await assertSafeTaskWrite(run.resources, outFile)
      const fanArgs = [
        '-X',
        'utf8',
        '-m',
        'os_optics_kit',
        'fans',
        targetDirectory,
        '--monitor',
        request.monitor!,
        ...(request.path ? ['--path', request.path] : []),
        '--out',
        outFile,
      ]
      command = await this.engine.inEnvironment(
        { envId: run.envId, root: run.root },
        () => this.engine.pythonCommand(fanArgs, run.resources, progress, signal),
      )
      if (!command.cancelled && !command.truncated && command.exitCode === 0 && existsSync(outFile)) {
        const stat = await lstat(outFile)
        if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 8 * 1024 * 1024) {
          command = { ...command, stdout: await readFile(outFile, 'utf8') }
        }
      }
    } else {
      const args = ['results', request.kind, targetDirectory]
      if (request.monitor && request.kind !== 'readings' && request.kind !== 'sensor-imaging') args.push('--monitor', request.monitor)
      if (request.path) args.push('--path', request.path)
      if (request.crossing !== undefined) args.push('--crossing-index', String(request.crossing))
      if (request.kind === 'rays') args.push('--limit', '2000')
      if (request.kind === 'sensor-imaging' || request.kind === 'readings') {
        const file = join(directory, 'request.json')
        settings = request.kind === 'readings' ? [{ reading_id: 'power', metric: 'power_W', observation_id: request.monitor }] : sensorSettings(request)
        await assertSafeTaskWrite(run.resources, file); await writeFile(file, JSON.stringify(settings))
        args.push(request.kind === 'readings' ? '--readings' : '--request', file)
      }
      command = await this.taskCommand({ environmentId: run.envId, environmentRoot: run.root }, args, run.resources, progress, signal)
    }
    await assertSafeTaskWrite(run.resources, join(directory, 'commands.json'))
    await atomicWrite(join(directory, 'commands.json'), Buffer.from(JSON.stringify([command], null, 2)))
    let data: unknown = null, error: string | null = null
    try {
      if (command.cancelled) throw new Error('Analysis was cancelled.')
      if (command.truncated) throw new Error('Analysis output exceeded display limit.')
      if (!command.stdout.trim()) {
        const stderrDiag = command.stderr.trim().slice(0, 2000)
        throw new Error(stderrDiag || `Analysis command failed (exit ${command.exitCode ?? 'null'}).`)
      }
      const parsed = scientificJson(command.stdout) as any
      if (command.exitCode !== 0 && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const upstreamErr = parsed.error
        if (parsed.ok === false || (upstreamErr && typeof upstreamErr === 'object') || typeof upstreamErr === 'string') {
          const code = typeof upstreamErr?.code === 'string' ? upstreamErr.code : `EXIT_${command.exitCode}`
          const msg = typeof upstreamErr?.message === 'string'
            ? upstreamErr.message
            : typeof upstreamErr === 'string'
              ? upstreamErr
              : (command.stderr.trim().slice(0, 1200) || 'Upstream analysis refused.')
          throw new Error(`Upstream analysis refused (${code}): ${msg}`)
        }
      }
      assertPlotShape(request.kind, parsed)
      data = parsed
    } catch (e) {
      data = null
      error = e instanceof Error ? e.message : 'Unreadable analysis.'
    }
    const environment = await readScientific(run.resources, targetDirectory, 'optical_scene.json').then(scene => (scene as any).engine_run ?? null).catch(() => null)
    const answer = { analysisId: directory.split(/[\\/]/).pop(), taskId: request.taskId, inputSha256: run.inputSha256, environment, environmentId: run.envId, environmentRoot: run.root, request, settings, command, data, error }
    await assertSafeTaskWrite(run.resources, join(directory, 'analysis.json'))
    await atomicWrite(join(directory, 'analysis.json'), Buffer.from(JSON.stringify(answer, null, 2)))
    return answer
  }
}
