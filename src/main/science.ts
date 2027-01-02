import { assertPlotShape, record } from '../shared/science-shapes'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assertSafeTaskDirectory } from './task-path'
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
// Reject rather than silently truncate a scientific document: truncation can change meaning.
export function scientificJson(text: string): Json {
  if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw new Error('Scientific document exceeds 8 MiB display limit.')
  let nodes = 0
  const visit = (v: unknown, depth: number): void => {
    if (++nodes > 180000 || depth > 48) throw new Error('Scientific document exceeds structural display limit.')
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('Non-finite scientific number.')
    if (v && typeof v === 'object') for (const x of Object.values(v)) visit(x, depth + 1)
  }
  const value = JSON.parse(text); visit(value, 0); return value
}
export async function readScientific(resources: string, directory: string, name: 'optical_scene.json' | 'simulation_result.json' | 'ray_data.json') {
  await assertSafeTaskDirectory(resources, directory)
  const path = join(directory, name), stat = await lstat(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) throw new Error(`${name}: unavailable or exceeds 8 MiB display limit.`)
  return scientificJson(await readFile(path, 'utf8'))
}

export type AnalysisKind =
  | 'describe'
  | 'power-budget'
  | 'targets'
  | 'rays'
  | 'wavefront'
  | 'readings'
  | 'sensor-imaging'
  | 'chromatic-aberration'
  | 'imaging'
  | 'ray-fans'
  | 'ghosts'
  | 'field-aberrations'
  | 'through-focus-imaging'
  | 'focal-field'
  | 'image-simulate'
  | 'handoff'
  | 'glb-scene'

export interface ThroughFocusRequest {
  focus_offsets_mm: number[]
  frequency_cyc_per_mm?: number
}

export interface FocalFieldRequest {
  mode: 'handoff' | 'uniform'
  wavelength_nm: number
  numerical_aperture: number
  focal_length_mm: number
  power_w?: number
  polarization?: 'UNPOLARIZED' | 'LINEAR_X' | 'CIRCULAR_RIGHT'
}

export interface ImageSimulateRequest {
  preset: 'siemens_star' | 'usaf_bars' | 'point_grid'
  field_width_deg: number
  field_height_deg: number
  resolution_px: number
  pixel_pitch_mm: number
  launch_grid: number
  exposure: number
}

export interface AnalysisRequest {
  taskId: string
  kind: AnalysisKind
  configuration?: string
  monitor?: string
  path?: string
  crossing?: number
  wavelength?: number
  angle?: number
  frequency?: number
  samples?: number
  stop?: string
  eflMm?: number
  element?: string
  sensor?: SensorRequest
  chromatic?: ChromaticRequest
  throughFocus?: ThroughFocusRequest
  focalField?: FocalFieldRequest
  imageSim?: ImageSimulateRequest
}

const ANALYSIS_KINDS: readonly AnalysisKind[] = [
  'describe',
  'power-budget',
  'targets',
  'rays',
  'wavefront',
  'readings',
  'sensor-imaging',
  'chromatic-aberration',
  'imaging',
  'ray-fans',
  'ghosts',
  'field-aberrations',
  'through-focus-imaging',
  'focal-field',
  'image-simulate',
  'handoff',
  'glb-scene',
]

const TOP_LEVEL_ANALYSIS_KEYS = [
  'taskId',
  'kind',
  'configuration',
  'monitor',
  'path',
  'crossing',
  'wavelength',
  'angle',
  'frequency',
  'samples',
  'stop',
  'eflMm',
  'element',
  'sensor',
  'chromatic',
  'throughFocus',
  'focalField',
  'imageSim',
] as const

