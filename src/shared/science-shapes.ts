import {
  validDiffractionImagingResult,
  validGhostPathsResult,
  validRayFansResult,
} from './wave-aberration'
import {
  validFieldAberrationsResult,
  validFocalFieldResult,
  validGlbSceneResult,
  validHandoffResult,
  validImageSimulateResult,
  validThroughFocusResult,
} from './p2-wave-field'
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
  if (!record(v) || v.ok === false || v.error !== undefined && v.error !== null) return false
  const vec2OrNull = (p: any) => p === null || vector(p, 2)
  const distQuantity = (q: any) => quantity(q) && (q === undefined || q === null || (
    optional(q.ideal_mm, vec2OrNull) &&
    optional(q.displacement_mm, vec2OrNull) &&
    optional(q.across, (n: any) => n === null || Number.isFinite(n)) &&
    optional(q.magnitude, (n: any) => n === null || Number.isFinite(n))
  ))
  return record(v) && optional(v.model, x => record(x) && optional(x.description, text)) &&
    quantity(v.focal_length) && quantity(v.f_number) &&
    optional(v.fields, x => list(x, f => record(f) && text(f.field_id) && optional(f.angle_deg, Number.isFinite) && optional(f.azimuth_deg, Number.isFinite))) &&
    optional(v.positions, x => list(x, p => record(p) &&
      Number.isFinite(p.sensor_shift_mm) && optional(p.fields, x => list(x, f => record(f) && text(f.field_id) &&
        optional(f.chief_ray, c => c === null || (record(c) && optional(c.status, text) && optional(c.value, vec2OrNull))) &&
        quantity(f.relative_illumination) && optional(f.distortion, d => record(d) && distQuantity(d.measured_focal_length)) &&
        optional(f.mtf, x => list(x, m => record(m) && Number.isFinite(m.frequency_cyc_per_mm) &&
          m.frequency_cyc_per_mm >= 0 && quantity(m.meridional) && quantity(m.sagittal)))))))
}
export function validChromaticResult(v: any): boolean {
  const numOrNull = (x: any) => x === null || Number.isFinite(x)
  const textOrNull = (x: any) => x === null || typeof x === 'string'
  const vec2OrNull = (x: any) => x === null || vector(x, 2)
  const longSample = (s: any) => record(s) && Number.isFinite(s.wavelength_nm) && text(s.status) &&
    ['efl_mm', 'sensor_efl_mm', 'bfl_mm', 'focus_shift_mm', 'sensor_defocus_mm'].every(k => optional(s[k], numOrNull)) &&
    optional(s.reason, textOrNull)
  const latSample = (s: any) => record(s) && Number.isFinite(s.wavelength_nm) && text(s.status) &&
    optional(s.hit_mm, vec2OrNull) && optional(s.delta_uv_mm, vec2OrNull) &&
    ['radial_shift_mm', 'lateral_magnitude_mm'].every(k => optional(s[k], numOrNull)) &&
    optional(s.inside_sensor, b => b === null || typeof b === 'boolean') && optional(s.reason, textOrNull)
  const latField = (f: any) => record(f) && text(f.field_id) && Number.isFinite(f.angle_deg) && Number.isFinite(f.azimuth_deg) &&
    optional(f.reference_hit_mm, vec2OrNull) && optional(f.reference_height_mm, numOrNull) &&
    list(f.samples, latSample)
  return record(v) && v.schema === 'rimeoptics.chromatic_aberration' && v.schema_version === '1.0' &&
    text(v.observation_id) && Number.isFinite(v.reference_wavelength_nm) &&
    list(v.wavelengths_nm, Number.isFinite) && v.wavelengths_nm.length >= 1 &&
    optional(v.train_components, x => list(x, text)) &&
    record(v.longitudinal) && text(v.longitudinal.status) && optional(v.longitudinal.basis, text) && optional(v.longitudinal.unit, text) &&
    optional(v.longitudinal.reason, textOrNull) && optional(v.longitudinal.afocal, b => typeof b === 'boolean') &&
    optional(v.longitudinal.coaxial_tolerance, ct => ct === null || (record(ct) && Number.isFinite(ct.lateral_mm) && ct.lateral_mm > 0 && Number.isFinite(ct.tilt_rad) && ct.tilt_rad > 0)) &&
    ['reference_bfl_mm', 'reference_efl_mm', 'axial_span_mm'].every(k => optional(v.longitudinal[k], numOrNull)) &&
    list(v.longitudinal.samples, longSample) &&
    record(v.lateral) && text(v.lateral.status) && optional(v.lateral.basis, text) && optional(v.lateral.unit, text) &&
    optional(v.lateral.reason, textOrNull) && optional(v.lateral.max_displacement_mm, numOrNull) &&
    list(v.lateral.fields, latField)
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
  const bad = kind === 'sensor-imaging'
    ? !validSensorResult(data)
    : kind === 'chromatic-aberration'
      ? !validChromaticResult(data)
      : kind === 'imaging'
        ? !validDiffractionImagingResult(data)
        : kind === 'ray-fans'
          ? !validRayFansResult(data)
          : kind === 'ghosts'
            ? !validGhostPathsResult(data)
            : kind === 'field-aberrations'
              ? !validFieldAberrationsResult(data)
              : kind === 'through-focus-imaging'
                ? !validThroughFocusResult(data)
                : kind === 'focal-field'
                  ? !validFocalFieldResult(data)
                  : kind === 'image-simulate'
                    ? !validImageSimulateResult(data)
                    : kind === 'handoff'
                      ? !validHandoffResult(data)
                      : kind === 'glb-scene'
                        ? !validGlbSceneResult(data)
                        : ['rays', 'wavefront'].includes(kind)
                          ? !validRayResult(data, kind === 'wavefront')
                          : false
  if (bad) throw new Error(`Malformed ${kind} scientific fields; plot unavailable.`)
}
