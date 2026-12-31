// Validate fields consumed by scientific plots; bounded JSON alone is not a schema.
export const record = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
export const vector = (v: any, n: number) => Array.isArray(v) && v.length === n && v.every(Number.isFinite)
const optional = (v: any, test: (v: any) => boolean) => v === undefined || test(v)
const list = (v: any, test: (v: any) => boolean) => Array.isArray(v) && v.every(test)
const text = (v: any) => typeof v === 'string'
const quantity = (v: any): boolean => v === undefined || v === null || record(v) &&
  optional(v.value, x => x === null || Number.isFinite(x)) &&
  ['status','unit','cause','reason'].every(k => optional(v[k], text)) &&
  optional(v.numerical, x => record(x) && optional(x.converged, y => y === null || typeof y === 'boolean'))
export function validSensorResult(v: any): boolean {
  return record(v) && optional(v.model, x => record(x) && optional(x.description, text)) &&
    quantity(v.focal_length) && quantity(v.f_number) && optional(v.positions, x => list(x, p => record(p) &&
      Number.isFinite(p.sensor_shift_mm) && optional(p.fields, x => list(x, f => record(f) && text(f.field_id) &&
        quantity(f.relative_illumination) && optional(f.distortion, d => record(d) && quantity(d.measured_focal_length)) &&
        optional(f.mtf, x => list(x, m => record(m) && Number.isFinite(m.frequency_cyc_per_mm) &&
          m.frequency_cyc_per_mm >= 0 && quantity(m.meridional) && quantity(m.sagittal)))))))
}
export function validRayResult(v: any, wave = false): boolean {
  return record(v) && optional(v[wave ? 'rays' : 'rows'], x => list(x, r => record(r) &&
    [wave ? 'pupil_x' : 'u_mm', wave ? 'pupil_y' : 'v_mm', ...(wave ? ['opd_waves'] : [])].every(k => optional(r[k], n => n === null || Number.isFinite(n))))) &&
    ['reason','status'].every(k => optional(v[k], text)) && ['total','ray_count','rms_waves','pv_waves'].every(k => optional(v[k], n => n === null || Number.isFinite(n)))
}
export function validScene(v: any): boolean {
  const pose = (p: any) => record(p) && vector(p.position_mm, 3) && vector(p.quaternion_wxyz, 4)
  const ray = (r: any) => r === null || record(r) && optional(r.points_mm, x => list(x, p => vector(p, 3)))
  const member = (m: any) => record(m) && pose(m.pose) && record(m.body) && ['member_id','label','optical_model_id'].every(k => optional(m[k], text))
  const element = (e: any) => record(e) && pose(e.pose) && optional(e.geometry, g => record(g) && optional(g.basis, text) && optional(g.members, x => list(x, member))) && optional(e.aperture, record) &&
    ['element_id','observation_id','label'].every(k => optional(e[k], text))
  return record(v) && optional(v.elements, x => list(x, element)) && optional(v.observation_planes, x => list(x, e => element(e) && text(e.observation_id))) &&
    optional(v.beam_paths, x => list(x, p => record(p) && text(p.path_id) && optional(p.chief_ray, ray) && optional(p.pupil_rays, x => list(x, ray))))
}
export function assertPlotShape(kind: string, data: any) {
  if (data === null) return
  if (kind === 'sensor-imaging' ? !validSensorResult(data) : ['rays','wavefront'].includes(kind) ? !validRayResult(data, kind === 'wavefront') : false)
    throw new Error(`Malformed ${kind} scientific fields; plot unavailable.`)
}