export function validateAnalysis(value: unknown): AnalysisRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid analysis request.')
  const r = value as Record<string, unknown>
  const unknownTop = Object.keys(r).filter(k => !(TOP_LEVEL_ANALYSIS_KEYS as readonly string[]).includes(k))
  if (unknownTop.length > 0) {
    throw new Error(`Unknown analysis option(s): [${unknownTop.join(', ')}]. Allowed top-level options: [${TOP_LEVEL_ANALYSIS_KEYS.join(', ')}].`)
  }
  if (typeof r.taskId !== 'string' || !/^[a-f0-9-]{36}$/.test(r.taskId) || !ANALYSIS_KINDS.includes(String(r.kind) as AnalysisKind)) throw new Error('Invalid task or analysis kind.')
  for (const k of ['configuration', 'monitor', 'path', 'stop', 'element']) if (r[k] !== undefined && (typeof r[k] !== 'string' || !(r[k] as string).length || (r[k] as string).length > 128 || /[\x00-\x1f/\\]/.test(k === 'configuration' ? (r[k] as string) : '') || /[\x00-\x1f]/.test(r[k] as string))) throw new Error(`Invalid ${k}.`)
  if (r.configuration === '.' || r.configuration === '..') throw new Error('Invalid configuration.')
  for (const [k, min, max] of [['crossing', 0, 100], ['wavelength', 100, 20000], ['angle', 0, 89.99], ['frequency', 0.01, 1000], ['samples', 16, 65], ['eflMm', 0.01, 1e6]] as const) {
    if (r[k] !== undefined && (typeof r[k] !== 'number' || !Number.isFinite(r[k]) || (r[k] as number) < min || (r[k] as number) > max)) {
      const extraHint = k === 'angle' ? ' (upstream sensor-imaging requires half-field angle < 90 deg)' : ''
      throw new Error(`Invalid ${k}=${String(r[k])}: expected finite number in [${min}, ${max}]${extraHint}.`)
    }
  }
  if (r.crossing !== undefined && !Number.isInteger(r.crossing) || r.samples !== undefined && !Number.isInteger(r.samples)) throw new Error('Sampling and crossing must be integers.')
  const allowed = [
    'taskId',
    'kind',
    'configuration',
    ...(['rays', 'wavefront', 'readings', 'sensor-imaging', 'chromatic-aberration', 'imaging', 'ray-fans', 'ghosts', 'field-aberrations', 'through-focus-imaging', 'focal-field', 'image-simulate', 'handoff'].includes(String(r.kind)) ? ['monitor'] : []),
    ...(['rays', 'wavefront', 'handoff'].includes(String(r.kind)) ? ['path', 'crossing'] : []),
    ...(r.kind === 'handoff' ? ['element'] : []),
    ...(r.kind === 'ray-fans' ? ['path'] : []),
    ...(r.kind === 'field-aberrations' ? ['eflMm'] : []),
    ...(r.kind === 'through-focus-imaging' ? ['throughFocus'] : []),
    ...(r.kind === 'focal-field' ? ['focalField'] : []),
    ...(r.kind === 'image-simulate' ? ['imageSim'] : []),
    ...(r.kind === 'sensor-imaging' ? ['wavelength', 'angle', 'frequency', 'samples', 'stop', 'sensor'] : []),
    ...(r.kind === 'chromatic-aberration' ? ['wavelength', 'stop', 'chromatic'] : []),
  ]
  const disallowed = Object.keys(r).filter(k => !allowed.includes(k))
  if (disallowed.length > 0) {
    throw new Error(`Option(s) [${disallowed.join(', ')}] not supported for analysis kind '${String(r.kind)}'; allowed: [${allowed.join(', ')}].`)
  }
  if (['wavefront', 'readings', 'sensor-imaging', 'chromatic-aberration', 'imaging', 'ray-fans', 'ghosts', 'field-aberrations', 'through-focus-imaging', 'image-simulate', 'handoff'].includes(String(r.kind)) && !r.monitor || r.kind === 'wavefront' && !r.path) throw new Error('Select a monitor and, for wavefront, a path.')
  if (r.sensor !== undefined) validateSensor(r.sensor)
  if (r.chromatic !== undefined) validateChromatic(r.chromatic)
  if (r.throughFocus !== undefined) validateThroughFocus(r.throughFocus)
  if (r.focalField !== undefined) validateFocalField(r.focalField, Boolean(r.monitor))
  if (r.imageSim !== undefined) validateImageSim(r.imageSim)
  return r as unknown as AnalysisRequest
}

export interface SensorRequest {
  spectrum: { wavelength_nm: number; weight: number }[]
  reference_wavelength_nm: number
  fields: { field_id: string; angle_deg: number; azimuth_deg: number }[]
  frequencies_cyc_per_mm: number[]
  pupil_samples: number[]
  convergence?: { mtf_absolute: number; relative_illumination_absolute: number }
  bulk_loss?: boolean
  interface_loss?: boolean
  mtf?: boolean
  relative_illumination?: boolean
  sensor_shifts_mm?: number[]
  prescribed_focal_length_mm?: number
}

