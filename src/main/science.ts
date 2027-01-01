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

export type AnalysisKind = 'describe' | 'power-budget' | 'targets' | 'rays' | 'wavefront' | 'readings' | 'sensor-imaging' | 'chromatic-aberration' | 'imaging' | 'ray-fans' | 'ghosts'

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
  sensor?: SensorRequest
  chromatic?: ChromaticRequest
}

const ANALYSIS_KINDS: readonly AnalysisKind[] = ['describe', 'power-budget', 'targets', 'rays', 'wavefront', 'readings', 'sensor-imaging', 'chromatic-aberration', 'imaging', 'ray-fans', 'ghosts']

export function validateAnalysis(value: unknown): AnalysisRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid analysis request.')
  const r = value as Record<string, unknown>
  if (Object.keys(r).some(k => !['taskId', 'kind', 'configuration', 'monitor', 'path', 'crossing', 'wavelength', 'angle', 'frequency', 'samples', 'stop', 'sensor', 'chromatic'].includes(k))) throw new Error('Unknown analysis option.')
  if (typeof r.taskId !== 'string' || !/^[a-f0-9-]{36}$/.test(r.taskId) || !ANALYSIS_KINDS.includes(String(r.kind) as AnalysisKind)) throw new Error('Invalid task or analysis kind.')
  for (const k of ['configuration', 'monitor', 'path', 'stop']) if (r[k] !== undefined && (typeof r[k] !== 'string' || !(r[k] as string).length || (r[k] as string).length > 128 || /[\x00-\x1f/\\]/.test(k === 'configuration' ? (r[k] as string) : '') || /[\x00-\x1f]/.test(r[k] as string))) throw new Error(`Invalid ${k}.`)
  if (r.configuration === '.' || r.configuration === '..') throw new Error('Invalid configuration.')
  for (const [k, min, max] of [['crossing', 0, 100], ['wavelength', 100, 20000], ['angle', 0, 30], ['frequency', 0.01, 1000], ['samples', 16, 65]] as const) if (r[k] !== undefined && (typeof r[k] !== 'number' || !Number.isFinite(r[k]) || (r[k] as number) < min || (r[k] as number) > max)) throw new Error(`Invalid ${k}.`)
  if (r.crossing !== undefined && !Number.isInteger(r.crossing) || r.samples !== undefined && !Number.isInteger(r.samples)) throw new Error('Sampling and crossing must be integers.')
  const allowed = [
    'taskId',
    'kind',
    'configuration',
    ...(['rays', 'wavefront', 'readings', 'sensor-imaging', 'chromatic-aberration', 'imaging', 'ray-fans', 'ghosts'].includes(String(r.kind)) ? ['monitor'] : []),
    ...(['rays', 'wavefront'].includes(String(r.kind)) ? ['path', 'crossing'] : []),
    ...(r.kind === 'ray-fans' ? ['path'] : []),
    ...(r.kind === 'sensor-imaging' ? ['wavelength', 'angle', 'frequency', 'samples', 'stop', 'sensor'] : []),
    ...(r.kind === 'chromatic-aberration' ? ['wavelength', 'stop', 'chromatic'] : []),
  ]
  if (Object.keys(r).some(k => !allowed.includes(k))) throw new Error('Option not supported for this analysis.')
  if (['wavefront', 'readings', 'sensor-imaging', 'chromatic-aberration', 'imaging', 'ray-fans', 'ghosts'].includes(String(r.kind)) && !r.monitor || r.kind === 'wavefront' && !r.path) throw new Error('Select a monitor and, for wavefront, a path.')
  if (r.sensor !== undefined) validateSensor(r.sensor)
  if (r.chromatic !== undefined) validateChromatic(r.chromatic)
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
  const object = (v: any, keys: string[]) => { if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k))) throw new Error('Invalid sensor settings.'); return v }
  const n = (v: any, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
  const list = (v: any, max: number) => { if (!Array.isArray(v) || !v.length || v.length > max) throw new Error('Invalid sensor list length.'); return v }
  const s = object(value, ['spectrum', 'reference_wavelength_nm', 'fields', 'frequencies_cyc_per_mm', 'pupil_samples', 'convergence', 'bulk_loss'])
  if (s.bulk_loss !== undefined && typeof s.bulk_loss !== 'boolean') throw new Error('Invalid bulk_loss flag.')
  const lines = list(s.spectrum, 8), fields = list(s.fields, 16)
  for (const l of lines) { object(l, ['wavelength_nm', 'weight']); if (!n(l.wavelength_nm, 100, 20000) || !n(l.weight, 1e-9, 1e6)) throw new Error('Invalid spectral line.') }
  if (!n(s.reference_wavelength_nm, 100, 20000)) throw new Error('Invalid reference wavelength.')
  for (const f of fields) { object(f, ['field_id', 'angle_deg', 'azimuth_deg']); if (typeof f.field_id !== 'string' || !f.field_id.length || f.field_id.length > 128 || /[\x00-\x1f]/.test(f.field_id) || !n(f.angle_deg, 0, 89) || !n(f.azimuth_deg, -360, 360)) throw new Error('Invalid field.') }
  if (new Set(lines.map(l => l.wavelength_nm)).size !== lines.length || new Set(fields.map(f => f.field_id)).size !== fields.length) throw new Error('Duplicate wavelength or field identity.')
  for (const [key, max, lo, hi] of [['frequencies_cyc_per_mm', 32, 0.001, 10000], ['pupil_samples', 4, 16, 257]] as const) {
    const values = list(s[key], max)
    if (values.some((v, i) => !n(v, lo, hi) || (key === 'pupil_samples' && !Number.isInteger(v)) || (i > 0 && v <= values[i - 1]))) throw new Error('Frequency grid and pupil densities must strictly increase within supported workbench limits.')
  }
  if (s.convergence !== undefined) { object(s.convergence, ['mtf_absolute', 'relative_illumination_absolute']); if (!n(s.convergence.mtf_absolute, 0.000001, 0.99) || !n(s.convergence.relative_illumination_absolute, 0.000001, 0.99) || s.pupil_samples.length < 2) throw new Error('Convergence requires two densities and positive tolerances below one.') }
}