export interface ChromaticCoaxialTolerance {
  lateral_mm: number
  tilt_rad: number
}

export interface ChromaticRequest {
  wavelengths_nm: number[]
  reference_wavelength_nm: number
  fields: { field_id: string; angle_deg: number; azimuth_deg: number }[]
  coaxial_tolerance?: ChromaticCoaxialTolerance
}

export function validateSensor(value: unknown): asserts value is SensorRequest {
  const object = (v: any, keys: string[], label = 'sensor') => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`Invalid sensor settings. Expected object for ${label}.`)
    const extra = Object.keys(v).filter(k => !keys.includes(k))
    if (extra.length > 0) throw new Error(`Invalid sensor settings. Unexpected key(s) in ${label}: [${extra.join(', ')}]; allowed: [${keys.join(', ')}].`)
    return v
  }
  const n = (v: any, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
  const list = (v: any, max: number) => { if (!Array.isArray(v) || !v.length || v.length > max) throw new Error('Invalid sensor list length.'); return v }
  const s = object(
    value,
    [
      'spectrum',
      'reference_wavelength_nm',
      'fields',
      'frequencies_cyc_per_mm',
      'pupil_samples',
      'convergence',
      'bulk_loss',
      'interface_loss',
      'mtf',
      'relative_illumination',
      'sensor_shifts_mm',
      'prescribed_focal_length_mm',
    ],
    'sensor',
  )
  for (const flagKey of ['bulk_loss', 'interface_loss', 'mtf', 'relative_illumination'] as const) {
    if (s[flagKey] !== undefined && typeof s[flagKey] !== 'boolean') throw new Error(`Invalid ${flagKey} flag (expected boolean).`)
  }
  if (s.prescribed_focal_length_mm !== undefined && !n(s.prescribed_focal_length_mm, 1e-6, 1e6)) {
    throw new Error('Invalid prescribed_focal_length_mm (expected positive finite number <= 1e6).')
  }
  if (s.sensor_shifts_mm !== undefined) {
    const shifts = list(s.sensor_shifts_mm, 101)
    if (shifts.some(v => !n(v, -100, 100)) || new Set(shifts).size !== shifts.length) {
      throw new Error('Invalid sensor_shifts_mm (expected 1..101 unique finite numbers in [-100, 100] mm).')
    }
  }
  const lines = list(s.spectrum, 8), fields = list(s.fields, 16)
  for (const l of lines) { object(l, ['wavelength_nm', 'weight'], 'sensor.spectrum[]'); if (!n(l.wavelength_nm, 100, 20000) || !n(l.weight, 1e-9, 1e6)) throw new Error('Invalid spectral line.') }
  if (!n(s.reference_wavelength_nm, 100, 20000)) throw new Error('Invalid reference wavelength.')
  for (const f of fields) {
    object(f, ['field_id', 'angle_deg', 'azimuth_deg'], 'sensor.fields[]')
    if (typeof f.field_id !== 'string' || !f.field_id.length || f.field_id.length > 128 || /[\x00-\x1f]/.test(f.field_id)) {
      throw new Error(`Invalid field: field_id '${String(f.field_id)}' must be a non-empty string (<= 128 chars).`)
    }
    if (!n(f.angle_deg, 0, 89.99)) {
      throw new Error(`Invalid field '${f.field_id}': angle_deg=${String(f.angle_deg)} must be in [0, 90) deg (upstream os-optics sensor-imaging requires half-field angle < 90 deg; evaluate up to 89.5 deg or use imaging/ray-fans with tilted sources for >90 deg fisheye angles).`)
    }
    if (!n(f.azimuth_deg, -360, 360)) {
      throw new Error(`Invalid field '${f.field_id}': azimuth_deg=${String(f.azimuth_deg)} must be in [-360, 360] deg.`)
    }
  }
  if (new Set(lines.map(l => l.wavelength_nm)).size !== lines.length || new Set(fields.map(f => f.field_id)).size !== fields.length) throw new Error('Duplicate wavelength or field identity.')
  const needFreq = s.mtf !== false
  if (needFreq) {
    const freqs = list(s.frequencies_cyc_per_mm, 32)
    if (freqs.some((v, i) => !n(v, 0.001, 10000) || (i > 0 && v <= freqs[i - 1]))) {
      throw new Error('Frequency grid and pupil densities must strictly increase within supported workbench limits.')
    }
  } else if (s.frequencies_cyc_per_mm !== undefined) {
    if (!Array.isArray(s.frequencies_cyc_per_mm) || s.frequencies_cyc_per_mm.length > 32) {
      throw new Error('Invalid sensor list length.')
    }
    if (s.frequencies_cyc_per_mm.some((v: unknown, i: number) => !n(v, 0.001, 10000) || (i > 0 && (v as number) <= s.frequencies_cyc_per_mm[i - 1]))) {
      throw new Error('Frequency grid and pupil densities must strictly increase within supported workbench limits.')
    }
  }
  const pupils = list(s.pupil_samples, 4)
  if (pupils.some((v, i) => !n(v, 16, 257) || !Number.isInteger(v) || (i > 0 && v <= pupils[i - 1]))) {
    throw new Error('Frequency grid and pupil densities must strictly increase within supported workbench limits.')
  }
  if (s.convergence !== undefined) { object(s.convergence, ['mtf_absolute', 'relative_illumination_absolute'], 'sensor.convergence'); if (!n(s.convergence.mtf_absolute, 0.000001, 0.99) || !n(s.convergence.relative_illumination_absolute, 0.000001, 0.99) || s.pupil_samples.length < 2) throw new Error('Convergence requires two densities and positive tolerances below one.') }
}

export function validateChromatic(value: unknown): asserts value is ChromaticRequest {
  const object = (v: any, keys: string[], label = 'chromatic') => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`Invalid chromatic settings. Expected object for ${label}.`)
    const extra = Object.keys(v).filter(k => !keys.includes(k))
    if (extra.length > 0) throw new Error(`Invalid chromatic settings. Unexpected key(s) in ${label}: [${extra.join(', ')}]; allowed: [${keys.join(', ')}].`)
    return v
  }
  const n = (v: any, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
  const list = (v: any, min: number, max: number) => { if (!Array.isArray(v) || v.length < min || v.length > max) throw new Error('Invalid chromatic list length.'); return v }
  const c = object(value, ['wavelengths_nm', 'reference_wavelength_nm', 'fields', 'coaxial_tolerance'], 'chromatic')
  const wavelengths = list(c.wavelengths_nm, 2, 8)
  if (wavelengths.some((w, i) => !n(w, 100, 20000) || (i > 0 && w <= wavelengths[i - 1]))) {
    throw new Error('Chromatic wavelengths must strictly increase within 100..20000 nm.')
  }
  if (!n(c.reference_wavelength_nm, 100, 20000)) throw new Error('Invalid reference wavelength.')
  if (c.coaxial_tolerance !== undefined) {
    object(c.coaxial_tolerance, ['lateral_mm', 'tilt_rad'], 'chromatic.coaxial_tolerance')
    if (!n(c.coaxial_tolerance.lateral_mm, 1e-6, 10) || !n(c.coaxial_tolerance.tilt_rad, 1e-6, 0.2)) {
      throw new Error('Invalid coaxial tolerance bounds.')
    }
  }
  const fields = list(c.fields, 1, 16)
  for (const f of fields) {
    object(f, ['field_id', 'angle_deg', 'azimuth_deg'], 'chromatic.fields[]')
    if (typeof f.field_id !== 'string' || !f.field_id.length || f.field_id.length > 128 || /[\x00-\x1f]/.test(f.field_id)) {
      throw new Error(`Invalid field: field_id '${String(f.field_id)}' must be a non-empty string (<= 128 chars).`)
    }
    if (!n(f.angle_deg, 0, 89.99)) {
      throw new Error(`Invalid field '${f.field_id}': angle_deg=${String(f.angle_deg)} must be in [0, 90) deg (upstream os-optics chromatic-aberration requires half-field angle < 90 deg).`)
    }
    if (!n(f.azimuth_deg, -360, 360)) {
      throw new Error(`Invalid field '${f.field_id}': azimuth_deg=${String(f.azimuth_deg)} must be in [-360, 360] deg.`)
    }
  }
  if (new Set(fields.map(f => f.field_id)).size !== fields.length) throw new Error('Duplicate field identity.')
}