export function validateChromatic(value: unknown): asserts value is ChromaticRequest {
  const object = (v: any, keys: string[]) => { if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k))) throw new Error('Invalid chromatic settings.'); return v }
  const n = (v: any, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
  const list = (v: any, min: number, max: number) => { if (!Array.isArray(v) || v.length < min || v.length > max) throw new Error('Invalid chromatic list length.'); return v }
  const c = object(value, ['wavelengths_nm', 'reference_wavelength_nm', 'fields', 'coaxial_tolerance'])
  const wavelengths = list(c.wavelengths_nm, 2, 8)
  if (wavelengths.some((w, i) => !n(w, 100, 20000) || (i > 0 && w <= wavelengths[i - 1]))) {
    throw new Error('Chromatic wavelengths must strictly increase within 100..20000 nm.')
  }
  if (!n(c.reference_wavelength_nm, 100, 20000)) throw new Error('Invalid reference wavelength.')
  if (c.coaxial_tolerance !== undefined) {
    object(c.coaxial_tolerance, ['lateral_mm', 'tilt_rad'])
    if (!n(c.coaxial_tolerance.lateral_mm, 1e-6, 10) || !n(c.coaxial_tolerance.tilt_rad, 1e-6, 0.2)) {
      throw new Error('Invalid coaxial tolerance bounds.')
    }
  }
  const fields = list(c.fields, 1, 16)
  for (const f of fields) {
    object(f, ['field_id', 'angle_deg', 'azimuth_deg'])
    if (typeof f.field_id !== 'string' || !f.field_id.length || f.field_id.length > 128 || /[\x00-\x1f]/.test(f.field_id) || !n(f.angle_deg, 0, 89) || !n(f.azimuth_deg, -360, 360)) {
      throw new Error('Invalid field.')
    }
  }
  if (new Set(fields.map(f => f.field_id)).size !== fields.length) throw new Error('Duplicate field identity.')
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