export function validateThroughFocus(value: unknown): asserts value is ThroughFocusRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid through-focus settings.')
  const v = value as Record<string, unknown>
  if (Object.keys(v).some(k => k !== 'focus_offsets_mm' && k !== 'frequency_cyc_per_mm')) throw new Error('Unknown through-focus option.')
  if (!Array.isArray(v.focus_offsets_mm) || v.focus_offsets_mm.length < 2 || v.focus_offsets_mm.length > 15) {
    throw new Error('Through-focus requires 2..15 focus_offsets_mm values.')
  }
  for (let i = 0; i < v.focus_offsets_mm.length; i++) {
    const z = v.focus_offsets_mm[i]
    if (typeof z !== 'number' || !Number.isFinite(z) || Math.abs(z) > 50 || (i > 0 && z <= (v.focus_offsets_mm[i - 1] as number))) {
      throw new Error('Through-focus offsets must strictly increase within -50..50 mm.')
    }
  }
  if (v.frequency_cyc_per_mm !== undefined && (typeof v.frequency_cyc_per_mm !== 'number' || !Number.isFinite(v.frequency_cyc_per_mm) || v.frequency_cyc_per_mm <= 0 || v.frequency_cyc_per_mm > 1000)) {
    throw new Error('Invalid through-focus frequency.')
  }
}

export function validateFocalField(value: unknown, hasMonitor: boolean): asserts value is FocalFieldRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid focal-field settings.')
  const v = value as Record<string, unknown>
  const allowed = ['mode', 'wavelength_nm', 'numerical_aperture', 'focal_length_mm', 'power_w', 'polarization']
  if (Object.keys(v).some(k => !allowed.includes(k))) throw new Error('Unknown focal-field option.')
  if (v.mode !== 'handoff' && v.mode !== 'uniform') throw new Error('Invalid focal-field illumination mode.')
  if (v.mode === 'handoff' && !hasMonitor) throw new Error('Handoff focal-field requires a monitor.')
  if (typeof v.wavelength_nm !== 'number' || !Number.isFinite(v.wavelength_nm) || v.wavelength_nm < 100 || v.wavelength_nm > 20000) throw new Error('Invalid focal-field wavelength_nm.')
  if (typeof v.numerical_aperture !== 'number' || !Number.isFinite(v.numerical_aperture) || v.numerical_aperture <= 0.01 || v.numerical_aperture >= 0.995) throw new Error('Focal-field numerical_aperture must be within (0.01, 0.995).')
  if (typeof v.focal_length_mm !== 'number' || !Number.isFinite(v.focal_length_mm) || v.focal_length_mm <= 0.05 || v.focal_length_mm > 10000) throw new Error('Invalid focal-field focal_length_mm.')
  if (v.power_w !== undefined && (typeof v.power_w !== 'number' || !Number.isFinite(v.power_w) || v.power_w <= 0 || v.power_w > 1e6)) throw new Error('Invalid focal-field power_w.')
  if (v.polarization !== undefined && !['UNPOLARIZED', 'LINEAR_X', 'CIRCULAR_RIGHT'].includes(String(v.polarization))) throw new Error('Invalid focal-field polarization.')
}

export function validateImageSim(value: unknown): asserts value is ImageSimulateRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid image simulation settings.')
  const v = value as Record<string, unknown>
  const allowed = ['preset', 'field_width_deg', 'field_height_deg', 'resolution_px', 'pixel_pitch_mm', 'launch_grid', 'exposure']
  if (Object.keys(v).some(k => !allowed.includes(k))) throw new Error('Unknown image simulation option.')
  if (!['siemens_star', 'usaf_bars', 'point_grid'].includes(String(v.preset))) throw new Error('Invalid image simulation preset.')
  if (typeof v.field_width_deg !== 'number' || !Number.isFinite(v.field_width_deg) || v.field_width_deg <= 0.05 || v.field_width_deg > 160) throw new Error('Invalid field_width_deg.')
  if (typeof v.field_height_deg !== 'number' || !Number.isFinite(v.field_height_deg) || v.field_height_deg <= 0.05 || v.field_height_deg > 160) throw new Error('Invalid field_height_deg.')
  if (typeof v.resolution_px !== 'number' || !Number.isInteger(v.resolution_px) || v.resolution_px < 32 || v.resolution_px > 192) throw new Error('Image simulation resolution_px must be 32..192.')
  if (typeof v.pixel_pitch_mm !== 'number' || !Number.isFinite(v.pixel_pitch_mm) || v.pixel_pitch_mm <= 0.0005 || v.pixel_pitch_mm > 5) throw new Error('Invalid pixel_pitch_mm.')
  if (typeof v.launch_grid !== 'number' || !Number.isInteger(v.launch_grid) || v.launch_grid < 8 || v.launch_grid > 128) throw new Error('Image simulation launch_grid must be 8..128.')
  if (typeof v.exposure !== 'number' || !Number.isFinite(v.exposure) || v.exposure <= 0.05 || v.exposure > 20) throw new Error('Invalid exposure.')
}

export function sensorSettings(r: AnalysisRequest) {
  return {
    schema_version: '1.0',
    observation_id: r.monitor,
    ...(r.sensor ?? {
      spectrum: [{ wavelength_nm: r.wavelength ?? 550, weight: 1 }],
      reference_wavelength_nm: r.wavelength ?? 550,
      fields: [{ field_id: 'selected', angle_deg: r.angle ?? 0, azimuth_deg: 0 }],
      pupil_samples: [r.samples ?? 17],
      frequencies_cyc_per_mm: [r.frequency ?? 20],
    }),
    ...(r.stop ? { stop_surface_id: r.stop } : {}),
  }
}

export function chromaticSettings(r: AnalysisRequest) {
  const base: ChromaticRequest = r.chromatic ?? {
    wavelengths_nm: [486.13, 532, 587.56, 656.27],
    reference_wavelength_nm: r.wavelength ?? 587.56,
    fields: [
      { field_id: 'axis', angle_deg: 0, azimuth_deg: 0 },
      { field_id: 'f2.5', angle_deg: 2.5, azimuth_deg: 0 },
      { field_id: 'f5', angle_deg: 5, azimuth_deg: 0 },
      { field_id: 'f10', angle_deg: 10, azimuth_deg: 0 },
    ],
  }
  return {
    schema_version: '1.0',
    observation_id: r.monitor,
    ...base,
    ...(r.stop ? { stop_surface_id: r.stop } : {}),
  }
}

export function validateAnalysisReport(v: any, id: string) {
  const uuid = (s: any) => typeof s === 'string' && /^[a-f0-9-]{36}$/.test(s)
  if (!record(v) || v.analysisId !== id || !uuid(v.analysisId) || !uuid(v.taskId) || !/^[a-f0-9]{64}$/.test(v.inputSha256)) throw new Error('Invalid analysis identity envelope.')
  const request = validateAnalysis(v.request)
  if (request.taskId !== v.taskId) throw new Error('Analysis task identity mismatch.')
  const c = v.command
  if (!record(c) || typeof c.executable !== 'string' || !c.executable || typeof c.cwd !== 'string' || !c.cwd || !Array.isArray(c.args) || !c.args.every((a: any) => typeof a === 'string') ||
    !(c.exitCode === null || Number.isInteger(c.exitCode)) || typeof c.stdout !== 'string' || typeof c.stderr !== 'string' || typeof c.truncated !== 'boolean') throw new Error('Invalid analysis CommandRecord.')
  if (!Object.hasOwn(v, 'data') || !(v.error === null || typeof v.error === 'string') || !Object.hasOwn(v, 'environment') || !(v.environment === null || record(v.environment))) throw new Error('Invalid analysis result envelope.')
  const settings = request.kind === 'sensor-imaging'
    ? sensorSettings(request)
    : request.kind === 'chromatic-aberration'
      ? chromaticSettings(request)
      : request.kind === 'readings'
        ? [{ reading_id: 'power', metric: 'power_W', observation_id: request.monitor }]
        : request
  if (JSON.stringify(v.settings) !== JSON.stringify(settings)) throw new Error('Analysis settings identity mismatch.')
  assertPlotShape(request.kind, v.data)
  return v
}
