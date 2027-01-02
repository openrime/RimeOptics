import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, open, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import {
  computeProposalDigest,
  type AgentArtifactStore,
  type AgentSessionStore,
  type ApprovalGate,
  type DurableAgentTool,
  type DurableToolExecution,
  type ExternalStateBinding,
  type JsonValue,
  type PreflightDecision,
  type ToolCallContext,
} from 'rimeagent'
import { extractAgentErrorMessage, type AgentProposalFieldDiff, type AgentProposalPayload } from '../shared/agent'
import { validateInterop } from '../shared/interop'
import { reachableModels, type ModelEdit } from '../shared/model-editor'
import { verificationPassed } from '../shared/optimization'
import { buildDefaultToleranceConfig, TOLERANCE_TIERS, type ToleranceTier } from '../shared/tolerance'
import {
  buildDefaultGenericOptimizeConfig,
  buildDefaultSweepConfig,
  discoverProjectTunableParameters,
  type CustomOptimizeConfig,
  type CustomOptimizeConstraintSpec,
  type CustomOptimizeObjectiveSpec,
  type GenericOptimizeVariableSpec,
} from '../shared/engineering-ledger'
import type { ProjectResult } from '../shared/contracts'
import { validateDesignTreeRequest } from '../shared/design-tree'
import { execute, runtimeEnvironment } from './engine'
import type { DesignTreeService } from './design-tree'
import type { EngineeringSuiteService, GlassCatalogSearchQuery } from './engineering-suite'
import type { Interop } from './interop'
import { planModelEdit } from './model-editor'
import { validateEdit } from './native-edit'
import type { OperationHistory } from './operation-history'
import type { Optimization } from './optimization'
import type { ToleranceService } from './tolerance'
import { inspectResources, safeResourcePath } from './project-resources'
import { assertNewProjectDestination, inspectBytes } from './project-store'
import { noticeBytes, readNotices } from './resource-notices'
import { validateAnalysis } from './science'
import { analysisSvg, prototypeLayoutSvg } from './science-export'
import { assertSafeRimeopticsWrite, createRimeopticsSubdirectory } from './task-path'
import type { Workspace } from './workspace'

export interface OpticalToolHost {
  readonly workspace: Workspace
  readonly operations: OperationHistory
  readonly interop: Interop
  readonly optimization: Optimization
  readonly tolerance?: ToleranceService
  readonly engineering?: EngineeringSuiteService
  readonly designTree?: DesignTreeService
  readonly sessionStore?: AgentSessionStore
  readonly artifactStore?: AgentArtifactStore
  readonly sessionId?: string
  getBinding(): ExternalStateBinding | undefined
  getSignal?(): AbortSignal | undefined
  isAutoApproveEnabled?(): boolean
  onRuntimePrepared?(): Promise<void> | void
  onProgress(text: string): void
  onProjectMutated(result: ProjectResult): void
  onCalculationCompleted(report: unknown): void
  onAnalysisCompleted?(analysis: unknown): void
  onToleranceCompleted?(report: unknown): void
  onDfxCompleted?(report: unknown): void
  onSweepCompleted?(report: unknown): void
  promptNewProjectPath?(suggestedFilename: string): Promise<string | null>
}

function toJsonRecord(value: unknown): Record<string, unknown> {
  const normalized = JSON.parse(JSON.stringify(value ?? {}))
  return normalized && typeof normalized === 'object' && !Array.isArray(normalized) ? normalized : { value: normalized }
}

function okResult(message: string, data?: unknown): DurableToolExecution {
  return {
    result: {
      success: true,
      message,
      ...(data !== undefined ? { data: toJsonRecord(data) } : {}),
    },
  }
}

function failResult(message: string, data?: unknown): DurableToolExecution {
  return {
    result: {
      success: false,
      message,
      ...(data !== undefined ? { data: toJsonRecord(data) } : {}),
    },
  }
}

function sameBinding(a: ExternalStateBinding | undefined, b: ExternalStateBinding | undefined): boolean {
  return a?.scopeId === b?.scopeId && a?.version === b?.version
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

const STRICT_FINITE_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/

function coerceFiniteNumericString(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!STRICT_FINITE_DECIMAL_RE.test(trimmed)) return value
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : value
}

function coerceNumericArray(value: unknown): unknown {
  return Array.isArray(value) ? value.map(coerceFiniteNumericString) : value
}

export function normalizeKitEditOps(ops: readonly unknown[]): unknown[] {
  return ops.map(rawItem => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return rawItem
    const item = { ...(rawItem as Record<string, unknown>) }
    if (typeof item.kind === 'string' && item.op === undefined) {
      item.op = item.kind
      delete item.kind
    }
    const op = typeof item.op === 'string' ? item.op : ''
    if (op === 'set_optical_model_value' && 'value' in item) {
      item.value = coerceFiniteNumericString(item.value)
    } else if (op === 'transform') {
      if ('translation_mm' in item) item.translation_mm = coerceNumericArray(item.translation_mm)
      if (item.rotation && typeof item.rotation === 'object' && !Array.isArray(item.rotation)) {
        const rot = { ...(item.rotation as Record<string, unknown>) }
        if ('angle_deg' in rot) rot.angle_deg = coerceFiniteNumericString(rot.angle_deg)
        if ('axis' in rot) rot.axis = coerceNumericArray(rot.axis)
        item.rotation = rot
      }
    } else if (op === 'set_component_pose' || op === 'set_observation_pose') {
      if ('position_mm' in item) item.position_mm = coerceNumericArray(item.position_mm)
      if ('quaternion_wxyz' in item) item.quaternion_wxyz = coerceNumericArray(item.quaternion_wxyz)
    }
    return item
  })
}

function parseCallArgs(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function explainRunExitCode(exitCode: number | null | undefined): string {
  switch (exitCode) {
    case 0: return 'exit 0: execution finished and declared requirements met (or no targets declared); inspect physical quantities separately.'
    case 1: return 'exit 1: execution finished, at least one declared optical requirement was NOT met.'
    case 2: return 'exit 2: execution finished, target assessment undetermined or not applicable.'
    case 3: return 'exit 3: execution incomplete (budget/ray-trace truncation); do not treat results as certified.'
    default: return `exit ${exitCode ?? 'null'}: check command stderr/diagnostics.`
  }
}

function isDirectlyMountedExclusiveModel(doc: any, modelId: string, users: readonly string[]): boolean {
  if (users.length !== 1) return false
  const soleInstanceId = users[0]!
  const components = Array.isArray(doc?.components) ? doc.components : []
  const matchingComponents = components.filter((c: any) => c?.instance_id === soleInstanceId)
  if (matchingComponents.length !== 1) return false
  if (matchingComponents[0]?.optical_model_id !== modelId) return false
  const models = Array.isArray(doc?.optical_models) ? doc.optical_models : []
  for (const entry of models) {
    const members = entry?.model?.members
    if (!Array.isArray(members)) continue
    if (members.some((m: any) => m?.model_id === modelId)) return false
  }
  return true
}

function summarizeModelUsages(doc: any): Record<string, string[]> {
  const usages: Record<string, string[]> = {}
  for (const comp of doc?.components ?? []) {
    if (!comp?.optical_model_id || typeof comp.instance_id !== 'string') continue
    for (const modelId of reachableModels(doc, comp.optical_model_id)) {
      usages[modelId] ??= []
      if (!usages[modelId].includes(comp.instance_id)) usages[modelId].push(comp.instance_id)
    }
  }
  return usages
}

export interface QualifiedTrainFace {
  faceId: string
  instanceId: string
  memberId?: string
  modelId: string
  surfaceId: string
  isApertureStop: boolean
}

export function extractQualifiedTrainFaces(doc: any): QualifiedTrainFace[] {
  if (!doc || typeof doc !== 'object') return []
  const models = Array.isArray(doc.optical_models) ? doc.optical_models : []
  const modelById = new Map<string, any>()
  for (const m of models) {
    if (typeof m?.model_id === 'string') modelById.set(m.model_id, m)
  }
  const faces: QualifiedTrainFace[] = []
  for (const comp of Array.isArray(doc.components) ? doc.components : []) {
    const instanceId = typeof comp?.instance_id === 'string' ? comp.instance_id : ''
    const rootModelId = typeof comp?.optical_model_id === 'string' ? comp.optical_model_id : ''
    if (!instanceId || !rootModelId) continue
    const rootEntry = modelById.get(rootModelId)
    const rootKind = rootEntry?.model?.model_kind
    if (rootKind === 'SURFACE_SEQUENCE') {
      for (const s of Array.isArray(rootEntry.model.surfaces) ? rootEntry.model.surfaces : []) {
        if (typeof s?.surface_id === 'string' && s.surface_id) {
          faces.push({
            faceId: `${instanceId}/${s.surface_id}`,
            instanceId,
            modelId: rootModelId,
            surfaceId: s.surface_id,
            isApertureStop: false,
          })
        }
      }
    } else if (rootKind === 'APERTURE_STOP') {
      faces.push({
        faceId: `${instanceId}/stop`,
        instanceId,
        modelId: rootModelId,
        surfaceId: 'stop',
        isApertureStop: true,
      })
    } else if (rootKind === 'COMPOUND') {
      for (const mem of Array.isArray(rootEntry.model.members) ? rootEntry.model.members : []) {
        if (mem?.array) continue
        const memberId = typeof mem?.member_id === 'string' ? mem.member_id : ''
        const childModelId = typeof mem?.model_id === 'string' ? mem.model_id : ''
        if (!memberId || !childModelId) continue
        const childEntry = modelById.get(childModelId)
        const childKind = childEntry?.model?.model_kind
        if (childKind === 'SURFACE_SEQUENCE') {
          for (const s of Array.isArray(childEntry.model.surfaces) ? childEntry.model.surfaces : []) {
            if (typeof s?.surface_id === 'string' && s.surface_id) {
              faces.push({
                faceId: `${instanceId}/${memberId}-${s.surface_id}`,
                instanceId,
                memberId,
                modelId: childModelId,
                surfaceId: s.surface_id,
                isApertureStop: false,
              })
            }
          }
        } else if (childKind === 'APERTURE_STOP') {
          faces.push({
            faceId: `${instanceId}/${memberId}-stop`,
            instanceId,
            memberId,
            modelId: childModelId,
            surfaceId: 'stop',
            isApertureStop: true,
          })
        }
      }
    }
  }
  return faces
}

export function resolveStopSurfaceId(rawStop: string, doc: any): string {
  const trimmed = rawStop.trim()
  if (!trimmed || !doc || typeof doc !== 'object') return trimmed
  const faces = extractQualifiedTrainFaces(doc)
  if (faces.length === 0) return trimmed

  // 1. Exact canonical match
  if (faces.some(f => f.faceId === trimmed)) return trimmed

  // 2. Unique case-insensitive canonical match
  const lower = trimmed.toLowerCase()
  const ciExact = faces.filter(f => f.faceId.toLowerCase() === lower)
  if (ciExact.length === 1) return ciExact[0]!.faceId

  // 3. Unique unambiguous alias match (never guess when multiple faces match or none match)
  const apertureStops = faces.filter(f => f.isApertureStop)
  const matchedFaceIds = new Set<string>()
  for (const f of faces) {
    const aliases = new Set<string>()
    if (f.memberId) {
      aliases.add(`${f.instanceId}/${f.memberId}/${f.surfaceId}`.toLowerCase())
      aliases.add(`${f.modelId}/${f.surfaceId}`.toLowerCase())
      aliases.add(`${f.memberId}/${f.surfaceId}`.toLowerCase())
      aliases.add(`${f.memberId}-${f.surfaceId}`.toLowerCase())
      aliases.add(`${f.instanceId}-${f.memberId}-${f.surfaceId}`.toLowerCase())
      aliases.add(`${f.instanceId}/${f.modelId}-${f.surfaceId}`.toLowerCase())
      if (f.isApertureStop) {
        aliases.add(`${f.instanceId}/${f.memberId}`.toLowerCase())
        aliases.add(`${f.instanceId}-${f.memberId}`.toLowerCase())
        aliases.add(f.modelId.toLowerCase())
        aliases.add(f.memberId.toLowerCase())
        if (apertureStops.length === 1) aliases.add('stop')
      }
    } else {
      aliases.add(`${f.modelId}/${f.surfaceId}`.toLowerCase())
      aliases.add(`${f.instanceId}-${f.surfaceId}`.toLowerCase())
      if (f.isApertureStop) {
        aliases.add(f.instanceId.toLowerCase())
        aliases.add(f.modelId.toLowerCase())
        if (apertureStops.length === 1) aliases.add('stop')
      }
    }
    if (aliases.has(lower)) {
      matchedFaceIds.add(f.faceId)
    }
  }
  if (matchedFaceIds.size === 1) {
    return [...matchedFaceIds][0]!
  }
  return trimmed
}

export function normalizeAgentAnalysisRequest(
  rawArgs: Record<string, unknown> | null | undefined,
  doc: any,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return out
  for (const [k, v] of Object.entries(rawArgs)) {
    if (v !== undefined && v !== null && v !== '') out[k] = v
  }
  mapKeyAlias(out, 'taskId', ['task_id'])
  mapKeyAlias(out, 'monitor', ['observation_id', 'observationId'])
  mapKeyAlias(out, 'stop', ['stop_surface_id', 'stopSurfaceId'])
  mapKeyAlias(out, 'eflMm', ['efl_mm', 'efl', 'focal_length_mm'])
  mapKeyAlias(out, 'throughFocus', ['through_focus'])
  mapKeyAlias(out, 'focalField', ['focal_field'])
  mapKeyAlias(out, 'imageSim', ['image_sim'])
  mapKeyAlias(out, 'wavelength', ['wavelength_nm'])
  mapKeyAlias(out, 'angle', ['angle_deg', 'field_angle_deg'])
  mapKeyAlias(out, 'frequency', ['frequency_cyc_per_mm'])

  // If the LLM passes sensor/chromatic options at top level instead of nested under sensor/chromatic, lift them cleanly.
  if (out.kind === 'sensor-imaging') {
    const topSensorKeys = [
      'spectrum',
      'wavelengths_nm',
      'wavelengthsNm',
      'reference_wavelength_nm',
      'referenceWavelengthNm',
      'fields',
      'frequencies_cyc_per_mm',
      'frequenciesCycPerMm',
      'pupil_samples',
      'pupilSamples',
      'convergence',
      'bulk_loss',
      'bulkLoss',
      'interface_loss',
      'interfaceLoss',
      'mtf',
      'relative_illumination',
      'relativeIllumination',
      'sensor_shifts_mm',
      'sensorShiftsMm',
      'prescribed_focal_length_mm',
      'prescribedFocalLengthMm',
    ]
    const present = topSensorKeys.filter(k => out[k] !== undefined)
    if (present.length > 0) {
      const hadExplicitSensor = Boolean(out.sensor && typeof out.sensor === 'object' && !Array.isArray(out.sensor))
      const targetSensor: Record<string, unknown> = hadExplicitSensor
        ? { ...(out.sensor as Record<string, unknown>) }
        : {}
      for (const k of present) {
        if (targetSensor[k] === undefined) targetSensor[k] = out[k]
        delete out[k]
      }
      const hasSpectrumKey =
        targetSensor.spectrum !== undefined ||
        targetSensor.wavelengths_nm !== undefined ||
        targetSensor.wavelengthsNm !== undefined ||
        targetSensor.wavelengths !== undefined ||
        targetSensor.spectral_lines !== undefined ||
        targetSensor.spectralLines !== undefined
      if (!hasSpectrumKey) {
        const wl = typeof out.wavelength === 'number' && Number.isFinite(out.wavelength) ? out.wavelength : 550
        targetSensor.spectrum = [{ wavelength_nm: wl, weight: 1 }]
        if (
          targetSensor.reference_wavelength_nm === undefined &&
          targetSensor.referenceWavelengthNm === undefined &&
          targetSensor.reference_wavelength === undefined
        ) {
          targetSensor.reference_wavelength_nm = wl
        }
      }
      if (targetSensor.fields === undefined) {
        if (typeof out.angle === 'number' && Number.isFinite(out.angle)) {
          targetSensor.fields = [{ field_id: out.angle === 0 ? 'on_axis' : 'selected', angle_deg: out.angle, azimuth_deg: 0 }]
        } else if (!hadExplicitSensor) {
          targetSensor.fields = [{ field_id: 'selected', angle_deg: 0, azimuth_deg: 0 }]
        }
      }
      const hasFreqKey =
        targetSensor.frequencies_cyc_per_mm !== undefined ||
        targetSensor.frequenciesCycPerMm !== undefined ||
        targetSensor.spatial_frequencies_cyc_per_mm !== undefined ||
        targetSensor.spatial_frequencies !== undefined ||
        targetSensor.frequencies !== undefined
      if (!hasFreqKey) {
        if (typeof out.frequency === 'number' && Number.isFinite(out.frequency)) {
          targetSensor.frequencies_cyc_per_mm = [out.frequency]
        } else if (!hadExplicitSensor && targetSensor.mtf !== false) {
          targetSensor.frequencies_cyc_per_mm = [20]
        }
      }
      const hasSamplesKey =
        targetSensor.pupil_samples !== undefined ||
        targetSensor.pupilSamples !== undefined ||
        targetSensor.pupil_grid !== undefined ||
        targetSensor.pupilGrid !== undefined ||
        targetSensor.samples !== undefined
      if (!hasSamplesKey) {
        if (typeof out.samples === 'number' && Number.isFinite(out.samples)) {
          targetSensor.pupil_samples = [Math.round(out.samples)]
        } else if (!hadExplicitSensor && targetSensor.convergence === undefined) {
          targetSensor.pupil_samples = [17]
        }
      }
      out.sensor = targetSensor
    }
  } else if (out.kind === 'chromatic-aberration') {
    const topChromaticKeys = [
      'wavelengths_nm',
      'wavelengthsNm',
      'reference_wavelength_nm',
      'referenceWavelengthNm',
      'fields',
      'coaxial_tolerance',
      'coaxialTolerance',
    ]
    const present = topChromaticKeys.filter(k => out[k] !== undefined)
    if (present.length > 0) {
      const targetChromatic: Record<string, unknown> =
        out.chromatic && typeof out.chromatic === 'object' && !Array.isArray(out.chromatic)
          ? { ...(out.chromatic as Record<string, unknown>) }
          : {}
      for (const k of present) {
        if (targetChromatic[k] === undefined) targetChromatic[k] = out[k]
        delete out[k]
      }
      out.chromatic = targetChromatic
    }
  }

  for (const nestedKey of ['sensor', 'chromatic'] as const) {
    const nested = out[nestedKey]
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const clone: Record<string, unknown> = { ...(nested as Record<string, unknown>) }
      for (const stopKey of ['stop_surface_id', 'stopSurfaceId', 'stop'] as const) {
        if (clone[stopKey] !== undefined) {
          if (out.stop === undefined && typeof clone[stopKey] === 'string' && (clone[stopKey] as string).trim()) {
            out.stop = (clone[stopKey] as string).trim()
          }
          delete clone[stopKey]
        }
      }
      for (const obsKey of ['observation_id', 'observationId', 'monitor'] as const) {
        if (clone[obsKey] !== undefined) {
          if (out.monitor === undefined && typeof clone[obsKey] === 'string' && (clone[obsKey] as string).trim()) {
            out.monitor = (clone[obsKey] as string).trim()
          }
          delete clone[obsKey]
        }
      }
      for (const cfgKey of ['configuration', 'configuration_id', 'configurationId'] as const) {
        if (clone[cfgKey] !== undefined) {
          if (out.configuration === undefined && typeof clone[cfgKey] === 'string' && (clone[cfgKey] as string).trim()) {
            out.configuration = (clone[cfgKey] as string).trim()
          }
          delete clone[cfgKey]
        }
      }
      out[nestedKey] = clone
    }
  }

  const normalizeFieldItems = (rawFields: unknown): unknown => {
    if (!Array.isArray(rawFields)) return rawFields
    const usedIds = new Set<string>()
    const nextUniqueId = (base: string): string => {
      let candidate = base.replace(/[\x00-\x1f]/g, '').trim().slice(0, 120) || 'f0'
      if (!usedIds.has(candidate)) {
        usedIds.add(candidate)
        return candidate
      }
      let n = 2
      while (usedIds.has(`${candidate}_${n}`)) n++
      const unique = `${candidate}_${n}`
      usedIds.add(unique)
      return unique
    }
    return rawFields.map((item, idx) => {
      if (typeof item === 'number' && Number.isFinite(item)) {
        return {
          field_id: nextUniqueId(item === 0 ? 'on_axis' : `field_${idx}`),
          angle_deg: item,
          azimuth_deg: 0,
        }
      }
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item
      const f = item as Record<string, unknown>
      const rawAngle = f.angle_deg ?? f.angleDeg ?? f.angle ?? f.field_angle_deg ?? f.fieldAngleDeg ?? f.half_angle_deg ?? f.halfAngleDeg
      const rawAz = f.azimuth_deg ?? f.azimuthDeg ?? f.azimuth ?? 0
      const rawId = f.field_id ?? f.fieldId ?? f.id ?? f.name ?? f.label
      const angle = typeof rawAngle === 'string' && rawAngle.trim() !== '' ? Number(rawAngle) : rawAngle
      const azimuth = typeof rawAz === 'string' && rawAz.trim() !== '' ? Number(rawAz) : rawAz
      const idBase = typeof rawId === 'string' && rawId.trim()
        ? rawId.trim()
        : (typeof angle === 'number' && angle === 0 ? 'on_axis' : `field_${idx}`)
      return {
        field_id: nextUniqueId(idBase),
        angle_deg: angle,
        azimuth_deg: azimuth,
      }
    })
  }

  if (out.sensor && typeof out.sensor === 'object' && !Array.isArray(out.sensor)) {
    const s: Record<string, unknown> = { ...(out.sensor as Record<string, unknown>) }
    for (const k of Object.keys(s)) {
      if (s[k] === undefined || s[k] === null) delete s[k]
    }
    mapKeyAlias(s, 'spectrum', ['wavelengths_nm', 'wavelengthsNm', 'wavelengths', 'spectral_lines', 'spectralLines'])
    mapKeyAlias(s, 'reference_wavelength_nm', ['referenceWavelengthNm', 'reference_wavelength', 'ref_wavelength_nm', 'refWavelengthNm'])
    mapKeyAlias(s, 'frequencies_cyc_per_mm', ['frequenciesCycPerMm', 'spatial_frequencies_cyc_per_mm', 'spatial_frequencies', 'frequencies'])
    mapKeyAlias(s, 'pupil_samples', ['pupilSamples', 'pupil_grid', 'pupilGrid', 'samples'])
    mapKeyAlias(s, 'bulk_loss', ['bulkLoss'])
    mapKeyAlias(s, 'interface_loss', ['interfaceLoss'])
    mapKeyAlias(s, 'relative_illumination', ['relativeIllumination'])
    mapKeyAlias(s, 'sensor_shifts_mm', ['sensorShiftsMm'])
    mapKeyAlias(s, 'prescribed_focal_length_mm', ['prescribedFocalLengthMm'])

    if (Array.isArray(s.spectrum)) {
      s.spectrum = s.spectrum.map(item => {
        if (typeof item === 'number' && Number.isFinite(item)) {
          return { wavelength_nm: item, weight: 1 }
        }
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item
        const l = item as Record<string, unknown>
        const rawWl = l.wavelength_nm ?? l.wavelengthNm ?? l.wavelength ?? l.wl_nm
        const rawW = l.weight ?? l.w ?? 1
        return {
          wavelength_nm: typeof rawWl === 'string' && rawWl.trim() !== '' ? Number(rawWl) : rawWl,
          weight: typeof rawW === 'string' && rawW.trim() !== '' ? Number(rawW) : rawW,
        }
      })
    } else if (typeof s.spectrum === 'number' && Number.isFinite(s.spectrum)) {
      s.spectrum = [{ wavelength_nm: s.spectrum, weight: 1 }]
    } else if (s.spectrum === undefined) {
      const wl = typeof out.wavelength === 'number' && Number.isFinite(out.wavelength) ? out.wavelength : 550
      s.spectrum = [{ wavelength_nm: wl, weight: 1 }]
    }

    if (s.reference_wavelength_nm === undefined && Array.isArray(s.spectrum) && s.spectrum.length > 0) {
      const validLines = s.spectrum.filter(
        (l: any): l is { wavelength_nm: number; weight: number } =>
          l && typeof l === 'object' && typeof l.wavelength_nm === 'number' && Number.isFinite(l.wavelength_nm),
      )
      if (validLines.length > 0) {
        const sortedByWl = [...validLines].sort((a, b) => a.wavelength_nm - b.wavelength_nm)
        const midLine = sortedByWl[Math.floor(sortedByWl.length / 2)]!
        s.reference_wavelength_nm = midLine.wavelength_nm
      }
    } else if (typeof s.reference_wavelength_nm === 'string' && s.reference_wavelength_nm.trim() !== '') {
      s.reference_wavelength_nm = Number(s.reference_wavelength_nm)
    }

    if (s.fields !== undefined) {
      s.fields = normalizeFieldItems(s.fields)
    } else {
      s.fields = [{ field_id: 'on_axis', angle_deg: 0, azimuth_deg: 0 }]
    }

    if (typeof s.frequencies_cyc_per_mm === 'number' && Number.isFinite(s.frequencies_cyc_per_mm)) {
      s.frequencies_cyc_per_mm = [s.frequencies_cyc_per_mm]
    } else if (s.frequencies_cyc_per_mm === undefined) {
      s.frequencies_cyc_per_mm = s.mtf === false ? [] : [10, 20, 40, 60]
    }

    if (typeof s.pupil_samples === 'number' && Number.isFinite(s.pupil_samples)) {
      s.pupil_samples = [Math.round(s.pupil_samples)]
    } else if (s.pupil_samples === undefined) {
      s.pupil_samples = s.convergence !== undefined ? [17, 33] : [33]
    }

    if (s.convergence && typeof s.convergence === 'object' && !Array.isArray(s.convergence)) {
      const c = s.convergence as Record<string, unknown>
      const mtfAbs = c.mtf_absolute ?? c.mtfAbsolute ?? c.mtf ?? 0.02
      const riAbs = c.relative_illumination_absolute ?? c.relativeIlluminationAbsolute ?? c.relative_illumination ?? 0.02
      s.convergence = {
        mtf_absolute: typeof mtfAbs === 'string' ? Number(mtfAbs) : mtfAbs,
        relative_illumination_absolute: typeof riAbs === 'string' ? Number(riAbs) : riAbs,
      }
    }
    out.sensor = s
  }

  if (out.chromatic && typeof out.chromatic === 'object' && !Array.isArray(out.chromatic)) {
    const ch: Record<string, unknown> = { ...(out.chromatic as Record<string, unknown>) }
    for (const k of Object.keys(ch)) {
      if (ch[k] === undefined || ch[k] === null) delete ch[k]
    }
    mapKeyAlias(ch, 'wavelengths_nm', ['wavelengthsNm', 'wavelengths', 'spectrum'])
    mapKeyAlias(ch, 'reference_wavelength_nm', ['referenceWavelengthNm', 'reference_wavelength', 'ref_wavelength_nm', 'refWavelengthNm'])
    mapKeyAlias(ch, 'coaxial_tolerance', ['coaxialTolerance'])
    if (Array.isArray(ch.wavelengths_nm)) {
      const extracted = ch.wavelengths_nm.map(item => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const raw = (item as Record<string, unknown>).wavelength_nm ?? (item as Record<string, unknown>).wavelength
          return typeof raw === 'string' ? Number(raw) : raw
        }
        return typeof item === 'string' ? Number(item) : item
      })
      if (extracted.every(v => typeof v === 'number' && Number.isFinite(v))) {
        ch.wavelengths_nm = [...new Set(extracted as number[])].sort((a, b) => a - b)
      } else {
        ch.wavelengths_nm = extracted
      }
    }
    if (ch.reference_wavelength_nm === undefined && Array.isArray(ch.wavelengths_nm) && ch.wavelengths_nm.length > 0) {
      ch.reference_wavelength_nm = ch.wavelengths_nm[Math.floor(ch.wavelengths_nm.length / 2)]
    } else if (typeof ch.reference_wavelength_nm === 'string' && ch.reference_wavelength_nm.trim() !== '') {
      ch.reference_wavelength_nm = Number(ch.reference_wavelength_nm)
    }
    if (ch.fields !== undefined) {
      ch.fields = normalizeFieldItems(ch.fields)
    }
    if (ch.coaxial_tolerance && typeof ch.coaxial_tolerance === 'object' && !Array.isArray(ch.coaxial_tolerance)) {
      const ct = ch.coaxial_tolerance as Record<string, unknown>
      ch.coaxial_tolerance = {
        lateral_mm: ct.lateral_mm ?? ct.lateralMm,
        tilt_rad: ct.tilt_rad ?? ct.tiltRad,
      }
    }
    out.chromatic = ch
  }

  if (typeof out.stop === 'string') {
    const resolved = resolveStopSurfaceId(out.stop, doc)
    if (resolved) out.stop = resolved
    else delete out.stop
  }

  if (out.throughFocus && typeof out.throughFocus === 'object' && !Array.isArray(out.throughFocus)) {
    const tf: Record<string, unknown> = { ...(out.throughFocus as Record<string, unknown>) }
    mapKeyAlias(tf, 'focus_offsets_mm', ['focusOffsetsMm', 'offsets_mm', 'offsetsMm'])
    mapKeyAlias(tf, 'frequency_cyc_per_mm', ['frequencyCycPerMm', 'frequency'])
    if (tf.focus_offsets_mm === undefined) {
      tf.focus_offsets_mm = [-0.15, -0.075, 0, 0.075, 0.15]
    }
    out.throughFocus = tf
  }

  if (out.focalField && typeof out.focalField === 'object' && !Array.isArray(out.focalField)) {
    const ff: Record<string, unknown> = { ...(out.focalField as Record<string, unknown>) }
    mapKeyAlias(ff, 'wavelength_nm', ['wavelengthNm', 'wavelength'])
    mapKeyAlias(ff, 'numerical_aperture', ['numericalAperture', 'na'])
    mapKeyAlias(ff, 'focal_length_mm', ['focalLengthMm', 'eflMm', 'focalLength'])
    mapKeyAlias(ff, 'power_w', ['powerW', 'power'])
    mapKeyAlias(ff, 'mode', ['illumination'])
    if (typeof ff.mode === 'string') {
      const m = ff.mode.trim().toLowerCase()
      if (m === 'uniform') ff.mode = 'uniform'
      else if (m === 'handoff' || m === 'handoff_beams') ff.mode = 'handoff'
    } else if (ff.mode === undefined) {
      ff.mode = typeof out.monitor === 'string' && out.monitor ? 'handoff' : 'uniform'
    }
    if (typeof ff.polarization === 'string') {
      const p = ff.polarization.trim().toUpperCase()
      if (p === 'LINEAR' || p === 'LINEAR_X') ff.polarization = 'LINEAR_X'
      else if (p === 'CIRCULAR' || p === 'CIRCULAR_RIGHT') ff.polarization = 'CIRCULAR_RIGHT'
      else if (p === 'UNPOLARIZED') ff.polarization = 'UNPOLARIZED'
    }
    if (ff.wavelength_nm === undefined) ff.wavelength_nm = 550
    if (ff.numerical_aperture === undefined) ff.numerical_aperture = 0.7
    if (ff.focal_length_mm === undefined) ff.focal_length_mm = 5.0
    out.focalField = ff
  }

  if (out.imageSim && typeof out.imageSim === 'object' && !Array.isArray(out.imageSim)) {
    const im: Record<string, unknown> = { ...(out.imageSim as Record<string, unknown>) }
    mapKeyAlias(im, 'preset', ['chartKind', 'chart_kind'])
    mapKeyAlias(im, 'field_width_deg', ['fieldWidthDeg'])
    mapKeyAlias(im, 'field_height_deg', ['fieldHeightDeg'])
    mapKeyAlias(im, 'resolution_px', ['sizePx', 'size_px', 'resolutionPx'])
    mapKeyAlias(im, 'pixel_pitch_mm', ['pixelPitchMm'])
    mapKeyAlias(im, 'launch_grid', ['launchGrid'])
    if (im.preset === undefined) im.preset = 'siemens_star'
    if (im.field_width_deg === undefined) im.field_width_deg = 12
    if (im.field_height_deg === undefined) im.field_height_deg = 12
    if (im.resolution_px === undefined) im.resolution_px = 72
    if (im.pixel_pitch_mm === undefined) im.pixel_pitch_mm = 0.05
    if (im.launch_grid === undefined) im.launch_grid = 24
    if (im.exposure === undefined) im.exposure = 1.0
    out.imageSim = im
  }

  return out
}

const SCOPELESS_MODEL_EDIT_KINDS = new Set([
  'componentPose',
  'source',
  'observation',
  'aperture',
  'lifecycle',
  'catalog',
])

const MODEL_SCOPED_EDIT_KINDS = new Set(['surface', 'medium', 'asphere', 'surfaceStructure'])
const METADATA_NOISE_KEYS = ['summary', 'reason', 'note', 'description', 'comment', 'explanation', 'rationale'] as const
const KIND_ALIASES: Record<string, string> = {
  component_pose: 'componentPose',
  pose: 'componentPose',
  surface_structure: 'surfaceStructure',
  system_aperture: 'aperture',
  aspheric: 'asphere',
  aspheric_coefficients: 'asphere',
  even_asphere: 'asphere',
}
const SURFACE_FIELD_ALIASES: Record<string, 'radius_mm' | 'vertex_z_mm' | 'clear_radius_mm' | 'conic'> = {
  radius_mm: 'radius_mm',
  radius: 'radius_mm',
  vertex_z_mm: 'vertex_z_mm',
  vertex_z: 'vertex_z_mm',
  z_mm: 'vertex_z_mm',
  clear_radius_mm: 'clear_radius_mm',
  clear_radius: 'clear_radius_mm',
  semi_diameter_mm: 'clear_radius_mm',
  semi_diameter: 'clear_radius_mm',
  conic: 'conic',
  conic_constant: 'conic',
  k: 'conic',
}

function mapKeyAlias(out: Record<string, unknown>, target: string, aliases: readonly string[]): void {
  if (out[target] !== undefined) {
    for (const alias of aliases) delete out[alias]
    return
  }
  for (const alias of aliases) {
    if (out[alias] !== undefined) {
      out[target] = out[alias]
      delete out[alias]
      break
    }
  }
}

function extractSingleShorthandField(
  out: Record<string, unknown>,
  candidates: readonly string[],
  mapFieldName?: (rawKey: string) => string,
): void {
  if (out.field !== undefined) return
  const present = candidates.filter(k => out[k] !== undefined)
  if (present.length !== 1) return
  const key = present[0]!
  out.field = mapFieldName ? mapFieldName(key) : key
  if (out.value === undefined) out.value = out[key]
  delete out[key]
}

export function normalizeAgentModelEdit(
  rawArgs: Record<string, unknown> | null | undefined,
  doc: any,
): Record<string, unknown> {
  let unwrapped: Record<string, unknown> | null = null
  if (rawArgs?.edit && typeof rawArgs.edit === 'object' && !Array.isArray(rawArgs.edit)) {
    unwrapped = rawArgs.edit as Record<string, unknown>
  } else if (typeof rawArgs?.edit === 'string' && rawArgs.edit.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawArgs.edit)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        unwrapped = parsed as Record<string, unknown>
      }
    } catch {
      unwrapped = null
    }
  } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    unwrapped = rawArgs
  }
  if (!unwrapped) return {}

  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(unwrapped)) {
    if (v === undefined || v === null) continue
    if ((k === 'configurationId' || k === 'configuration_id') && typeof v === 'string' && v.trim() === '') continue
    out[k] = v
  }
  for (const noiseKey of METADATA_NOISE_KEYS) {
    delete out[noiseKey]
  }

  // Normalize common snake_case / synonym keys copied from opensci.project JSON
  mapKeyAlias(out, 'configurationId', ['configuration_id'])
  mapKeyAlias(out, 'instanceId', ['instance_id', 'component_id', 'componentId'])
  mapKeyAlias(out, 'modelId', ['model_id', 'optical_model_id', 'opticalModelId'])
  mapKeyAlias(out, 'surfaceId', ['surface_id'])
  mapKeyAlias(out, 'observationId', ['observation_id'])
  mapKeyAlias(out, 'materialId', ['material_id'])
  mapKeyAlias(out, 'newId', ['new_id'])
  mapKeyAlias(out, 'gap', ['gap_index', 'gapIndex', 'medium_index', 'mediumIndex'])

  if (typeof out.kind === 'string') {
    const trimmedKind = out.kind.trim()
    out.kind = KIND_ALIASES[trimmedKind] ?? trimmedKind
  }

  // Upgrade surface edit targeting aspheric_coefficients into the dedicated `asphere` intent
  if (out.kind === 'surface' && (out.field === 'aspheric_coefficients' || out.aspheric_coefficients !== undefined)) {
    out.kind = 'asphere'
    if (out.coefficients === undefined) {
      out.coefficients = out.aspheric_coefficients ?? out.value
    }
    delete out.aspheric_coefficients
    delete out.field
    delete out.value
  }

  // Upgrade surface edit targeting medium/material/glass into the dedicated `medium` intent
  const surfaceMediumField = typeof out.field === 'string' && ['medium', 'material', 'material_id', 'materialId', 'glass'].includes(out.field.trim())
  if (out.kind === 'surface' && (surfaceMediumField || out.medium !== undefined || out.material !== undefined || out.glass !== undefined)) {
    out.kind = 'medium'
    if (out.materialId === undefined) {
      const candidate = out.medium ?? out.material ?? out.glass ?? out.value
      if (candidate !== undefined) out.materialId = candidate
    }
    delete out.medium
    delete out.material
    delete out.glass
    delete out.field
    delete out.value
  }

  const kind = typeof out.kind === 'string' ? out.kind : ''

  if (kind === 'surface') {
    extractSingleShorthandField(out, Object.keys(SURFACE_FIELD_ALIASES), k => SURFACE_FIELD_ALIASES[k] ?? k)
    if (typeof out.field === 'string' && SURFACE_FIELD_ALIASES[out.field.trim()]) {
      out.field = SURFACE_FIELD_ALIASES[out.field.trim()]
    }
  } else if (kind === 'componentPose') {
    extractSingleShorthandField(out, ['x', 'y', 'z'])
  } else if (kind === 'source') {
    extractSingleShorthandField(out, ['wavelength_nm', 'power_w'])
  } else if (kind === 'observation') {
    extractSingleShorthandField(out, ['x', 'y', 'z', 'half_width_mm', 'half_height_mm', 'radius_mm'])
  } else if (kind === 'aperture') {
    extractSingleShorthandField(out, ['entrance_pupil_z_mm', 'primary_wavelength_nm'])
    if (out.field === undefined && out.value !== undefined) {
      out.field = 'value'
    }
  } else if (kind === 'surfaceStructure') {
    if (out.action === 'insert_after') out.action = 'insertAfter'
  }

  if (kind === 'asphere') {
    if (out.coefficients === undefined && out.aspheric_coefficients !== undefined) {
      out.coefficients = out.aspheric_coefficients
      delete out.aspheric_coefficients
    } else if (out.coefficients === undefined && out.value !== undefined) {
      out.coefficients = out.value
      delete out.value
    }
    if (typeof out.coefficients === 'string') {
      out.coefficients = out.coefficients
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    } else if (Array.isArray(out.coefficients)) {
      out.coefficients = out.coefficients.map(item =>
        typeof item === 'number' && Number.isFinite(item)
          ? formatFixedDecimal(item)
          : typeof item === 'string'
            ? item.trim()
            : item,
      )
    }
  }

  if (kind === 'surface' || kind === 'componentPose' || kind === 'source' || kind === 'observation' || kind === 'aperture') {
    if (typeof out.value === 'number' && Number.isFinite(out.value)) {
      out.value = formatFixedDecimal(out.value)
    } else if (typeof out.value === 'string') {
      out.value = out.value.trim()
    }
  }

  if (kind === 'medium') {
    if (typeof out.gap === 'string' && /^\d+$/.test(out.gap.trim())) {
      out.gap = Number(out.gap.trim())
    }
    if (out.materialId === undefined && typeof out.material === 'string') {
      out.materialId = out.material.trim()
      delete out.material
    } else if (out.materialId === undefined && typeof out.glass === 'string') {
      out.materialId = out.glass.trim()
      delete out.glass
    } else if (out.materialId === undefined && typeof out.value === 'string') {
      out.materialId = out.value.trim()
      delete out.value
    }
  }

  if (kind === 'observation') {
    if (out.observationId === undefined) {
      if (typeof out.id === 'string' && out.id.trim()) {
        out.observationId = out.id.trim()
        delete out.id
      } else if (typeof out.instanceId === 'string' && out.instanceId.trim()) {
        out.observationId = out.instanceId.trim()
        delete out.instanceId
      }
    }
  }

  if (SCOPELESS_MODEL_EDIT_KINDS.has(kind)) {
    delete out.scope
  }

  if (MODEL_SCOPED_EDIT_KINDS.has(kind)) {
    const usages = doc ? summarizeModelUsages(doc) : {}
    if (out.instanceId === undefined && typeof out.modelId === 'string') {
      const users = usages[out.modelId] ?? []
      if (users.length === 1) {
        out.instanceId = users[0]
      }
    }
    if (out.modelId === undefined && typeof out.instanceId === 'string' && doc) {
      const comp = doc.components?.find((c: any) => c?.instance_id === out.instanceId)
      if (typeof comp?.optical_model_id === 'string') {
        const seqModels = reachableModels(doc, comp.optical_model_id).filter(id => {
          const entry = doc.optical_models?.find((m: any) => m?.model_id === id)
          return entry?.model?.model_kind === 'SURFACE_SEQUENCE'
        })
        if (seqModels.length === 1) {
          out.modelId = seqModels[0]
        }
      }
    }
    // Resolve numeric surfaceIndex / surface_index -> native surfaceId (e.g. "S1")
    const rawSurfaceIndex = out.surfaceIndex ?? out.surface_index
    if (out.surfaceId === undefined && rawSurfaceIndex !== undefined && doc && typeof out.modelId === 'string') {
      const idx = typeof rawSurfaceIndex === 'number'
        ? rawSurfaceIndex
        : typeof rawSurfaceIndex === 'string' && /^\d+$/.test(rawSurfaceIndex.trim())
          ? Number(rawSurfaceIndex.trim())
          : -1
      const modelEntry = doc.optical_models?.find((m: any) => m?.model_id === out.modelId)
      const resolvedId = idx >= 0 ? modelEntry?.model?.surfaces?.[idx]?.surface_id : undefined
      if (typeof resolvedId === 'string' && resolvedId) {
        out.surfaceId = resolvedId
        delete out.surfaceIndex
        delete out.surface_index
      }
    }
    // For kind="medium", if LLM passed surfaceId (e.g. "S1") instead of integer gap (0), resolve gap from surface index
    if (kind === 'medium' && out.gap === undefined && typeof out.surfaceId === 'string' && doc && typeof out.modelId === 'string') {
      const modelEntry = doc.optical_models?.find((m: any) => m?.model_id === out.modelId)
      const surfaces: any[] = Array.isArray(modelEntry?.model?.surfaces) ? modelEntry.model.surfaces : []
      const media: any[] = Array.isArray(modelEntry?.model?.media) ? modelEntry.model.media : []
      const idx = surfaces.findIndex((s: any) => s?.surface_id === out.surfaceId)
      if (idx >= 0 && idx < media.length) {
        out.gap = idx
        delete out.surfaceId
      }
    }
    if (out.scope === undefined && doc && typeof out.modelId === 'string') {
      const users = usages[out.modelId] ?? []
      if (isDirectlyMountedExclusiveModel(doc, out.modelId, users)) {
        out.scope = 'all'
      }
    }
  }

  return out
}

export function formatFixedDecimal(num: number): string {
  if (!Number.isFinite(num)) throw new Error('Scaled geometric quantity became non-finite.')
  if (Object.is(num, 0) || Object.is(num, -0) || num === 0) return '0'
  const sign = num < 0 ? '-' : ''
  const abs = Math.abs(num)
  const expStr = abs.toPrecision(12)
  const [mantissaRaw, expPart] = expStr.toLowerCase().split('e')
  if (!expPart) {
    const trimmed = mantissaRaw.includes('.') ? mantissaRaw.replace(/\.?0+$/, '') : mantissaRaw
    return trimmed === '0' ? '0' : `${sign}${trimmed}`
  }
  const exp = Number(expPart)
  const digits = mantissaRaw.replace('.', '').replace(/0+$/, '') || '0'
  if (digits === '0') return '0'
  const pointPos = exp + 1
  if (pointPos <= 0) return `${sign}0.${'0'.repeat(-pointPos)}${digits}`
  if (pointPos >= digits.length) return `${sign}${digits}${'0'.repeat(pointPos - digits.length)}`
  return `${sign}${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`
}

function scaleMmPrimitive(value: unknown, scaleFactor: number): unknown {
  if (typeof value === 'boolean' || value === null || value === undefined) return value
  if (typeof value === 'number') {
    const scaled = Number((value * scaleFactor).toPrecision(12))
    if (!Number.isFinite(scaled)) throw new Error('Scaled numeric coordinate became non-finite.')
    return scaled
  }
  if (typeof value === 'string') {
    const num = Number(value)
    if (!Number.isFinite(num)) return value
    return formatFixedDecimal(num * scaleFactor)
  }
  if (Array.isArray(value)) return value.map(item => scaleMmPrimitive(item, scaleFactor))
  return value
}

export function scaleNativeProjectGeometry(doc: any, scaleFactor: number): any {
  if (typeof scaleFactor !== 'number' || !Number.isFinite(scaleFactor) || scaleFactor < 0.01 || scaleFactor > 100) {
    throw new Error('scaleFactor must be a finite positive number between 0.01 and 100.')
  }
  if (Math.abs(scaleFactor - 1) <= 1e-12) return doc
  if (Array.isArray(doc?.components) && doc.components.some((c: any) => c?.product?.optical_sku && !c?.optical_model_id)) {
    throw new Error('Uniform geometric scaling cannot be applied to off-the-shelf catalog SKU components; convert catalog parts to declared optical models first.')
  }
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit)
    if (!node || typeof node !== 'object') return node
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'aspheric_coefficients' && Array.isArray(val)) {
        out[key] = val.map((coeff, idx) => {
          const factor = scaleFactor ** -(2 * idx + 3)
          if (typeof coeff === 'string') {
            const num = Number(coeff)
            if (!Number.isFinite(num)) throw new Error(`Invalid aspheric coefficient at index ${idx}.`)
            return formatFixedDecimal(num * factor)
          }
          if (typeof coeff === 'number') {
            const scaled = Number((coeff * factor).toPrecision(12))
            if (!Number.isFinite(scaled)) throw new Error(`Scaled aspheric coefficient overflowed at index ${idx}.`)
            return scaled
          }
          return coeff
        })
      } else if (key.endsWith('_mm') && key !== 'absorption_coefficient_per_mm') {
        out[key] = scaleMmPrimitive(val, scaleFactor)
      } else {
        out[key] = visit(val)
      }
    }
    return out
  }
  return visit(doc)
}

function applyObservationOverride(doc: any, args: Record<string, unknown>): void {
  if (!Array.isArray(doc?.observations) || doc.observations.length === 0) return
  const hw = typeof args.observationHalfWidthMm === 'number' && Number.isFinite(args.observationHalfWidthMm) && args.observationHalfWidthMm > 0
    ? args.observationHalfWidthMm
    : undefined
  const hh = typeof args.observationHalfHeightMm === 'number' && Number.isFinite(args.observationHalfHeightMm) && args.observationHalfHeightMm > 0
    ? args.observationHalfHeightMm
    : undefined
  const rad = typeof args.observationRadiusMm === 'number' && Number.isFinite(args.observationRadiusMm) && args.observationRadiusMm > 0
    ? args.observationRadiusMm
    : undefined
  if (hw !== undefined && hh !== undefined) {
    doc.observations[0].aperture = {
      shape: 'rectangle',
      half_width_mm: Number(hw.toPrecision(12)),
      half_height_mm: Number(hh.toPrecision(12)),
    }
  } else if (rad !== undefined) {
    doc.observations[0].aperture = {
      shape: 'circle',
      radius_mm: Number(rad.toPrecision(12)),
      center_offset_mm: [0, 0],
      obstruction_radius_mm: 0,
    }
  }
}

function summarizeProjectCounts(doc: any): string {
  const comps = Array.isArray(doc?.components) ? doc.components.length : 0
  const models = Array.isArray(doc?.optical_models) ? doc.optical_models.length : 0
  let surfaces = 0
  for (const m of doc?.optical_models ?? []) {
    if (Array.isArray(m?.model?.surfaces)) surfaces += m.model.surfaces.length
  }
  const obs = Array.isArray(doc?.observations) ? doc.observations.length : 0
  return `${comps} component(s), ${models} model(s), ${surfaces} surface(s), ${obs} observation(s)`
}

function sanitizeSuggestedFilename(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  const base = basename(raw.trim()).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').replace(/^\.+/, '')
  if (!base) return fallback
  return extname(base).toLowerCase() === '.json' ? base : `${base}.json`
}

async function createInteropStageDir(host: OpticalToolHost): Promise<string> {
  const root = join(host.workspace.engine.root, 'interop')
  await mkdir(root, { recursive: true })
  return mkdtemp(join(root, 'agent-design-'))
}

function formatKitDiagnostic(stdout: string, stderr: string, fallback: string): string {
  for (const raw of [stdout.trim(), stderr.trim()]) {
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw)
      const err = parsed?.error
      if (err && typeof err === 'object') {
        const code = typeof err.code === 'string' ? err.code : 'ERROR'
        const message = typeof err.message === 'string' ? err.message : fallback
        const problems = Array.isArray(err.problems) && err.problems.length > 0
          ? ` Problems: ${JSON.stringify(err.problems.slice(0, 6))}`
          : ''
        return `Kit refused (${code}): ${message}${problems}`
      }
      if (parsed?.status === 'REFUSED' || parsed?.ok === false) {
        return `Engine/Kit refused: ${raw.slice(0, 2000)}`
      }
    } catch {
      // fall through to raw text
    }
  }
  return (stderr.trim() || stdout.trim() || fallback).slice(0, 2400)
}

interface AuditedPrescriptionCompileResult {
  candidateDoc: any
  audit: any
  sourceName: string
  sourceSha256: string
  warnings: { code?: string; message?: string; location?: unknown }[]
  assumptions: string[]
  glasses: { written?: string; material_id?: string; how?: string }[]
  originEvidence: {
    sourceName: string
    sourceSha256: string
    audit: unknown
    notice: string
  }
}

async function compileAuditedPrescription(
  host: OpticalToolHost,
  prescriptionText: string,
  prescriptionFormat: unknown,
): Promise<AuditedPrescriptionCompileResult> {
  const ext = prescriptionFormat === 'seq' ? '.seq' : '.zmx'
  const sourceBytes = Buffer.from(prescriptionText, 'utf8')
  if (sourceBytes.length === 0 || sourceBytes.length > 8 * 1024 * 1024) {
    throw new Error('Prescription must be non-empty UTF-8 text below 8 MiB.')
  }
  const sourceName = `agent-prescription${ext}`
  const sourceSha256 = createHash('sha256').update(sourceBytes).digest('hex')
  await host.workspace.engine.doctor()
  const stageDir = await createInteropStageDir(host)
  try {
    const srcFile = join(stageDir, `source${ext}`)
    const outFile = join(stageDir, 'compiled.project.json')
    await writeFile(srcFile, sourceBytes, { flag: 'wx' })
    const r = await execute(
      host.workspace.engine.python,
      ['-I', '-m', 'os_optics_kit', 'import-prescription', srcFile, '--out', outFile, '--audit', '--unknown-glass', 'refuse'],
      stageDir,
      runtimeEnvironment(host.workspace.engine.root),
      text => host.onProgress(text),
      host.getSignal?.(),
    )
    if (r.cancelled) {
      throw Object.assign(new Error('Prescription compilation was aborted.'), { name: 'AbortError' })
    }
    if (r.truncated) {
      throw new Error('Prescription import output exceeded safety bounds.')
    }
    if (r.exitCode !== 0) {
      throw new Error(formatKitDiagnostic(r.stdout, r.stderr, 'Prescription compilation refused.'))
    }
    let audit: any = null
    try { audit = JSON.parse(r.stdout) } catch { audit = null }
    if (!audit || audit.status !== 'IMPORTED' || !audit.audit?.reader) {
      throw new Error('Missing Engine import audit; activation refused.')
    }
    const candidateDoc = JSON.parse(await readFile(outFile, 'utf8'))
    const reader = audit.audit.reader
    const warnings = Array.isArray(reader.warnings) ? reader.warnings : []
    const assumptions = Array.isArray(reader.assumptions) ? reader.assumptions.map(String) : []
    const glasses = Array.isArray(reader.glasses) ? reader.glasses : []
    return {
      candidateDoc,
      audit,
      sourceName,
      sourceSha256,
      warnings,
      assumptions,
      glasses,
      originEvidence: {
        sourceName,
        sourceSha256,
        audit,
        notice: 'Source rights remain with its owner. Reader warnings and approximations are not compatibility certification.',
      },
    }
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function verifyAndCommitNativeDesign(
  host: OpticalToolHost,
  before: ExternalStateBinding | undefined,
  candidateDoc: unknown,
  options: { suggestedFilename: string; originEvidence?: unknown },
): Promise<
  | { ok: true; project: Awaited<ReturnType<typeof host.workspace.store.load>>; action: 'opened' | 'saved'; projectHash: string; stateChange?: { before: ExternalStateBinding; after: ExternalStateBinding } }
  | { ok: false; error: string }
> {
  if (!candidateDoc || typeof candidateDoc !== 'object' || Array.isArray(candidateDoc)) {
    return { ok: false, error: 'Project design must be a valid JSON object.' }
  }
  const obj = candidateDoc as Record<string, unknown>
  if (obj.schema !== 'opensci.project' || String(obj.project_schema_version ?? '') !== '2.0') {
    return { ok: false, error: 'Project design must declare schema="opensci.project" and project_schema_version="2.0".' }
  }
  const formattedText = `${JSON.stringify(obj, null, 2)}\n`
  const candidateBytes = Buffer.from(formattedText, 'utf8')
  try {
    inspectBytes(candidateBytes)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Invalid UTF-8 project JSON.' }
  }

  await host.workspace.engine.doctor()
  const stageDir = await createInteropStageDir(host)
  let projectHash = ''
  try {
    const stagedFile = join(stageDir, 'candidate.json')
    await writeFile(stagedFile, candidateBytes, { flag: 'wx' })
    const store = host.workspace.store
    const patternDir = store.loaded && store.path ? dirname(store.path) : stageDir
    const check = await host.workspace.engine.command(
      ['project', 'check', stagedFile, '--pattern-dir', patternDir],
      patternDir,
      text => host.onProgress(text),
      host.getSignal?.(),
    )
    if (check.cancelled) {
      return { ok: false, error: 'Project verification was aborted.' }
    }
    if (check.truncated) {
      return { ok: false, error: 'os-optics project check output exceeded safety bounds.' }
    }
    let checkJson: any = null
    try { checkJson = JSON.parse(check.stdout) } catch { checkJson = null }
    if (check.exitCode !== 0 || typeof checkJson?.project_hash !== 'string' || !checkJson.project_hash) {
      const diag = check.stdout.trim() || check.stderr.trim() || 'Unknown Engine schema/geometry error.'
      return { ok: false, error: `os-optics project check refused this design: ${diag.slice(0, 2400)}` }
    }
    projectHash = checkJson.project_hash
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {})
  }

  const store = host.workspace.store
  if (store.loaded && store.path) {
    const activePath = store.path
    let nextNotices: Buffer | undefined
    if (options.originEvidence !== undefined) {
      const existingBuf = await readNotices(activePath)
      const existingOriginPayload = existingBuf ? JSON.parse(existingBuf.toString('utf8'))?.payload : undefined
      const combinedEvidence = existingOriginPayload
        ? { previousOrigin: existingOriginPayload, adoptedOrigin: options.originEvidence }
        : options.originEvidence
      nextNotices = noticeBytes(candidateBytes, combinedEvidence)
    }
    const project = await store.replaceFromEngine(formattedText, nextNotices)
    host.onProjectMutated({ status: 'ok', project, action: 'saved' })
    if (before) {
      const after = host.getBinding()
      if (!after) throw new Error('Project binding disappeared after design update.')
      return { ok: true, project, action: 'saved', projectHash, stateChange: { before, after } }
    }
    return { ok: true, project, action: 'saved', projectHash }
  }

  if (!host.promptNewProjectPath) {
    return { ok: false, error: 'No native project is currently open and interactive Save As dialog is unavailable.' }
  }
  const chosen = await host.promptNewProjectPath(options.suggestedFilename)
  if (!chosen) {
    return { ok: false, error: 'Save dialog was cancelled by user; no project file was created.' }
  }
  if (extname(chosen).toLowerCase() !== '.json') {
    return { ok: false, error: 'Choose a .json filename for the native project.' }
  }
  await safeResourcePath(dirname(chosen), basename(chosen))
  await assertNewProjectDestination(chosen)

  const tempStage = await mkdtemp(join(dirname(chosen), '.rimeoptics-agent-save-'))
  const linked: string[] = []
  try {
    const stagedProj = join(tempStage, 'project.json')
    const f = await open(stagedProj, 'wx', 0o600)
    try { await f.writeFile(candidateBytes); await f.sync() } finally { await f.close() }
    if (options.originEvidence !== undefined) {
      const stagedNotices = join(tempStage, 'notices.json')
      await writeFile(stagedNotices, noticeBytes(candidateBytes, options.originEvidence), { flag: 'wx' })
      await link(stagedNotices, `${chosen}.notices.json`)
      linked.push(`${chosen}.notices.json`)
    }
    await link(stagedProj, chosen)
    linked.push(chosen)
  } catch (e) {
    for (const p of linked) await unlink(p).catch(() => {})
    throw e
  } finally {
    await rm(tempStage, { recursive: true, force: true }).catch(() => {})
  }

  const project = await store.load(chosen)
  host.onProjectMutated({ status: 'ok', project, action: 'opened' })
  return { ok: true, project, action: 'opened', projectHash }
}

function resolveEffectiveDocForProposal(doc: any, configurationId: unknown): any {
  if (!doc || typeof configurationId !== 'string' || !configurationId.trim() || !Array.isArray(doc.configurations)) {
    return doc
  }
  const config = doc.configurations.find((c: any) => c?.configuration_id === configurationId)
  if (!config) return doc
  const effective = structuredClone(doc)
  for (const o of config.source_models ?? []) {
    const target = effective.components?.find((c: any) => c?.instance_id === o?.instance_id)
    if (target && o?.source_model) target.source_model = structuredClone(o.source_model)
  }
  for (const o of config.observation_poses ?? []) {
    const target = effective.observations?.find((obs: any) => obs?.observation_id === o?.observation_id)
    if (target && o?.pose) target.pose = structuredClone(o.pose)
  }
  for (const o of config.component_poses ?? []) {
    const target = effective.components?.find((c: any) => c?.instance_id === o?.instance_id)
    if (target && o?.nominal_pose) target.nominal_pose = structuredClone(o.nominal_pose)
  }
  if (config.system_aperture) {
    effective.system_aperture = structuredClone(config.system_aperture)
  }
  return effective
}
export function buildMutatingToolProposal(host: OpticalToolHost, toolName: string, args: Record<string, unknown> | null): AgentProposalPayload {
  if (toolName === 'prepare_private_runtime') {
    return {
      kind: 'prepare_runtime',
      toolName,
      summary: 'Prepare isolated Python 3.12 optical runtime (.runtime)',
      fields: [
        { label: 'Managed Python', before: 'not installed', after: 'CPython 3.12 (--no-bin --no-registry)' },
        { label: 'Optical packages', before: 'unavailable', after: 'os-optics 0.19.0 · kit 0.10.0 · lens 0.4.0 · lc 0.3.0' },
      ],
      scopeNote: 'Automatically downloads SHA-256 verified official uv & PyPI wheels into app-private .runtime; system Python is never touched.',
    }
  }
  const store = host.workspace.store
  let currentDoc: any = null
  if (store.loaded) {
    try { currentDoc = JSON.parse(store.snapshot().text) } catch { currentDoc = null }
  }

  if (toolName === 'load_library_resource_to_workspace') {
    const kind = args?.kind === 'case' ? 'case' : 'lens'
    const id = typeof args?.id === 'string' && args.id.trim() ? args.id.trim() : '?'
    const cfg = typeof args?.configuration === 'string' && args.configuration.trim() ? args.configuration.trim() : null
    const scale = typeof args?.scaleFactor === 'number' && Number.isFinite(args.scaleFactor) ? args.scaleFactor : undefined
    const suggested = sanitizeSuggestedFilename(args?.suggestedFilename, `${id}.json`)
    const fields: AgentProposalFieldDiff[] = [
      {
        label: 'Target workspace project',
        before: store.loaded ? `${store.snapshot().name} (${summarizeProjectCounts(currentDoc)})` : '(no open project)',
        after: store.loaded ? `Replace active ${store.snapshot().name} (with Undo backup)` : `Save & open new ${suggested}`,
      },
      {
        label: 'Library starting point',
        before: store.loaded ? 'current prescription' : 'empty workbench',
        after: `${kind}:${id}${cfg ? ` [${cfg}]` : ''}`,
      },
    ]
    if (scale !== undefined && Math.abs(scale - 1) > 1e-12) {
      fields.push({
        label: 'Uniform geometric scaleFactor',
        before: '1.0× (library nominal)',
        after: `${Number(scale.toPrecision(6))}× (scales _mm & aspheres)`,
      })
    }
    const hw = typeof args?.observationHalfWidthMm === 'number' ? args.observationHalfWidthMm : undefined
    const hh = typeof args?.observationHalfHeightMm === 'number' ? args.observationHalfHeightMm : undefined
    const rad = typeof args?.observationRadiusMm === 'number' ? args.observationRadiusMm : undefined
    if (hw !== undefined && hh !== undefined) {
      fields.push({ label: 'Sensor aperture', before: 'library default', after: `rectangle ${hw * 2} × ${hh * 2} mm` })
    } else if (rad !== undefined) {
      fields.push({ label: 'Sensor image circle', before: 'library default', after: `circle radius ${rad} mm (Ø ${rad * 2} mm)` })
    }
    let warning: string | undefined
    if (scale !== undefined && (!Number.isFinite(scale) || scale < 0.01 || scale > 100)) {
      warning = 'scaleFactor must be between 0.01 and 100.'
    }
    return {
      kind: 'load_resource',
      toolName,
      summary: `Load verified ${kind === 'case' ? 'Kit engineering case' : 'lens prescription'} ${id} into workspace`,
      fields,
      scopeNote: store.loaded
        ? 'Validates via os-optics project check, creates .backup-<uuid>, preserves Ctrl+Z Undo and origin attribution notices, and synchronizes the left Design views.'
        : 'Validates via os-optics project check, prompts for a new .json save path, writes origin attribution notices, and opens the project in the Design views.',
      ...(warning ? { warning } : {}),
    }
  }

  if (toolName === 'apply_native_project_design') {
    const summaryText = typeof args?.summary === 'string' && args.summary.trim()
      ? args.summary.trim().slice(0, 200)
      : 'Apply Engine-validated optical system design to workspace'
    const suggested = sanitizeSuggestedFilename(args?.suggestedFilename, 'optical-design.json')
    const hasZmx = typeof args?.zmxPrescription === 'string' && args.zmxPrescription.trim().length > 0
    const hasCsv = typeof args?.csvPrescription === 'string' && args.csvPrescription.trim().length > 0
    const hasEdits = Array.isArray(args?.kitEdits) && args!.kitEdits.length > 0
    const hasJson = args?.projectJson !== undefined && args?.projectJson !== null
    let warning: string | undefined
    let afterDesc = 'opensci.project 2.0'
    if (hasZmx) {
      const surfMatches = String(args!.zmxPrescription).match(/^\s*SURF\s+\d+/gm)
      afterDesc = `Sequential prescription (${surfMatches?.length ?? '?'} SURF blocks → opensci.project 2.0)`
    } else if (hasCsv) {
      const csvRows = String(args!.csvPrescription).split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#'))
      afterDesc = `CSV surface-table/1 prescription (${Math.max(0, csvRows.length - 1)} surface rows → opensci.project 2.0)`
    } else if (hasEdits) {
      afterDesc = `${(args!.kitEdits as unknown[]).length} atomic os-optics-kit edit operation(s)`
      if (!store.loaded) warning = 'kitEdits requires an already-open project; use zmxPrescription, csvPrescription, or load_library_resource_to_workspace when starting without an open project.'
    } else if (hasJson) {
      try {
        const parsed = typeof args!.projectJson === 'string' ? JSON.parse(args!.projectJson) : args!.projectJson
        afterDesc = `opensci.project 2.0 (${summarizeProjectCounts(parsed)})`
      } catch {
        warning = 'projectJson is not valid JSON.'
      }
    } else {
      warning = 'Provide zmxPrescription, csvPrescription, kitEdits, or projectJson.'
    }
    const fields: AgentProposalFieldDiff[] = [
      {
        label: 'Target workspace project',
        before: store.loaded ? `${store.snapshot().name} (${summarizeProjectCounts(currentDoc)})` : '(no open project)',
        after: store.loaded ? `Update ${store.snapshot().name} (with Undo backup)` : `Save & open new ${suggested}`,
      },
      {
        label: 'Design payload',
        before: store.loaded ? summarizeProjectCounts(currentDoc) : 'empty workbench',
        after: afterDesc,
      },
    ]
    if (typeof args?.scaleFactor === 'number' && Number.isFinite(args.scaleFactor) && Math.abs(args.scaleFactor - 1) > 1e-12) {
      fields.push({
        label: 'Uniform geometric scaleFactor',
        before: '1.0×',
        after: `${Number(args.scaleFactor.toPrecision(6))}×`,
      })
    }
    return {
      kind: 'apply_design',
      toolName,
      summary: summaryText,
      fields,
      scopeNote: store.loaded
        ? 'Verified by real os-optics project check before commit; preserves .backup-<uuid> and Ctrl+Z Undo history, and immediately updates the left Project Explorer and Native Components.'
        : 'Verified by real os-optics project check before prompting for a new .json destination, then opens directly into the left Project Explorer and Native Components.',
      ...(warning ? { warning } : {}),
    }
  }

  if (toolName === 'checkout_design_tree_node') {
    const ref = typeof args?.ref === 'string' && args.ref.trim() ? args.ref.trim() : '?'
    return {
      kind: 'checkout_design_node',
      toolName,
      summary: `Check out design-tree node ${ref} into active workspace project`,
      fields: [
        {
          label: 'Target workspace project',
          before: store.loaded ? `${store.snapshot().name} (${summarizeProjectCounts(currentDoc)})` : '(no open project)',
          after: `Node ${ref} (verified via os-optics project check, reversible with Ctrl+Z)`,
        },
      ],
      ...(!store.loaded ? { warning: 'Open a project first before checking out a design-tree node.' } : {}),
    }
  }

  if (!store.loaded) {
    return {
      kind: toolName === 'adopt_optimization_candidate' ? 'adopt_optimization' : toolName === 'edit_component_pose' ? 'pose_edit' : 'model_edit',
      toolName,
      summary: 'No active project is currently open.',
      fields: [],
      warning: 'Open a native JSON project first, or use load_library_resource_to_workspace / apply_native_project_design to create and load one.',
    }
  }

  const doc = currentDoc

  if (toolName === 'edit_component_pose') {
    const instanceId = typeof args?.instanceId === 'string' ? args.instanceId : '?'
    const pos = Array.isArray(args?.position) ? args!.position : []
    const current = doc?.components?.find((c: any) => c.instance_id === instanceId)?.nominal_pose?.position_mm
    const fields: AgentProposalFieldDiff[] = ['X', 'Y', 'Z'].map((axis, idx) => ({
      label: `${instanceId} ${axis} (mm)`,
      before: Array.isArray(current) && current[idx] !== undefined ? String(current[idx]) : '—',
      after: pos[idx] !== undefined ? String(pos[idx]) : '?',
    }))
    let warning: string | undefined
    try {
      validateEdit(args)
      if (doc?.configurations?.length) {
        warning = 'Project defines configurations; base pose edits will be refused unless configuration overrides are addressed.'
      }
    } catch (e) {
      warning = e instanceof Error ? e.message : 'Invalid pose arguments.'
    }
    return {
      kind: 'pose_edit',
      toolName,
      summary: `Update absolute design-frame XYZ pose of component ${instanceId}`,
      fields,
      ...(warning ? { warning } : {}),
    }
  }

  if (toolName === 'edit_optical_model') {
    const intent = normalizeAgentModelEdit(args, doc)
    const kind = typeof intent.kind === 'string' ? intent.kind : 'unknown'
    const fields: AgentProposalFieldDiff[] = []
    let scopeNote: string | undefined
    let warning: string | undefined

    if (intent && doc) {
      const effectiveDoc = resolveEffectiveDocForProposal(doc, intent.configurationId)
      const usages = summarizeModelUsages(doc)
      if (typeof intent.configurationId === 'string' && intent.configurationId.trim()) {
        scopeNote = `Configuration overlay "${intent.configurationId}": updates only this configuration without altering base or sibling configurations.`
      }
      if (typeof intent.modelId === 'string') {
        const users = usages[intent.modelId] ?? []
        const scope = typeof intent.scope === 'string' ? intent.scope : undefined
        if (scope === 'all') {
          scopeNote = users.length > 1
            ? `Shared model ${intent.modelId}: modifies ALL ${users.length} component instances (${users.join(', ')}).`
            : `Modifies optical model ${intent.modelId} (used by ${users.join(', ') || '1 component'}).`
        } else if (scope === 'instance') {
          scopeNote = `Clones optical model ${intent.modelId} and updates instance ${String(intent.instanceId ?? '')} only.`
        }
      }

      if (kind === 'surface') {
        const model = effectiveDoc.optical_models?.find((m: any) => m.model_id === intent.modelId)
        const surface = model?.model?.surfaces?.find((s: any) => s.surface_id === intent.surfaceId)
        const field = String(intent.field ?? '')
        fields.push({
          label: `${String(intent.modelId ?? '?')}/${String(intent.surfaceId ?? '?')}.${field}`,
          before: surface && surface[field] !== undefined ? String(surface[field]) : '(omitted/planar)',
          after: String(intent.value ?? '?'),
        })
      } else if (kind === 'medium') {
        const model = effectiveDoc.optical_models?.find((m: any) => m.model_id === intent.modelId)
        const gap = Number(intent.gap)
        const oldMat = Array.isArray(model?.model?.media) ? model.model.media[gap] : undefined
        fields.push({
          label: `${String(intent.modelId ?? '?')}.media[${String(intent.gap ?? '?')}]`,
          before: oldMat !== undefined ? String(oldMat) : '—',
          after: String(intent.materialId ?? '?'),
        })
      } else if (kind === 'asphere') {
        const model = effectiveDoc.optical_models?.find((m: any) => m.model_id === intent.modelId)
        const surface = model?.model?.surfaces?.find((s: any) => s.surface_id === intent.surfaceId)
        fields.push({
          label: `${String(intent.modelId ?? '?')}/${String(intent.surfaceId ?? '?')}.aspheric_coefficients`,
          before: Array.isArray(surface?.aspheric_coefficients) ? JSON.stringify(surface.aspheric_coefficients) : '[]',
          after: JSON.stringify(intent.coefficients ?? []),
        })
      } else if (kind === 'componentPose') {
        const comp = effectiveDoc.components?.find((c: any) => c.instance_id === intent.instanceId)
        const idx = ['x', 'y', 'z'].indexOf(String(intent.field ?? ''))
        const beforeVal = idx >= 0 ? comp?.nominal_pose?.position_mm?.[idx] : undefined
        fields.push({
          label: `${String(intent.instanceId ?? '?')}.pose.${String(intent.field ?? '?')} (mm)`,
          before: beforeVal !== undefined ? String(beforeVal) : '—',
          after: String(intent.value ?? '?'),
        })
      } else if (kind === 'source') {
        const comp = effectiveDoc.components?.find((c: any) => c.instance_id === intent.instanceId)
        const field = String(intent.field ?? '')
        fields.push({
          label: `${String(intent.instanceId ?? '?')}.source_model.${field}`,
          before: comp?.source_model?.[field] !== undefined ? String(comp.source_model[field]) : '—',
          after: String(intent.value ?? '?'),
        })
      } else if (kind === 'observation') {
        const obs = effectiveDoc.observations?.find((o: any) => o.observation_id === intent.observationId)
        const field = String(intent.field ?? '')
        const axis = ['x', 'y', 'z'].indexOf(field)
        const beforeVal = axis >= 0 ? (obs?.pose?.position_mm?.[axis] ?? obs?.nominal_pose?.position_mm?.[axis]) : obs?.aperture?.[field]
        fields.push({
          label: `${String(intent.observationId ?? '?')}.${field}`,
          before: beforeVal !== undefined ? String(beforeVal) : '—',
          after: String(intent.value ?? '?'),
        })
      } else if (kind === 'aperture') {
        const field = String(intent.field ?? '')
        const sysAp = effectiveDoc.system_aperture ?? effectiveDoc.aperture
        fields.push({
          label: `system_aperture.${field}`,
          before: sysAp?.[field] !== undefined ? String(sysAp[field]) : '—',
          after: String(intent.value ?? '?'),
        })
      } else {
        fields.push({
          label: `intent.${kind}`,
          before: 'current native state',
          after: JSON.stringify(intent).slice(0, 240),
        })
      }

      if (kind !== 'catalog') {
        try {
          planModelEdit(store.snapshot().text, intent)
        } catch (e) {
          warning = e instanceof Error ? e.message : 'Model edit dry-run validation failed.'
        }
      }
    }

    return {
      kind: 'model_edit',
      toolName,
      summary: `Apply validated native model transaction (${kind})`,
      fields,
      ...(scopeNote ? { scopeNote } : {}),
      ...(warning ? { warning } : {}),
    }
  }

  const taskId = typeof args?.taskId === 'string' ? args.taskId : '?'
  return {
    kind: 'adopt_optimization',
    toolName,
    summary: `Adopt verified Kit optimization candidate from task ${taskId.slice(0, 8)}`,
    fields: [{ label: 'Optimization taskId', before: 'current prescription', after: taskId }],
  }
}

export function createOpticalApprovalGate(host: OpticalToolHost): ApprovalGate {
  return {
    async preflight(context: ToolCallContext): Promise<PreflightDecision> {
      if (!context.annotations?.requiresApproval && !context.annotations?.destructive) {
        return { action: 'allow' }
      }
      if (host.isAutoApproveEnabled?.() === true) {
        return { action: 'allow' }
      }
      const name = context.toolCall.function.name
      const args = parseCallArgs(context.toolCall.function.arguments)
      let proposal = buildMutatingToolProposal(host, name, args)
      // Never pop up a manual approval card for a model edit that already failed dry-run validation;
      // allow execute() to immediately return the exact Engine/schema error so the model self-corrects without interrupting the user.
      if (name === 'edit_optical_model' && host.workspace.store.loaded && proposal.warning) {
        return { action: 'allow' }
      }
      if (name === 'apply_native_project_design' && typeof args?.zmxPrescription === 'string' && args.zmxPrescription.trim()) {
        try {
          const compiled = await compileAuditedPrescription(host, args.zmxPrescription, args.prescriptionFormat)
          const glassSummary = compiled.glasses.length > 0
            ? compiled.glasses.map(g => `${g.written ?? '?'} → ${g.material_id ?? '?'} (${g.how ?? 'verified'})`).join('; ')
            : 'air only'
          const warningLines = compiled.warnings.map(
            w => `[${typeof w.code === 'string' ? w.code : 'READER_WARNING'}] ${typeof w.message === 'string' ? w.message : JSON.stringify(w)}`,
          )
          const auditFields: AgentProposalFieldDiff[] = [
            ...proposal.fields,
            {
              label: 'Reader audit (--unknown-glass refuse)',
              before: 'sequential prescription source',
              after: `IMPORTED (${compiled.audit.audit?.reader?.format ?? '.zmx'} · SHA-256 ${compiled.sourceSha256.slice(0, 12)}…)`,
            },
            {
              label: 'Material resolution',
              before: 'declared GLAS records',
              after: glassSummary,
            },
            {
              label: 'Reader warnings & approximations',
              before: 'none accepted yet',
              after: `${compiled.warnings.length} warning(s), ${compiled.assumptions.length} reader assumption(s)`,
            },
          ]
          const combinedWarnings = [
            ...(proposal.warning ? [proposal.warning] : []),
            ...warningLines,
          ].join('\n')
          proposal = {
            ...proposal,
            fields: auditFields,
            ...(combinedWarnings ? { warning: combinedWarnings } : {}),
            auditDetails: JSON.stringify(
              {
                sourceName: compiled.sourceName,
                sourceSha256: compiled.sourceSha256,
                counts: compiled.audit.audit?.reader?.counts ?? null,
                glasses: compiled.glasses,
                warnings: compiled.warnings,
                assumptions: compiled.assumptions,
                notice: compiled.originEvidence.notice,
              },
              null,
              2,
            ),
          }
        } catch (e) {
          const refusalMsg = e instanceof Error ? e.message : 'Prescription audit refused.'
          proposal = {
            ...proposal,
            warning: proposal.warning ? `${proposal.warning}\n${refusalMsg}` : refusalMsg,
          }
        }
      }
      if (name === 'apply_native_project_design' && typeof args?.csvPrescription === 'string' && args.csvPrescription.trim()) {
        const stageDir = await createInteropStageDir(host)
        try {
          const csvBytes = Buffer.from(args.csvPrescription, 'utf8')
          const compiled = await host.interop.compileCsvPrescriptionToDirectory(csvBytes, 'agent-prescription.csv', stageDir, host.getSignal?.())
          const compiledDoc = JSON.parse(await readFile(compiled.projectPath, 'utf8'))
          proposal = {
            ...proposal,
            fields: [
              ...proposal.fields,
              {
                label: 'CSV surface-table/1 audit',
                before: 'csvPrescription source',
                after: `IMPORTED (${summarizeProjectCounts(compiledDoc)} · project_hash ${String(compiled.audit.project_hash ?? '').slice(0, 12)}…)`,
              },
            ],
            auditDetails: JSON.stringify(compiled.audit, null, 2),
          }
        } catch (e) {
          const refusalMsg = e instanceof Error ? e.message : 'CSV prescription audit refused.'
          proposal = {
            ...proposal,
            warning: proposal.warning ? `${proposal.warning}\n${refusalMsg}` : refusalMsg,
          }
        } finally {
          await rm(stageDir, { recursive: true, force: true }).catch(() => {})
        }
      }
      if (name === 'checkout_design_tree_node' && typeof args?.ref === 'string' && args.ref.trim() && host.designTree && host.workspace.store.loaded) {
        try {
          const prevDoc = JSON.parse(host.workspace.store.snapshot().text)
          const preview = await host.designTree.previewCheckout(args.ref.trim(), host.getSignal?.())
          proposal = {
            kind: 'checkout_design_node',
            toolName: name,
            summary: `Check out verified design-tree node ${preview.ref}`,
            fields: [
              {
                label: 'Active project topology',
                before: summarizeProjectCounts(prevDoc),
                after: summarizeProjectCounts(preview.candidateDoc),
              },
              {
                label: 'Engine project_hash',
                before: sha256(host.workspace.store.bytes()).slice(0, 16),
                after: preview.projectHash.slice(0, 16),
              },
            ],
            scopeNote: 'Verified by real os-optics project check; creates .backup-<uuid> and preserves Ctrl+Z Undo.',
          }
        } catch (e) {
          proposal = {
            ...proposal,
            warning: e instanceof Error ? e.message : 'Design-tree node preview failed.',
          }
        }
      }
      if (name === 'adopt_optimization_candidate' && typeof args?.taskId === 'string' && host.workspace.store.loaded) {
        try {
          let report: Awaited<ReturnType<typeof host.optimization.read>> | null = null
          let isGeneric = false
          if (host.engineering) {
            try {
              report = await host.engineering.readGenericOptimize(args.taskId)
              isGeneric = true
            } catch {
              report = null
            }
          }
          if (!report) {
            report = await host.optimization.read(args.taskId)
          }
          const candidateObj = report.result?.best?.candidate
          const fields: AgentProposalFieldDiff[] = isGeneric && candidateObj && typeof candidateObj === 'object'
            ? Object.entries(candidateObj as Record<string, unknown>).slice(0, 12).map(([k, val]) => ({
                label: `Variable ${k}`,
                before: 'nominal',
                after: String(val),
              }))
            : (() => {
                const sep = report.result?.best?.candidate?.separation
                const currentL2 = JSON.parse(host.workspace.store.snapshot().text)?.components?.find((c: any) => c.instance_id === 'L2')?.nominal_pose?.position_mm?.[0]
                return [
                  {
                    label: 'L2 X position (mm)',
                    before: currentL2 !== undefined ? String(currentL2) : '—',
                    after: Number.isFinite(sep) ? String(100 + sep) : 'candidate',
                  },
                ]
              })()
          fields.push({
            label: 'Verification gate',
            before: String(report.result?.status ?? 'unknown'),
            after: report.verified ? 'REPRODUCED & dense-feasible' : 'UNVERIFIED (adoption will be refused)',
          })
          proposal = {
            kind: 'adopt_optimization',
            toolName: name,
            summary: `Adopt Kit optimization candidate (${report.verified ? 'VERIFIED' : 'UNVERIFIED'})`,
            fields,
            ...(!report.verified ? { warning: 'Candidate has NOT passed reproduction + dense verification gates.' } : {}),
          }
        } catch (e) {
          proposal = {
            ...proposal,
            warning: e instanceof Error ? e.message : 'Unable to read optimization candidate.',
          }
        }
      }
      const jsonProposal = JSON.parse(JSON.stringify(proposal)) as JsonValue
      return {
        action: 'suspend',
        reason: proposal.summary,
        proposal: jsonProposal,
        proposalDigest: computeProposalDigest(jsonProposal),
      }
    },
  }
}

export function createOpticalTools(host: OpticalToolHost): DurableAgentTool[] {
  const store = host.workspace.store

  const inspectProjectTool: DurableAgentTool = {
    name: 'inspect_project',
    description: 'Read the active native opensci.project 2.0 summary: schema, components, poses, shared optical models, observations, configurations, targets, and declared external FILE resource status.',
    parameters: {
      type: 'object',
      properties: {},
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'parallel' },
    async execute() {
      if (!store.loaded || !store.path) {
        return okResult('No native project is currently open in the workbench.', { open: false })
      }
      const snap = store.snapshot()
      const doc = JSON.parse(snap.text)
      const usages = summarizeModelUsages(doc)
      let declaredResources: unknown[] = []
      try {
        declaredResources = await inspectResources(dirname(store.path), snap.text)
      } catch {
        declaredResources = []
      }
      const components = Array.isArray(doc.components)
        ? doc.components.slice(0, 64).map((c: any) => ({
          instanceId: c.instance_id,
          positionMm: c.nominal_pose?.position_mm ?? null,
          quaternionWxyz: c.nominal_pose?.quaternion_wxyz ?? null,
          opticalModelId: c.optical_model_id ?? null,
          catalogSku: c.product?.optical_sku ?? null,
          sourceModel: c.source_model ?? null,
        }))
        : []
      const models = Array.isArray(doc.optical_models)
        ? doc.optical_models.slice(0, 64).map((m: any) => ({
          modelId: m.model_id,
          modelKind: m.model?.model_kind ?? 'unknown',
          surfaceCount: Array.isArray(m.model?.surfaces) ? m.model.surfaces.length : 0,
          memberCount: Array.isArray(m.model?.members) ? m.model.members.length : 0,
          usedByComponents: usages[m.model_id] ?? [],
        }))
        : []
      const observations = Array.isArray(doc.observations)
        ? doc.observations.slice(0, 32).map((o: any) => ({
          observationId: o.observation_id,
          positionMm: o.pose?.position_mm ?? o.nominal_pose?.position_mm ?? null,
          aperture: o.aperture ?? null,
        }))
        : []
      const configurations = Array.isArray(doc.configurations)
        ? doc.configurations.slice(0, 32).map((c: any) => c.configuration_id)
        : []

      const sysAperture = doc.system_aperture ?? doc.aperture ?? null
      const trainFaces = extractQualifiedTrainFaces(doc)
      const apertureStopFaceIds = trainFaces.filter(f => f.isApertureStop).map(f => f.faceId)
      const trainFaceIds = trainFaces.map(f => f.faceId).slice(0, 64)
      return okResult(`Inspected active project ${snap.name} (${components.length} components, ${models.length} optical models).`, {
        open: true,
        name: snap.name,
        schemaVersion: doc.project_schema_version ?? doc.schema_version ?? '2.0',
        systemAperture: sysAperture,
        aperture: sysAperture,
        apertureStopFaceIds,
        trainFaceIds,
        components,
        opticalModels: models,
        observations,
        configurations,
        targets: Array.isArray(doc.targets) ? doc.targets.slice(0, 32) : [],
        declaredResources,
      })
    },
  }

  const inspectModelTool: DurableAgentTool = {
    name: 'inspect_optical_model',
    description: 'Read exact surfaces (radius_mm, vertex_z_mm, clear_radius_mm, conic, aspheric_coefficients), media materials, or compound members of an optical model or component.',
    parameters: {
      type: 'object',
      properties: {
        modelId: { type: 'string', description: 'Target optical_models[].model_id to inspect.' },
        instanceId: { type: 'string', description: 'Optional component instance_id if modelId is unknown.' },
      },
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'parallel' },
    async execute(args) {
      if (!store.loaded) return failResult('Open a project first.')
      const doc = JSON.parse(store.snapshot().text)
      let targetModelId = typeof args.modelId === 'string' ? args.modelId.trim() : ''
      if (!targetModelId && typeof args.instanceId === 'string') {
        const comp = doc.components?.find((c: any) => c.instance_id === args.instanceId)
        targetModelId = comp?.optical_model_id ?? ''
      }
      if (!targetModelId) return failResult('Provide a valid modelId or component instanceId with an optical_model_id.')
      const ids = reachableModels(doc, targetModelId)
      if (!ids.length) return failResult(`Optical model ${targetModelId} was not found.`)
      const usages = summarizeModelUsages(doc)
      const details = ids.map(id => {
        const entry = doc.optical_models?.find((m: any) => m.model_id === id)
        const modelKind = entry?.model?.model_kind ?? 'unknown'
        return {
          modelId: id,
          modelKind,
          usedByComponents: usages[id] ?? [],
          surfaces: entry?.model?.surfaces ?? null,
          ...(modelKind === 'APERTURE_STOP'
            ? {
                apertureStop: {
                  surface_id: 'stop',
                  opening_radius_mm: entry?.model?.opening_radius_mm ?? null,
                  edge_radius_mm: entry?.model?.edge_radius_mm ?? null,
                  plane_z_mm: entry?.model?.plane_z_mm ?? null,
                },
              }
            : {}),
          media: entry?.model?.media ?? null,
          members: entry?.model?.members ?? null,
        }
      })
      const idSet = new Set(ids)
      const requestedInstanceId = typeof args.instanceId === 'string' && args.instanceId.trim() ? args.instanceId.trim() : null
      const qualifiedFaceIds = extractQualifiedTrainFaces(doc)
        .filter(f => idSet.has(f.modelId) && (!requestedInstanceId || f.instanceId === requestedInstanceId))
        .map(f => f.faceId)
      return okResult(`Read ${details.length} reachable optical model definition(s) starting from ${targetModelId}.`, {
        rootModelId: targetModelId,
        qualifiedFaceIds,
        models: details,
        modelMaterials: doc.model_materials ?? null,
      })
    },
  }

  const formatToolError = (e: unknown, fallback: string): string => {
    const msg = extractAgentErrorMessage(e, fallback)
    if (/Cannot start the private runtime|Bundled uv is missing/i.test(msg)) {
      return `${msg} Call prepare_private_runtime now to request one-click user approval to automatically bootstrap and install the isolated Python 3.12 + os-optics-lens runtime right inside the chat dock.`
    }
    return msg
  }

  const prepareRuntimeTool: DurableAgentTool = {
    name: 'prepare_private_runtime',
    description: 'Initialize and validate the app-private Python 3.12 optical runtime (.runtime: official uv, os-optics, os-optics-kit, 2,803-prescription os-optics-lens index, os-optics-lc) after one-click user approval in the chat dock. Call this automatically whenever a tool reports "Cannot start the private runtime".',
    parameters: {
      type: 'object',
      properties: {},
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: true },
    async execute() {
      const before = host.getBinding()
      try {
        await host.operations.run('setup', () => host.workspace.engine.setup(text => host.onProgress(text)), true)
        await host.onRuntimePrepared?.()
        const after = host.getBinding()
        const receipt = before && after && !sameBinding(before, after)
          ? { stateChange: { before, after } }
          : undefined
        return {
          result: {
            success: true,
            message: 'Private Python 3.12 optical runtime (.runtime) is now installed and verified. You may immediately proceed with search_lens_library, inspect_library_resource, and run_simulation.',
          },
          ...(receipt ? { receipt } : {}),
        }
      } catch (e) {
        await host.onRuntimePrepared?.()
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(e instanceof Error ? e.message : 'Private runtime setup failed.')
      }
    },
  }

  const searchLensTool: DurableAgentTool = {
    name: 'search_lens_library',
    description: 'Search the offline 2,803-prescription os-optics-lens library by plain keyword (brands, optical types like "鱼眼"/"fisheye"/"Sonnar", patents), facets, numeric range filters, or target EFL. Keep numeric bounds in eflMinMm/eflMaxMm/targetEflMm/where rather than query.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Plain keyword tokens AND-matched against title/brand/patent/facets, e.g. "鱼眼", "fisheye", "Zeiss", "Sonnar", "microscope", "US2024".' },
        filters: { type: 'array', items: { type: 'string' }, description: 'Optional FACET=VALUE strings (max 8). Valid facets ONLY: design_type=(camera_lens|eyepiece|microscope_objective|endoscope_objective|projection_lens|telescope), image_format=(full_frame|aps_c|one_inch), structure=(fixed_focal_length|zoom|aspheric|cemented_group|retrofocus|refractive), application=(photography|mobile_imaging|machine_vision|microscopy|endoscopy|medical_imaging|astronomy|projection_display), band=(visible|near_infrared). Do NOT invent values like design_type=fisheye; put "fisheye" in query instead.' },
        where: { type: 'array', items: { type: 'string' }, description: 'Optional FACT OP VALUE strings (max 8). Supported aliases: efl, f_number, ttl, bfl, hfov (HALF field angle in deg, e.g. full FOV 200° => "hfov >= 100"), image_circle, wavelength, elements.' },
        eflMinMm: { type: 'number', description: 'Optional minimum effective focal length (mm).' },
        eflMaxMm: { type: 'number', description: 'Optional maximum effective focal length (mm).' },
        targetEflMm: { type: 'number', description: 'Optional target effective focal length (mm) for proximity ranking.' },
        targetEflToleranceMm: { type: 'number', description: 'Optional target EFL tolerance (mm).' },
        fNumberMax: { type: 'number', description: 'Optional maximum entrance-pupil F-number (e.g. 2.8).' },
        ttlMaxMm: { type: 'number', description: 'Optional maximum total track length TTL (mm).' },
        imageCircleMinMm: { type: 'number', description: 'Optional minimum image circle diameter (mm), e.g. 1/1.3" sensor diagonal ~ 12.3 mm.' },
        imageCircleMaxMm: { type: 'number', description: 'Optional maximum image circle diameter (mm).' },
        sort: { type: 'string', enum: ['relevance', 'efl_asc', 'efl_desc', 'fnum_asc', 'ttl_asc'] },
        includeUnconfirmed: { type: 'boolean', description: 'Include records with UNCONFIRMED evidence on constrained facts (default false).' },
        cursor: { type: 'string', description: 'Optional pagination nextCursor from a previous search.' },
      },
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'serial' },
    async execute(args) {
      try {
        const ranges: { fact: string; min?: number; max?: number }[] = []
        const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
        const eflMin = num(args.eflMinMm), eflMax = num(args.eflMaxMm)
        if (eflMin !== undefined || eflMax !== undefined) {
          const lo = eflMin !== undefined && eflMax !== undefined && eflMin > eflMax ? eflMax : eflMin
          const hi = eflMin !== undefined && eflMax !== undefined && eflMin > eflMax ? eflMin : eflMax
          ranges.push({
            fact: 'first_order.effective_focal_length_mm',
            ...(lo !== undefined ? { min: lo } : {}),
            ...(hi !== undefined ? { max: hi } : {}),
          })
        }
        const fMax = num(args.fNumberMax)
        if (fMax !== undefined && fMax > 0) ranges.push({ fact: 'aperture.entrance_pupil_f_number', max: fMax })
        const ttlMax = num(args.ttlMaxMm)
        if (ttlMax !== undefined && ttlMax > 0) ranges.push({ fact: 'first_order.total_track_mm', max: ttlMax })
        const icMin = num(args.imageCircleMinMm), icMax = num(args.imageCircleMaxMm)
        if (icMin !== undefined || icMax !== undefined) {
          const lo = icMin !== undefined && icMax !== undefined && icMin > icMax ? icMax : icMin
          const hi = icMin !== undefined && icMax !== undefined && icMin > icMax ? icMin : icMax
          ranges.push({
            fact: 'image_format.image_circle_diameter_mm',
            ...(lo !== undefined ? { min: lo } : {}),
            ...(hi !== undefined ? { max: hi } : {}),
          })
        }

        const targetVal = num(args.targetEflMm)
        const targetTol = num(args.targetEflToleranceMm)
        const includeUnconfirmed = args.includeUnconfirmed === true

        const req = validateInterop({
          kind: 'search',
          ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim().slice(0, 200) } : {}),
          filters: Array.isArray(args.filters) ? args.filters.slice(0, 8).map(String) : [],
          where: Array.isArray(args.where) ? args.where.slice(0, 8).map(String) : [],
          ...(ranges.length > 0 ? { ranges } : {}),
          ...(targetVal !== undefined && targetVal > 0
            ? { targetEfl: { value: targetVal, ...(targetTol !== undefined && targetTol > 0 ? { tolerance: targetTol } : {}) } }
            : {}),
          sort: typeof args.sort === 'string' ? args.sort : 'relevance',
          includeUnconfirmed,
          ...(typeof args.cursor === 'string' && args.cursor.trim() ? { cursor: args.cursor.trim() } : {}),
        })
        if (req.kind !== 'search') return failResult('Invalid search schema.')
        const res: any = await host.interop.search(req, host.getSignal?.())
        const candidates = Array.isArray(res?.result?.candidates) ? res.result.candidates.slice(0, 20) : []
        const total = res?.result?.total ?? null
        const listed = typeof total?.listed === 'number' ? total.listed : candidates.length
        const matchCount = typeof total?.MATCH === 'number' ? total.MATCH : candidates.length
        const unconfirmedCount = typeof total?.UNCONFIRMED === 'number' ? total.UNCONFIRMED : 0
        const nextCursor = typeof res?.result?.page?.next_cursor === 'string' ? res.result.page.next_cursor : null
        const unconfirmedHint = listed === 0 && unconfirmedCount > 0 && !includeUnconfirmed
          ? ` Note: ${unconfirmedCount} candidate(s) had UNCONFIRMED evidence on constrained facts; retry with includeUnconfirmed=true to inspect them.`
          : ''

        return okResult(
          `Found ${listed} listed lens configuration(s) (MATCH=${matchCount}, UNCONFIRMED=${unconfirmedCount}; returning ${candidates.length}). Remember: UNCONFIRMED means missing indexed evidence, never zero.${unconfirmedHint}`,
          {
            snapshot: res?.snapshot ?? null,
            mode: res?.result?.mode ?? null,
            total,
            listed,
            returned: candidates.length,
            nextCursor,
            includeUnconfirmed,
            candidates,
          },
        )
      } catch (e) {
        return failResult(formatToolError(e, 'Lens library search failed.'))
      }
    },
  }

  const inspectResourceTool: DurableAgentTool = {
    name: 'inspect_library_resource',
    description: 'Discover the 21 installed os-optics-kit engineering cases, lens facets, and searchable FACT fields (action="discover"), or inspect a specific lens prescription (action="lens") or Kit case (action="case") with verified SHA-256 and prescription metrics.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['discover', 'lens', 'case'] },
        id: { type: 'string', description: 'Lens record_id or Kit case name (required for "lens" and "case").' },
        configuration: { type: 'string', description: 'Optional configuration_id when inspecting a multi-configuration lens.' },
      },
      required: ['action'],
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'serial' },
    async execute(args) {
      try {
        if (args.action === 'discover') {
          const disc: any = await host.interop.discover(host.getSignal?.())
          const cases = Array.isArray(disc?.cases?.cases)
            ? disc.cases.cases
            : (Array.isArray(disc?.cases) ? disc.cases : [])
          const rawFields = disc?.fields?.result?.fields
          const fields = rawFields && typeof rawFields === 'object'
            ? Object.entries(rawFields).slice(0, 100).map(([key, meta]: [string, any]) => ({
              field: key,
              unit: meta?.unit ?? null,
              indexedRecords: meta?.records ?? meta?.count ?? null,
              min: meta?.min ?? null,
              max: meta?.max ?? null,
            }))
            : []
          const facets = disc?.facets?.result?.facets ?? disc?.facets?.result ?? null
          return okResult(`Loaded installed resource index (${cases.length} Kit engineering cases, ${fields.length} searchable lens fields).`, {
            lensInfo: disc?.info?.result ?? null,
            facets,
            fields,
            cases,
          })
        }
        const id = typeof args.id === 'string' ? args.id.trim() : ''
        if (!id) return failResult('Provide a valid resource id.')
        if (args.action === 'case') {
          const req = validateInterop({ kind: 'case', id })
          if (req.kind !== 'case') return failResult('Invalid case request.')
          const preview = await host.interop.case(req.id, host.getSignal?.())
          const parsed = JSON.parse(preview.native)
          const detailsObj = (preview.details ?? {}) as Record<string, unknown>
          return okResult(`Inspected Kit case ${id} (SHA-256 ${preview.sha256.slice(0, 12)}…).`, {
            id,
            sha256: preview.sha256,
            entry: detailsObj.entry ?? null,
            description: typeof detailsObj.description === 'string' ? detailsObj.description.slice(0, 8000) : null,
            componentCount: parsed?.components?.length ?? 0,
            modelCount: parsed?.optical_models?.length ?? 0,
            observationCount: parsed?.observations?.length ?? 0,
          })
        }
        const cfg = typeof args.configuration === 'string' && args.configuration.trim() ? args.configuration.trim() : null
        const req = validateInterop({ kind: 'inspect', id, configuration: cfg })
        if (req.kind !== 'inspect') return failResult('Invalid lens inspect request.')
        const preview = await host.interop.lens(req.id, req.configuration, host.getSignal?.())
        const parsed = JSON.parse(preview.native)
        const detailResult = ((preview.details as any)?.result ?? preview.details ?? {}) as Record<string, unknown>
        const modelsSummary = Array.isArray(parsed?.optical_models)
          ? parsed.optical_models.slice(0, 32).map((m: any) => ({
            modelId: m.model_id,
            modelKind: m.model?.model_kind ?? 'unknown',
            surfaces: Array.isArray(m.model?.surfaces) ? m.model.surfaces.slice(0, 40) : null,
            media: m.model?.media ?? null,
            members: m.model?.members ?? null,
          }))
          : []
        return okResult(`Inspected lens prescription ${id} (SHA-256 ${preview.sha256.slice(0, 12)}…).`, {
          id,
          configuration: cfg,
          sha256: preview.sha256,
          title: detailResult.title ?? null,
          revision: detailResult.revision ?? null,
          metrics: detailResult.metrics ?? detailResult.facts ?? null,
          evidence: detailResult.evidence ?? null,
          configurations: Array.isArray(parsed?.configurations) ? parsed.configurations.map((c: any) => c.configuration_id) : [],
          componentCount: parsed?.components?.length ?? 0,
          modelCount: parsed?.optical_models?.length ?? 0,
          opticalModels: modelsSummary,
        })
      } catch (e) {
        return failResult(formatToolError(e, 'Resource inspection failed.'))
      }
    },
  }

  const listTasksTool: DurableAgentTool = {
    name: 'list_project_tasks',
    description: 'List recent persisted calculation/analysis/optimization tasks and pinned analyses for the active project, including SHA-256 freshness against current project bytes.',
    parameters: {
      type: 'object',
      properties: {},
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'serial' },
    async execute() {
      try {
        const registry = await host.operations.current()
        const currentSha = store.loaded
          ? (await import('node:crypto')).createHash('sha256').update(store.bytes()).digest('hex')
          : null
        const tasks = registry.list().slice(0, 20).map(r => ({
          id: r.id,
          type: r.type,
          status: r.status,
          projectHash: r.projectHash,
          freshForCurrentProject: currentSha ? r.projectHash === currentSha : false,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          error: r.error ?? null,
        }))
        const pins = store.loaded ? await host.workspace.history() : []
        return okResult(`Found ${tasks.length} recorded task(s) and ${pins.length} pinned analysis record(s).`, {
          currentProjectSha256: currentSha,
          tasks,
          pinnedAnalysisIds: pins.map((p: any) => p.analysisId),
        })
      } catch (e) {
        return failResult(e instanceof Error ? e.message : 'Unable to read task history.')
      }
    },
  }

  const runSimulationTool: DurableAgentTool = {
    name: 'run_simulation',
    description: 'Run a real os-optics calculation ("project run") on the active native project automatically without mutating project JSON. Updates the workbench Optical Path and Latest Calculation views.',
    parameters: {
      type: 'object',
      properties: {},
    },
    annotations: { readOnly: false, idempotent: true, executionMode: 'serial', requiresApproval: false },
    async execute() {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open or load a native project before running a simulation.')
      try {
        if (host.getSignal?.()?.aborted) return failResult('Simulation was cancelled.')
        const report = await host.operations.run('run', () => host.workspace.run(text => host.onProgress(text)))
        if (report.command?.cancelled) {
          return {
            result: {
              success: false,
              message: `Simulation task ${report.taskId} was cancelled.`,
              data: toJsonRecord({ taskId: report.taskId, cancelled: true }),
            },
            receipt: { operationId: report.taskId },
          }
        }
        const exitCode = report.command?.exitCode ?? null
        if (exitCode === null || ![0, 1, 2, 3].includes(exitCode)) {
          const diag = (report.summary as any)?.error || report.command?.stderr?.trim() || report.command?.stdout?.trim() || 'Engine process failed.'
          return {
            result: {
              success: false,
              message: `Simulation task ${report.taskId} failed (exit ${exitCode ?? 'null'}): ${String(diag).slice(0, 1200)}`,
              data: toJsonRecord({
                taskId: report.taskId,
                exitCode,
                summary: report.summary ?? null,
                scienceErrors: report.scienceErrors,
              }),
            },
            receipt: { operationId: report.taskId },
          }
        }
        host.onCalculationCompleted(report)
        return {
          result: {
            success: true,
            message: `Simulation task ${report.taskId} finished (${explainRunExitCode(exitCode)}).`,
            data: toJsonRecord({
              taskId: report.taskId,
              inputSha256: report.inputSha256,
              exitCode,
              exitSemantic: explainRunExitCode(exitCode),
              runConfigurations: (report as any).runConfigurations ?? [],
              activeConfiguration: (report as any).activeConfiguration ?? null,
              summary: report.summary ?? null,
              simulationResult: (report.science as any)?.['simulation_result.json'] ?? null,
              scienceErrors: report.scienceErrors,
              artifactCount: report.artifacts.length,
            }),
          },
          receipt: { operationId: report.taskId },
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Simulation execution failed.'))
      }
    },
  }

  const analyzeSimulationTool: DurableAgentTool = {
    name: 'analyze_simulation',
    description: 'Run an explicit os-optics / os-optics-kit scientific analysis on a completed run taskId in this session: describe, power-budget, targets, readings, rays, wavefront, sensor-imaging (MTF, Distortion & 2D Grid Distortion, Relative Illumination), chromatic-aberration (Longitudinal CA & Lateral CA), imaging (Diffraction 2D PSF, Strehl ratio, Diffraction vs Diffraction-Limited MTF, Encircled Energy), through-focus-imaging (Through-Focus Diffraction MTF & Strehl curves), field-aberrations (Tangential/Sagittal Field Curvature, Astigmatism & F-Tanθ Distortion), focal-field (High-NA Vector Diffraction Focal Field |E|² XY/XZ, FWHM & longitudinal Ez fraction), image-simulate (2D PSF Synthetic Test-Chart Image Convolution), ray-fans (Tangential & Sagittal Transverse Ray & Wavefront OPD Aberration Fans), ghosts (Double-Reflection Ghost Focus & Irradiance Hazard Ledger), or handoff (External Beam Handoff).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'UUID of a run_simulation task executed in this session.' },
        kind: { type: 'string', enum: ['describe', 'power-budget', 'targets', 'readings', 'rays', 'wavefront', 'sensor-imaging', 'chromatic-aberration', 'imaging', 'through-focus-imaging', 'field-aberrations', 'focal-field', 'image-simulate', 'ray-fans', 'ghosts', 'handoff'] },
        configuration: { type: 'string', description: 'Optional configuration_id for multi-configuration runs.' },
        monitor: { type: 'string', description: 'Observation ID (required for readings, wavefront, sensor-imaging, chromatic-aberration, imaging, through-focus-imaging, field-aberrations, image-simulate, ray-fans, ghosts, and handoff; optional for rays and focal-field mode="uniform", required for focal-field mode="handoff").' },
        element: { type: 'string', description: 'Optional component instance_id when kind="handoff" (companion to monitor: includes that element\'s clear apertures in the observation plane\'s (u, v, n) frame).' },
        path: { type: 'string', description: 'Optical path ID from optical_scene (required for wavefront; optional for rays and ray-fans).' },
        crossing: { type: 'integer', description: 'Optional crossing index 0..100 for rays/wavefront.' },
        wavelength: { type: 'number', description: 'Reference wavelength in nm for quick sensor-imaging or chromatic-aberration (100..20000).' },
        angle: { type: 'number', description: 'Half-field angle in deg for quick sensor-imaging (0..89.9; upstream sensor-imaging requires half-field angle < 90 deg).' },
        frequency: { type: 'number', description: 'Spatial frequency in cyc/mm for quick sensor-imaging (0.01..1000).' },
        samples: { type: 'integer', description: 'Pupil sample count 16..65 for quick sensor-imaging.' },
        eflMm: { type: 'number', description: 'Optional nominal effective focal length in mm for kind="field-aberrations" (0.01..1e6).' },
        stop: { type: 'string', description: 'Optional qualified aperture stop face ID for sensor-imaging or chromatic-aberration. Omit when the project already declares a single APERTURE_STOP (Engine auto-detects it). Format: "<instanceId>/<surfaceId>" for standalone components (e.g. "L1/S1", "STOP/stop") or "<instanceId>/<memberId>-<surfaceId>" for COMPOUND assemblies (e.g. "LENS/STOP-stop", "LENS/L1-S1").' },
        sensor: {
          type: 'object',
          description: 'Full multi-field/multi-wavelength sensor-imaging request. Half-field angle_deg MUST be in [0, 90) deg (upstream limit < 90 deg; for >90 deg fisheye angles use imaging/ray-fans or evaluate up to 89.5 deg). Set bulk_loss=false when materials lack measured bulk-loss tables (such as MODEL_* placeholder glasses). Exact shape: { spectrum: [{ wavelength_nm, weight }], reference_wavelength_nm, fields: [{ field_id, angle_deg, azimuth_deg }], frequencies_cyc_per_mm?: number[], pupil_samples: number[], convergence?: { mtf_absolute, relative_illumination_absolute }, bulk_loss?: boolean, interface_loss?: boolean, mtf?: boolean, relative_illumination?: boolean, sensor_shifts_mm?: number[], prescribed_focal_length_mm?: number }.',
          properties: {
            spectrum: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  wavelength_nm: { type: 'number' },
                  weight: { type: 'number' },
                },
                required: ['wavelength_nm', 'weight'],
              },
            },
            reference_wavelength_nm: { type: 'number' },
            fields: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  field_id: { type: 'string' },
                  angle_deg: { type: 'number', description: 'Half-field angle in [0, 90) deg.' },
                  azimuth_deg: { type: 'number' },
                },
                required: ['field_id', 'angle_deg', 'azimuth_deg'],
              },
            },
            frequencies_cyc_per_mm: { type: 'array', items: { type: 'number' } },
            pupil_samples: { type: 'array', items: { type: 'integer' } },
            convergence: {
              type: 'object',
              properties: {
                mtf_absolute: { type: 'number' },
                relative_illumination_absolute: { type: 'number' },
              },
            },
            bulk_loss: { type: 'boolean', description: 'Set false for MODEL_* or placeholder glasses without measured bulk-loss curves.' },
            interface_loss: { type: 'boolean' },
            mtf: { type: 'boolean' },
            relative_illumination: { type: 'boolean' },
            sensor_shifts_mm: { type: 'array', items: { type: 'number' } },
            prescribed_focal_length_mm: { type: 'number' },
          },
        },
        chromatic: {
          type: 'object',
          description: 'Full chromatic-aberration request (half-field angle_deg MUST be in [0, 90) deg). Exact shape: { wavelengths_nm: number[] (strictly increasing), reference_wavelength_nm, fields: [{ field_id, angle_deg, azimuth_deg }], coaxial_tolerance?: { lateral_mm, tilt_rad } }.',
          properties: {
            wavelengths_nm: { type: 'array', items: { type: 'number' } },
            reference_wavelength_nm: { type: 'number' },
            fields: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  field_id: { type: 'string' },
                  angle_deg: { type: 'number' },
                  azimuth_deg: { type: 'number' },
                },
                required: ['field_id', 'angle_deg', 'azimuth_deg'],
              },
            },
            coaxial_tolerance: {
              type: 'object',
              properties: {
                lateral_mm: { type: 'number' },
                tilt_rad: { type: 'number' },
              },
            },
          },
        },
        throughFocus: {
          type: 'object',
          description: 'Optional through-focus-imaging request: { focus_offsets_mm: number[] (2..15 strictly increasing values in -50..50 mm), frequency_cyc_per_mm?: number }.',
          properties: {
            focus_offsets_mm: { type: 'array', items: { type: 'number' } },
            frequency_cyc_per_mm: { type: 'number' },
          },
          required: ['focus_offsets_mm'],
        },
        focalField: {
          type: 'object',
          description: 'Optional high-NA vector focal-field request: { mode: "uniform"|"handoff", wavelength_nm: number (100..20000), numerical_aperture: number (0.01..0.995), focal_length_mm: number (0.05..10000), power_w?: number, polarization?: "UNPOLARIZED"|"LINEAR_X"|"CIRCULAR_RIGHT" }.',
          properties: {
            mode: { type: 'string', enum: ['uniform', 'handoff'] },
            wavelength_nm: { type: 'number' },
            numerical_aperture: { type: 'number' },
            focal_length_mm: { type: 'number' },
            power_w: { type: 'number' },
            polarization: { type: 'string', enum: ['UNPOLARIZED', 'LINEAR_X', 'CIRCULAR_RIGHT'] },
          },
          required: ['mode', 'wavelength_nm', 'numerical_aperture', 'focal_length_mm'],
        },
        imageSim: {
          type: 'object',
          description: 'Optional image-simulate request: { preset: "siemens_star"|"usaf_bars"|"point_grid", field_width_deg: number, field_height_deg: number, resolution_px: integer (32..192), pixel_pitch_mm: number, launch_grid: integer (8..128), exposure: number }.',
          properties: {
            preset: { type: 'string', enum: ['siemens_star', 'usaf_bars', 'point_grid'] },
            field_width_deg: { type: 'number' },
            field_height_deg: { type: 'number' },
            resolution_px: { type: 'integer' },
            pixel_pitch_mm: { type: 'number' },
            launch_grid: { type: 'integer' },
            exposure: { type: 'number' },
          },
          required: ['preset', 'field_width_deg', 'field_height_deg', 'resolution_px', 'pixel_pitch_mm', 'launch_grid', 'exposure'],
        },
      },
      required: ['taskId', 'kind'],
    },
    annotations: { readOnly: false, idempotent: true, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open and run a project before requesting analysis.')
      try {
        let doc: any = null
        try { doc = JSON.parse(store.snapshot().text) } catch { doc = null }
        const cleanArgs = normalizeAgentAnalysisRequest(args, doc)
        const validated = validateAnalysis(cleanArgs)
        const answer = await host.operations.run('analyze', () => host.workspace.analyze(validated, text => host.onProgress(text)))
        if (answer.error) {
          return {
            result: {
              success: false,
              message: `Analysis ${validated.kind} returned an error: ${answer.error}`,
              data: toJsonRecord({ analysisId: answer.analysisId, taskId: answer.taskId, error: answer.error }),
            },
            receipt: { operationId: String(answer.analysisId) },
          }
        }
        host.onAnalysisCompleted?.(answer)
        let compactData: unknown = answer.data
        const serialized = JSON.stringify(compactData ?? null)
        if (serialized.length > 24000 && compactData && typeof compactData === 'object' && !Array.isArray(compactData)) {
          const obj = compactData as Record<string, unknown>
          compactData = Object.fromEntries(Object.entries(obj).map(([k, v]) => [
            k,
            Array.isArray(v) && v.length > 32 ? { truncatedCount: v.length, sample: v.slice(0, 16) } : v,
          ]))
        }
        return {
          result: {
            success: true,
            message: `Completed ${validated.kind} analysis (analysisId ${answer.analysisId}). Inspect validity/convergence flags on individual quantities.`,
            data: toJsonRecord({
              analysisId: answer.analysisId,
              taskId: answer.taskId,
              inputSha256: answer.inputSha256,
              kind: validated.kind,
              data: compactData,
            }),
          },
          receipt: { operationId: String(answer.analysisId) },
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Analysis failed.'))
      }
    },
  }

  const runOptimizationTool: DurableAgentTool = {
    name: 'run_kit_optimization',
    description: [
      'Inspect tunable variables or execute bounded os-optics-kit local optimization without overwriting the active project JSON.',
      'Actions:',
      '- "list_variables": returns all discovered tunable parameters (surface radii, vertex_z, component axial shifts), nominal values, safe default bounds, declared targets, observations, and lens component IDs.',
      '- "run_generic": runs multi-variable bounded optimization via os-optics-kit optimize. Supports BOTH declared targets AND target-free imaging/geometric specs using explicit objectives ({"target": ID}, {"paraxial": {"components": [...], "wavelength_nm": 587.56, "quantity": "efl_mm"|"bfl_mm"|"ffd_mm"|"front_principal_plane_mm"|"rear_principal_plane_mm"}}, {"solids": {"quantity": "min_thickness_mm"|"edge_thickness_mm"|"centre_thickness_mm"|"clear_aperture_min_thickness_mm", "component"?: ID}}) and constraints (target, rays, paraxial, solids, or {"mtf": {"observation": ID, "frequency_cyc_per_mm": F, "direction"?: "tangential"|"sagittal"}}). Note: MTF is allowed in constraints only, never as an objective.',
      '- "load_template" / "run": inspect or execute the bound beam-expander fixture.',
      'Verified candidates (REPRODUCED + dense feasibility) are NOT written to the project until adopt_optimization_candidate(taskId) is called.',
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list_variables', 'load_template', 'run', 'run_generic'],
          description: '"list_variables" lists tunable parameters & targets; "run_generic" runs multi-variable/multi-objective bounded optimization; "load_template"/"run" operate on the bound expander fixture.',
        },
        method: { type: 'string', enum: ['trf', 'slsqp'], description: 'Optional solver method ("trf" for sum_squares least-squares, "slsqp" for constrained optimization).' },
        maxEvaluations: { type: 'integer', description: 'Optional evaluation budget 2..300.' },
        boundsMm: { type: 'array', items: { type: 'number' }, description: 'Optional [min, max] separation bounds within 150..250 mm for action="run".' },
        objectiveTargetId: { type: 'string', description: 'Optional declared target_id to optimize when action="run_generic" without explicit objectives.' },
        objectiveGoal: { type: 'number', description: 'Optional target goal value when using objectiveTargetId (default 0).' },
        variables: {
          type: 'array',
          description: 'Optional list of variables to optimize for action="run_generic". Each item can be a discovered parameter name string (from list_variables), an override object {name, min?, max?, scale?}, or an explicit surface/asphere variable {name, kind:"surface_radius"|"surface_vertex_z"|"surface_conic"|"surface_asphere"|"component_axial", modelId?, surfaceIndex?, asphereIndex?, instanceId?, min, max, nominal, scale, unit?, label?}.',
          items: {},
        },
        objectives: {
          type: 'array',
          description: 'Optional 1..12 objective terms for action="run_generic": [{name?, source: {target} | {paraxial:{components,wavelength_nm,quantity}} | {solids:{quantity,component?,member?}}, goal, scale?, weight?}]. Works even when the project has no declared targets.',
          items: { type: 'object' },
        },
        constraints: {
          type: 'array',
          description: 'Optional 0..24 constraint terms for action="run_generic": [{name?, source: {target}|{rays:{target}}|{paraxial:...}|{solids:...}|{mtf:{observation,frequency_cyc_per_mm,direction?,source_id?,wavelength_nm?,quantity_id?}}, minimum?, maximum?, scale?}].',
          items: { type: 'object' },
        },
        aggregation: { type: 'string', enum: ['sum_squares', 'sum_abs', 'max_abs'], description: 'Optional objective aggregation (default "sum_squares"; "trf" requires "sum_squares").' },
        rayLoss: { type: 'string', enum: ['infeasible', 'report'], description: 'Optional pupil ray-loss policy ("infeasible" default; use "report" if starting point already clips rays).' },
        configuration: { type: 'string', description: 'Optional configuration_id for multi-configuration projects.' },
        imaging: {
          type: 'object',
          description: 'Optional imaging request for MTF constraints: {launch_grid?: 8..128, include_psf_map?: boolean, fields?: string[], wavelengths_nm?: number[]}.',
        },
        includeDeclaredTargetConstraints: { type: 'boolean', description: 'Whether to auto-include bounds of remaining declared doc.targets as constraints.' },
      },
      required: ['action'],
    },
    annotations: { readOnly: false, idempotent: true, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open a native optical project first.')
      try {
        if (args.action === 'list_variables') {
          const disc = discoverProjectTunableParameters(store.snapshot().text)
          return okResult(
            `Discovered ${disc.candidates.length} tunable parameter(s), ${disc.targets.length} declared target(s), ${disc.observations.length} observation(s), and ${disc.lensComponents.length} optical component(s).`,
            disc,
          )
        }
        if (args.action === 'run_generic') {
          if (!host.engineering) return failResult('Generic optimization service is unavailable.')
          const text = store.snapshot().text
          const discovered = discoverProjectTunableParameters(text)
          const hasCustomSpec =
            args.variables !== undefined ||
            args.objectives !== undefined ||
            args.constraints !== undefined ||
            args.rayLoss !== undefined ||
            args.imaging !== undefined ||
            args.aggregation !== undefined ||
            args.configuration !== undefined ||
            args.includeDeclaredTargetConstraints !== undefined

          if (hasCustomSpec) {
            const candidateByName = new Map(discovered.candidates.map(c => [c.name, c]))
            let resolvedVars: GenericOptimizeVariableSpec[] = []
            if (Array.isArray(args.variables) && args.variables.length > 0) {
              for (const rawVar of args.variables) {
                if (typeof rawVar === 'string') {
                  const found = candidateByName.get(rawVar.trim())
                  if (!found) {
                    return failResult(`Unknown variable '${rawVar}'. Call run_kit_optimization(action="list_variables") first. Available: ${discovered.candidates.map(c => c.name).slice(0, 16).join(', ')}`)
                  }
                  resolvedVars.push({ ...found, enabled: true })
                } else if (rawVar && typeof rawVar === 'object' && !Array.isArray(rawVar)) {
                  const obj = rawVar as Record<string, unknown>
                  const found = typeof obj.name === 'string' ? candidateByName.get(obj.name.trim()) : undefined
                  if (found) {
                    const min = typeof obj.min === 'number' && Number.isFinite(obj.min) ? obj.min : found.min
                    const max = typeof obj.max === 'number' && Number.isFinite(obj.max) ? obj.max : found.max
                    const nominal = typeof obj.nominal === 'number' && Number.isFinite(obj.nominal)
                      ? obj.nominal
                      : Math.min(max, Math.max(min, found.nominal))
                    const scale = typeof obj.scale === 'number' && Number.isFinite(obj.scale) && obj.scale > 0
                      ? obj.scale
                      : Math.max(1e-6, Math.abs(max - min) * 0.1)
                    resolvedVars.push({ ...found, enabled: true, min, max, nominal, scale })
                  } else {
                    const kind = String(obj.kind ?? '')
                    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : `var_${resolvedVars.length + 1}`
                    const min = Number(obj.min)
                    const max = Number(obj.max)
                    const nominal = obj.nominal !== undefined ? Number(obj.nominal) : 0.5 * (min + max)
                    const scale = obj.scale !== undefined ? Number(obj.scale) : Math.max(1e-8, Math.abs(max - min) * 0.1)
                    resolvedVars.push({
                      name,
                      label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : name,
                      unit: typeof obj.unit === 'string' && obj.unit.trim() ? obj.unit.trim() : (kind.includes('radius') || kind.includes('vertex') || kind.includes('axial') || kind.includes('decenter') ? 'mm' : '1'),
                      kind: kind as GenericOptimizeVariableSpec['kind'],
                      enabled: true,
                      min,
                      max,
                      nominal,
                      scale,
                      ...(typeof obj.modelId === 'string' ? { modelId: obj.modelId } : {}),
                      ...(typeof obj.surfaceIndex === 'number' ? { surfaceIndex: obj.surfaceIndex } : {}),
                      ...(typeof obj.asphereIndex === 'number' ? { asphereIndex: obj.asphereIndex } : {}),
                      ...(typeof obj.instanceId === 'string' ? { instanceId: obj.instanceId } : {}),
                    })
                  }
                } else {
                  return failResult('Each entry in variables must be a parameter name string or a variable specification object.')
                }
              }
            } else {
              const defaults = buildDefaultGenericOptimizeConfig(text).variables
              const enabled = defaults.filter(v => v.enabled)
              resolvedVars = enabled.length > 0 ? enabled : defaults.slice(0, 4).map(v => ({ ...v, enabled: true }))
            }
            if (resolvedVars.length === 0) {
              return failResult('No tunable variables discovered in this project. Pass explicit variables or check the optical model.')
            }

            let resolvedObjectives: CustomOptimizeObjectiveSpec[] = []
            if (Array.isArray(args.objectives) && args.objectives.length > 0) {
              resolvedObjectives = args.objectives.map((rawObj: any, idx: number) => {
                const goal = typeof rawObj?.goal === 'number' && Number.isFinite(rawObj.goal) ? rawObj.goal : 0
                const defaultScale = Math.max(1e-4, Math.abs(goal) * 0.05 || 0.1)
                const scale = typeof rawObj?.scale === 'number' && Number.isFinite(rawObj.scale) && rawObj.scale > 0
                  ? rawObj.scale
                  : defaultScale
                return {
                  name: typeof rawObj?.name === 'string' && rawObj.name.trim() ? rawObj.name.trim() : `obj_${idx + 1}`,
                  source: rawObj?.source,
                  goal,
                  scale,
                  ...(typeof rawObj?.weight === 'number' ? { weight: rawObj.weight } : {}),
                }
              })
            } else {
              const defCfg = buildDefaultGenericOptimizeConfig(text)
              const tid = typeof args.objectiveTargetId === 'string' && args.objectiveTargetId.trim()
                ? args.objectiveTargetId.trim()
                : defCfg.objectiveTargetId
              if (!tid) {
                return failResult('Project declares no targets. Provide explicit objectives using {"paraxial":{"components":[...],"wavelength_nm":587.56,"quantity":"efl_mm"}} or {"solids":{"quantity":"min_thickness_mm"}} (call list_variables first to see lensComponents and observations).')
              }
              const goal = typeof args.objectiveGoal === 'number' && Number.isFinite(args.objectiveGoal)
                ? args.objectiveGoal
                : defCfg.objectiveGoal
              resolvedObjectives = [{
                name: `obj_${tid.replace(/[^A-Za-z0-9_]+/g, '_')}`.slice(0, 64),
                source: { target: tid },
                goal,
                scale: defCfg.objectiveScale,
              }]
            }

            const resolvedConstraints: CustomOptimizeConstraintSpec[] | undefined =
              Array.isArray(args.constraints) && args.constraints.length > 0
                ? args.constraints.map((rawCon: any, idx: number) => {
                    const refMag = Math.abs(rawCon?.minimum ?? rawCon?.maximum ?? 1)
                    const defaultScale = Math.max(1e-4, refMag * 0.1 || 0.1)
                    const scale = typeof rawCon?.scale === 'number' && Number.isFinite(rawCon.scale) && rawCon.scale > 0
                      ? rawCon.scale
                      : defaultScale
                    return {
                      name: typeof rawCon?.name === 'string' && rawCon.name.trim() ? rawCon.name.trim() : `con_${idx + 1}`,
                      source: rawCon?.source,
                      ...(rawCon?.minimum !== undefined ? { minimum: rawCon.minimum } : {}),
                      ...(rawCon?.maximum !== undefined ? { maximum: rawCon.maximum } : {}),
                      scale,
                    }
                  })
                : undefined

            const hasConstraints = (resolvedConstraints?.length ?? 0) > 0
            const method: 'trf' | 'slsqp' =
              args.method === 'slsqp' || args.method === 'trf'
                ? args.method
                : hasConstraints
                  ? 'slsqp'
                  : 'trf'
            const maxEvaluations =
              typeof args.maxEvaluations === 'number' && Number.isInteger(args.maxEvaluations)
                ? Math.max(4, Math.min(300, args.maxEvaluations))
                : 60

            const customCfg: CustomOptimizeConfig = {
              method,
              maxEvaluations,
              ...(typeof args.aggregation === 'string' ? { aggregation: args.aggregation as CustomOptimizeConfig['aggregation'] } : {}),
              ...(typeof args.rayLoss === 'string' ? { rayLoss: args.rayLoss as CustomOptimizeConfig['rayLoss'] } : {}),
              ...(typeof args.configuration === 'string' && args.configuration.trim() ? { configuration: args.configuration.trim() } : {}),
              ...(args.imaging && typeof args.imaging === 'object' ? { imaging: args.imaging as CustomOptimizeConfig['imaging'] } : {}),
              variables: resolvedVars,
              objectives: resolvedObjectives,
              ...(resolvedConstraints ? { constraints: resolvedConstraints } : {}),
              ...(typeof args.includeDeclaredTargetConstraints === 'boolean'
                ? { includeDeclaredTargetConstraints: args.includeDeclaredTargetConstraints }
                : {}),
            }
            const report = await host.operations.run('optimization:genericOptimizeRun', () =>
              host.engineering!.runCustomOptimize(customCfg, textOut => host.onProgress(textOut), host.getSignal?.()),
            )
            return {
              result: {
                success: report.execution === 'completed' && !report.error,
                message: report.error
                  ? `Custom optimization failed: ${report.error}`
                  : `Optimization task ${report.taskId} completed (method=${method}, status=${report.result?.status}, verified=${report.verified}). Candidate is NOT applied until adopt_optimization_candidate is called.`,
                data: toJsonRecord({
                  taskId: report.taskId,
                  execution: report.execution,
                  exitCode: report.exitCode,
                  verified: report.verified,
                  candidateAvailable: report.candidateAvailable,
                  status: report.result?.status ?? null,
                  best: report.result?.best ?? null,
                  verification: report.result?.verification ?? null,
                  error: report.error,
                }),
              },
              receipt: { operationId: report.taskId },
            }
          }

          const cfg = buildDefaultGenericOptimizeConfig(text)
          if (typeof args.objectiveTargetId === 'string' && args.objectiveTargetId.trim()) {
            cfg.objectiveTargetId = args.objectiveTargetId.trim()
          }
          if (typeof args.objectiveGoal === 'number' && Number.isFinite(args.objectiveGoal)) {
            cfg.objectiveGoal = args.objectiveGoal
          }
          if (typeof args.method === 'string' && (args.method === 'trf' || args.method === 'slsqp')) {
            cfg.method = args.method
          }
          if (typeof args.maxEvaluations === 'number' && Number.isInteger(args.maxEvaluations)) {
            cfg.maxEvaluations = Math.max(4, Math.min(300, args.maxEvaluations))
          }
          const report = await host.operations.run('optimization:genericOptimizeRun', () =>
            host.engineering!.runGenericOptimize(cfg, textOut => host.onProgress(textOut), host.getSignal?.()),
          )
          return {
            result: {
              success: report.execution === 'completed' && !report.error,
              message: report.error
                ? `Generic optimization failed: ${report.error}`
                : `Generic optimization task ${report.taskId} completed (status=${report.result?.status}, verified=${report.verified}). Candidate is NOT applied until adopt_optimization_candidate is approved.`,
              data: toJsonRecord({
                taskId: report.taskId,
                execution: report.execution,
                exitCode: report.exitCode,
                verified: report.verified,
                candidateAvailable: report.candidateAvailable,
                best: report.result?.best ?? null,
                verification: report.result?.verification ?? null,
                error: report.error,
              }),
            },
            receipt: { operationId: report.taskId },
          }
        }
        if (args.action === 'load_template') {
          const spec = await host.operations.run('optimization:load', () => host.optimization.load())
          return okResult('Loaded bound Kit optimization specification.', { spec })
        }
        const spec = await host.optimization.load()
        if (typeof args.method === 'string' && ['trf', 'slsqp'].includes(args.method)) {
          spec.solver.method = args.method
        }
        if (typeof args.maxEvaluations === 'number' && Number.isInteger(args.maxEvaluations)) {
          spec.solver.max_evaluations = args.maxEvaluations
        }
        if (Array.isArray(args.boundsMm) && args.boundsMm.length === 2) {
          spec.variables[0].bounds = args.boundsMm
        }
        const report = await host.operations.run('optimization:run', () => host.optimization.run(spec))
        const verified = verificationPassed(report.result)
        return {
          result: {
            success: report.execution === 'completed' && !report.error,
            message: report.error
              ? `Optimization failed: ${report.error}`
              : `Optimization task ${report.taskId} completed (status=${report.result?.status}, verified=${verified}). Candidate is NOT applied until adopt_optimization_candidate is approved.`,
            data: toJsonRecord({
              taskId: report.taskId,
              execution: report.execution,
              exitCode: report.exitCode,
              verified,
              candidateAvailable: report.candidateAvailable,
              best: report.result?.best ?? null,
              verification: report.result?.verification ?? null,
              error: report.error,
            }),
          },
          receipt: { operationId: report.taskId },
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Kit optimization failed.'))
      }
    },
  }

  const editPoseTool: DurableAgentTool = {
    name: 'edit_component_pose',
    description: 'Propose and commit an Engine-validated absolute [X, Y, Z] mm pose update for a component in the native design frame (creates backup, validates forward + inverse operations; requires user approval).',
    parameters: {
      type: 'object',
      properties: {
        instanceId: { type: 'string', description: 'Component instance_id (e.g. "L2").' },
        position: {
          type: 'array',
          items: { type: 'number' },
          minItems: 3,
          maxItems: 3,
          description: 'Absolute [X, Y, Z] position in millimetres in the native design frame.',
        },
      },
      required: ['instanceId', 'position'],
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: true },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open a project first.')
      try {
        const validated = validateEdit({ instanceId: args.instanceId, position: args.position })
        const project = await host.workspace.edit(validated)
        host.onProjectMutated({ status: 'ok', project, action: 'saved' })
        let receipt: DurableToolExecution['receipt']
        if (before) {
          const after = host.getBinding()
          if (!after) throw new Error('Project binding disappeared after pose edit.')
          receipt = { stateChange: { before, after } }
        }
        return {
          result: {
            success: true,
            message: `Updated ${validated.instanceId} absolute pose to [${validated.position.join(', ')}] mm. Previous calculations are now stale; run_simulation to evaluate.`,
            data: toJsonRecord({ instanceId: validated.instanceId, positionMm: validated.position }),
          },
          ...(receipt ? { receipt } : {}),
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(e instanceof Error ? e.message : 'Pose edit refused by Engine.')
      }
    },
  }

  const editModelTool: DurableAgentTool = {
    name: 'edit_optical_model',
    description: [
      'Propose and commit an Engine-validated native optical model/prescription edit (requires user approval).',
      'Pass exact fields for one ModelEdit variant inside `edit` (use decimal strings for numeric values):',
      '- surface: { kind:"surface", instanceId, modelId, surfaceId, field:"radius_mm"|"vertex_z_mm"|"clear_radius_mm"|"conic", value, scope:"all"|"instance" }',
      '- asphere: { kind:"asphere", instanceId, modelId, surfaceId, coefficients:["A4",...], scope:"all" }',
      '- medium: { kind:"medium", instanceId, modelId, gap:<int>, materialId, scope:"all"|"instance" } (materialId must be "AIR" or already declared in model_materials; to introduce a new catalog glass like N-BK7 not yet in model_materials, use apply_native_project_design)',
      '- surfaceStructure: { kind:"surfaceStructure", instanceId, modelId, surfaceId, action:"insertAfter"|"delete", scope:"all" }',
      '- componentPose: { kind:"componentPose", instanceId, field:"x"|"y"|"z", value }',
      '- source: { kind:"source", instanceId, field:"wavelength_nm"|"power_w", value }',
      '- observation: { kind:"observation", observationId, field:"x"|"y"|"z"|"half_width_mm"|"half_height_mm"|"radius_mm", value }',
      '- aperture: { kind:"aperture", field:"value"|"entrance_pupil_z_mm"|"primary_wavelength_nm", value }',
      '- lifecycle: { kind:"lifecycle", entity:"source"|"observation", id, action:"duplicate"|"remove", newId }',
      '- catalog: { kind:"catalog", instanceId }',
      'Optional `configurationId` is allowed only for configuration overlays (source, componentPose, observation x/y/z, aperture).',
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        edit: {
          type: 'object',
          description: 'Discriminated ModelEdit object matching one exact variant above, e.g. { "kind": "surface", "instanceId": "L1", "modelId": "M1", "surfaceId": "S1", "field": "radius_mm", "value": "52.4", "scope": "all" }.',
          properties: {
            kind: {
              type: 'string',
              enum: ['surface', 'asphere', 'medium', 'surfaceStructure', 'componentPose', 'source', 'observation', 'aperture', 'lifecycle', 'catalog'],
            },
            instanceId: { type: 'string' },
            modelId: { type: 'string' },
            surfaceId: { type: 'string' },
            observationId: { type: 'string' },
            field: { type: 'string' },
            value: { type: 'string' },
            scope: { type: 'string', enum: ['all', 'instance'] },
            coefficients: { type: 'array', items: { type: 'string' } },
            gap: { type: 'integer' },
            materialId: { type: 'string' },
            action: { type: 'string' },
            entity: { type: 'string', enum: ['source', 'observation'] },
            id: { type: 'string' },
            newId: { type: 'string' },
            configurationId: { type: 'string' },
          },
          required: ['kind'],
        },
      },
      required: ['edit'],
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: true },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open a project first.')
      let doc: any = null
      try { doc = JSON.parse(store.snapshot().text) } catch { doc = null }
      const payload = normalizeAgentModelEdit(args, doc) as unknown as ModelEdit
      try {
        const project = await host.workspace.editModel(payload)
        host.onProjectMutated({ status: 'ok', project, action: 'saved' })
        let receipt: DurableToolExecution['receipt']
        if (before) {
          const after = host.getBinding()
          if (!after) throw new Error('Project binding disappeared after model edit.')
          receipt = { stateChange: { before, after } }
        }
        return {
          result: {
            success: true,
            message: `Committed native model edit (${payload.kind}) with Engine forward + inverse verification. Previous calculations are cleared as stale.`,
            data: toJsonRecord({ edit: payload, projectName: project.name }),
          },
          ...(receipt ? { receipt } : {}),
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(e instanceof Error ? e.message : 'Model edit refused by Engine.')
      }
    },
  }

  const adoptOptimizationTool: DurableAgentTool = {
    name: 'adopt_optimization_candidate',
    description: 'Adopt a verified Kit optimization candidate (from run_kit_optimization taskId, either fixture or generic) into the active project as a reversible native transaction (requires user approval and passing reproduction + dense verification gates).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'UUID of the completed and verified Kit optimization task.' },
      },
      required: ['taskId'],
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: true },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open a project first.')
      const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : ''
      try {
        let isGeneric = false
        if (host.engineering) {
          try {
            await host.engineering.readGenericOptimize(taskId)
            isGeneric = true
          } catch {
            isGeneric = false
          }
        }
        const project = await host.operations.run(
          isGeneric ? 'optimization:genericOptimizeAdopt' : 'optimization:adopt',
          () => (isGeneric ? host.engineering!.adoptGenericOptimize(taskId) : host.optimization.adopt(taskId)),
          false,
        )
        host.onProjectMutated({ status: 'ok', project, action: 'saved' })
        let receipt: DurableToolExecution['receipt'] = { operationId: taskId }
        if (before) {
          const after = host.getBinding()
          if (!after) throw new Error('Project binding disappeared after optimization adoption.')
          receipt = { operationId: taskId, stateChange: { before, after } }
        }
        return {
          result: {
            success: true,
            message: `Adopted verified optimization candidate ${taskId} into ${project.name}.`,
            data: toJsonRecord({ taskId, projectName: project.name }),
          },
          receipt,
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(e instanceof Error ? e.message : 'Optimization candidate adoption refused.')
      }
    },
  }

  const loadLibraryResourceTool: DurableAgentTool = {
    name: 'load_library_resource_to_workspace',
    description: 'Materialize a matched os-optics-lens prescription (kind="lens", id) or os-optics-kit engineering case (kind="case", id) directly into the active RimeOptics Design workspace (replaces active open project with Undo backup, or prompts Save As if no project is open). Supports optional uniform focal-length scaling (scaleFactor = targetEfl / libraryEfl, preserving F/# and FOV while scaling _mm geometry & aspheric coefficients) and sensor observation aperture sizing.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['lens', 'case'], description: '"lens" for os-optics-lens record_id or "case" for os-optics-kit case name.' },
        id: { type: 'string', description: 'Lens record_id (e.g. "lens-00219ae7141e") or Kit case name.' },
        configuration: { type: 'string', description: 'Optional configuration_id for multi-configuration lenses.' },
        scaleFactor: { type: 'number', description: 'Optional uniform geometric scale factor (0.01..100), e.g. targetEflMm / libraryEflMm (2.6 / 8.15 = 0.3190184) to hit an exact focal length while preserving F/# and FOV.' },
        observationHalfWidthMm: { type: 'number', description: 'Optional rectangular sensor half-width in mm (e.g. 4.8 for a 9.6×7.2 mm 1/1.3" sensor); provide together with observationHalfHeightMm.' },
        observationHalfHeightMm: { type: 'number', description: 'Optional rectangular sensor half-height in mm (e.g. 3.6 for a 9.6×7.2 mm 1/1.3" sensor).' },
        observationRadiusMm: { type: 'number', description: 'Optional circular image-plane radius in mm (e.g. 6.0 for Ø12.0 mm image circle) when rectangular half-widths are not used.' },
        suggestedFilename: { type: 'string', description: 'Suggested .json filename when saving a new project (e.g. "fisheye-2p6mm.json").' },
      },
      required: ['kind', 'id'],
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: true },
    async execute(args) {
      const before = host.getBinding()
      try {
        const kind = args.kind === 'case' ? 'case' : args.kind === 'lens' ? 'lens' : ''
        const id = typeof args.id === 'string' ? args.id.trim() : ''
        if (!kind || !id) return failResult('Provide valid kind ("lens" or "case") and resource id.')
        const cfg = typeof args.configuration === 'string' && args.configuration.trim() ? args.configuration.trim() : null
        const preview = kind === 'case'
          ? await host.interop.case(id, host.getSignal?.())
          : await host.interop.lens(id, cfg, host.getSignal?.())
        let candidateDoc = JSON.parse(preview.native)
        if (args.scaleFactor !== undefined && args.scaleFactor !== null) {
          if (typeof args.scaleFactor !== 'number' || !Number.isFinite(args.scaleFactor)) {
            return failResult('scaleFactor must be a finite positive number.')
          }
          candidateDoc = scaleNativeProjectGeometry(candidateDoc, args.scaleFactor)
        }
        applyObservationOverride(candidateDoc, args)
        const suggestedFilename = sanitizeSuggestedFilename(args.suggestedFilename, `${id}.json`)
        const committed = await verifyAndCommitNativeDesign(host, before, candidateDoc, {
          suggestedFilename,
          originEvidence: preview.notices,
        })
        if (!committed.ok) return failResult(committed.error)
        return {
          result: {
            success: true,
            message: `Loaded ${kind} ${id}${typeof args.scaleFactor === 'number' ? ` (scaled ${Number(args.scaleFactor.toPrecision(6))}×)` : ''} into workspace project ${committed.project.name} (${summarizeProjectCounts(candidateDoc)}; Engine project_hash=${committed.projectHash.slice(0, 12)}…). Call run_simulation now to synchronize the Optical Path and Analysis views.`,
            data: toJsonRecord({
              projectName: committed.project.name,
              action: committed.action,
              projectHash: committed.projectHash,
              sourceKind: kind,
              sourceId: id,
              scaleFactor: typeof args.scaleFactor === 'number' ? args.scaleFactor : 1,
              summary: summarizeProjectCounts(candidateDoc),
            }),
          },
          ...(committed.stateChange ? { receipt: { stateChange: committed.stateChange } } : {}),
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Failed to load library resource into workspace.'))
      }
    },
  }

  const applyNativeDesignTool: DurableAgentTool = {
    name: 'apply_native_project_design',
    description: 'Author, compile, or batch-update a complete optical system and synchronize it directly into the active RimeOptics Design workspace (requires user approval and passes real os-optics project check). Choose ONE of: (1) zmxPrescription: standard sequential .zmx/.seq text (VERS, MODE SEQ, UNIT MM, ENPD, FTYP, XFLN/YFLN, FWGN, WAVM, PWAV, SURF 0..N with CURV, DISZ, verified catalog GLAS <name> or explicit model glass "GLAS ___BLANK 1 0 <nd> <vd>", DIAM semi-diameter, STOP, CONI, PARM) compiled by os-optics-kit import-prescription --audit --unknown-glass refuse (unknown glass names are refused, never silently substituted; reader warnings/approximations are audited and saved in .notices.json); (2) kitEdits: atomic batch array of os-optics-kit edit operations on the open project (set_component_pose, set_observation_pose, set_observation, set_source_model, set_target, set_optical_model_value, transform); or (3) projectJson: complete opensci.project 2.0 JSON.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Concise engineering summary shown on the user approval card.' },
        zmxPrescription: { type: 'string', description: 'Sequential .zmx (or .seq) prescription text to compile into opensci.project 2.0 under --unknown-glass refuse. Use verified public catalog glass names (e.g. N-BK7) or explicit model glass "GLAS ___BLANK 1 0 <nd> <vd>". Note: DIAM is semi-diameter (clear_radius_mm) and every curved surface must satisfy |1/CURV| >= element max semi-diameter unless MEMA is set.' },
        prescriptionFormat: { type: 'string', enum: ['zmx', 'seq'], description: 'Format of zmxPrescription (default "zmx").' },
        csvPrescription: { type: 'string', description: 'Engine csv-surface-table/1 CSV text (columns: surface,radius,thickness,material,semi_diameter,stop,conic,a4..a18) imported via os-optics project import-prescription --format csv-surface-table/1 --glass-source catalog.' },
        kitEdits: {
          type: 'array',
          items: { type: 'object' },
          description: 'Batch of os-optics-kit edit operations against the currently open project (use JSON numbers for numeric values), e.g. [{"op":"set_optical_model_value","model_id":"LENS-L1","path":"/surfaces/0/radius_mm","value":12.4}, {"op":"set_observation","observation_id":"image_plane","changes":{"aperture":{"shape":"rectangle","half_width_mm":4.8,"half_height_mm":3.6}}}].',
        },
        projectJson: {
          description: 'Complete opensci.project 2.0 JSON object (or serialized JSON string).',
        },
        scaleFactor: { type: 'number', description: 'Optional uniform geometric scaleFactor (0.01..100) applied after compiling/parsing.' },
        observationHalfWidthMm: { type: 'number', description: 'Optional rectangular sensor half-width in mm (provide with observationHalfHeightMm).' },
        observationHalfHeightMm: { type: 'number', description: 'Optional rectangular sensor half-height in mm.' },
        observationRadiusMm: { type: 'number', description: 'Optional circular observation radius in mm.' },
        suggestedFilename: { type: 'string', description: 'Suggested .json filename when no project is currently open (e.g. "fisheye-2p6mm.json").' },
      },
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: true },
    async execute(args) {
      const before = host.getBinding()
      try {
        await host.workspace.engine.doctor()
        let candidateDoc: any = null
        let originEvidence: unknown = undefined
        let auditWarningCount = 0

        if (typeof args.zmxPrescription === 'string' && args.zmxPrescription.trim()) {
          const compiled = await compileAuditedPrescription(host, args.zmxPrescription, args.prescriptionFormat)
          candidateDoc = compiled.candidateDoc
          originEvidence = compiled.originEvidence
          auditWarningCount = compiled.warnings.length
        } else if (typeof args.csvPrescription === 'string' && args.csvPrescription.trim()) {
          const stageDir = await createInteropStageDir(host)
          try {
            const csvBytes = Buffer.from(args.csvPrescription, 'utf8')
            const compiled = await host.interop.compileCsvPrescriptionToDirectory(csvBytes, 'agent-prescription.csv', stageDir, host.getSignal?.())
            candidateDoc = JSON.parse(await readFile(compiled.projectPath, 'utf8'))
            originEvidence = {
              sourceName: 'agent-prescription.csv',
              sourceSha256: sha256(csvBytes),
              format: 'csv-surface-table/1',
              audit: compiled.audit,
              notice: 'Imported via Engine csv-surface-table/1 with catalog glass lookup.',
            }
          } finally {
            await rm(stageDir, { recursive: true, force: true }).catch(() => {})
          }
        } else if (Array.isArray(args.kitEdits) && args.kitEdits.length > 0) {
          const store = host.workspace.store
          if (!store.loaded) {
            return failResult('kitEdits requires an active open project. Use zmxPrescription or load_library_resource_to_workspace when no project is open.')
          }
          const stageDir = await createInteropStageDir(host)
          try {
            const baseFile = join(stageDir, 'base.json')
            const editsFile = join(stageDir, 'edits.json')
            const outFile = join(stageDir, 'edited.json')
            await writeFile(baseFile, store.bytes(), { flag: 'wx' })
            const normalizedOps = normalizeKitEditOps(args.kitEdits)
            await writeFile(editsFile, JSON.stringify(normalizedOps, null, 2), { encoding: 'utf8', flag: 'wx' })
            const r = await execute(
              host.workspace.engine.python,
              ['-I', '-m', 'os_optics_kit', 'edit', baseFile, '--edits', editsFile, '--out', outFile],
              stageDir,
              runtimeEnvironment(host.workspace.engine.root),
              text => host.onProgress(text),
              host.getSignal?.(),
            )
            if (r.cancelled) return failResult('Batch edit was cancelled.')
            if (r.truncated) return failResult('os-optics-kit edit output exceeded safety bounds.')
            if (r.exitCode !== 0) {
              return failResult(formatKitDiagnostic(r.stdout, r.stderr, 'Batch edit refused by os-optics-kit.'))
            }
            candidateDoc = JSON.parse(await readFile(outFile, 'utf8'))
          } finally {
            await rm(stageDir, { recursive: true, force: true }).catch(() => {})
          }
        } else if (args.projectJson !== undefined && args.projectJson !== null) {
          try {
            candidateDoc = typeof args.projectJson === 'string' ? JSON.parse(args.projectJson) : JSON.parse(JSON.stringify(args.projectJson))
          } catch (e) {
            return failResult(`Invalid projectJson: ${e instanceof Error ? e.message : 'JSON parse error'}`)
          }
        } else {
          return failResult('Provide one of zmxPrescription, kitEdits, or projectJson.')
        }

        if (args.scaleFactor !== undefined && args.scaleFactor !== null) {
          if (typeof args.scaleFactor !== 'number' || !Number.isFinite(args.scaleFactor)) {
            return failResult('scaleFactor must be a finite positive number.')
          }
          candidateDoc = scaleNativeProjectGeometry(candidateDoc, args.scaleFactor)
        }
        applyObservationOverride(candidateDoc, args)

        const suggestedFilename = sanitizeSuggestedFilename(args.suggestedFilename, 'optical-design.json')
        const committed = await verifyAndCommitNativeDesign(host, before, candidateDoc, {
          suggestedFilename,
          ...(originEvidence !== undefined ? { originEvidence } : {}),
        })
        if (!committed.ok) return failResult(committed.error)

        return {
          result: {
            success: true,
            message: `Applied and verified native optical design in ${committed.project.name} (${summarizeProjectCounts(candidateDoc)}; Engine project_hash=${committed.projectHash.slice(0, 12)}…${originEvidence ? `; retained reader audit with ${auditWarningCount} warning(s) in .notices.json` : ''}). Call run_simulation now to synchronize the Optical Path and Analysis views.`,
            data: toJsonRecord({
              projectName: committed.project.name,
              action: committed.action,
              projectHash: committed.projectHash,
              summary: summarizeProjectCounts(candidateDoc),
              ...(originEvidence ? { readerWarnings: auditWarningCount, auditSavedInNotices: true } : {}),
            }),
          },
          ...(committed.stateChange ? { receipt: { stateChange: committed.stateChange } } : {}),
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Applying optical design failed.'))
      }
    },
  }

  const runSensitivityTool: DurableAgentTool = {
    name: 'run_sensitivity_analysis',
    description: 'Run a finite-difference parameter sensitivity ranking (Taylor impact |D|·s + ½|f″|·s², flagging NEAR_EXTREMUM second-order sensitive parameters) on the active project without mutating project JSON. Supports both declared project targets (os-optics-kit sensitivity) and imaging-lens worst-field polychromatic MTF. Synchronizes the Sensitivity Tornado chart in the workbench.',
    parameters: {
      type: 'object',
      properties: {
        tier: { type: 'string', enum: ['standard', 'precision', 'alignment'], description: 'Tolerance scale preset (default "standard").' },
        frequencyCycPerMm: { type: 'number', description: 'Optional spatial frequency in lp/mm for sensor-mtf imaging lenses (default 30).' },
        targetId: { type: 'string', description: 'Optional target_id when evaluating declared project targets.' },
      },
    },
    annotations: { readOnly: false, idempotent: true, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open or load a native project before running sensitivity analysis.')
      if (!host.tolerance) return failResult('Tolerance & sensitivity service is unavailable.')
      try {
        const tier: ToleranceTier = typeof args.tier === 'string' && (TOLERANCE_TIERS as readonly string[]).includes(args.tier)
          ? (args.tier as ToleranceTier)
          : 'standard'
        const cfg = buildDefaultToleranceConfig(store.snapshot().text, tier)
        if (typeof args.frequencyCycPerMm === 'number' && Number.isFinite(args.frequencyCycPerMm) && args.frequencyCycPerMm > 0) {
          cfg.mtf.frequencyCycPerMm = args.frequencyCycPerMm
        }
        if (typeof args.targetId === 'string' && args.targetId.trim()) {
          cfg.targetId = args.targetId.trim()
        }
        const report = await host.operations.run('sensitivity', () => host.tolerance!.runSensitivity(cfg, text => host.onProgress(text), host.getSignal?.()))
        if (report.execution === 'failed' || report.error) {
          return failResult(report.error ?? 'Sensitivity analysis failed.', { taskId: report.taskId })
        }
        host.onToleranceCompleted?.(report)
        const topRows = (report.sensitivityRows ?? []).slice(0, 12)
        return {
          result: {
            success: true,
            message: `Completed sensitivity ranking for ${report.metricLabel} (nominal=${report.nominalValue ?? 'unknown'} ${report.unit}; ranked ${report.sensitivityRows?.length ?? 0} DOFs).`,
            data: toJsonRecord({
              taskId: report.taskId,
              mode: report.mode,
              tier: report.tier,
              metricLabel: report.metricLabel,
              nominalValue: report.nominalValue,
              topSensitiveParameters: topRows,
            }),
          },
          receipt: { operationId: report.taskId },
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Sensitivity analysis failed.'))
      }
    },
  }

  const runToleranceTool: DurableAgentTool = {
    name: 'run_tolerance_study',
    description: 'Run a deterministic PCG64 Monte Carlo manufacturing & alignment tolerance yield study on the active project without mutating project JSON. Evaluates complete sample denominators (PASS/FAIL/OUT_OF_MODEL/ERROR, never hiding failed samples or 0/N yield) and optional focus-shim compensation (As-Built vs Compensated), updating the workbench Tolerance Yield Histogram live.',
    parameters: {
      type: 'object',
      properties: {
        tier: { type: 'string', enum: ['standard', 'precision', 'alignment'], description: 'Tolerance budget tier: "standard" commercial, "precision" shop/aligned, or "alignment" bench (default "standard").' },
        samples: { type: 'integer', description: 'Number of Monte Carlo trials 4..128 (default 24).' },
        seed: { type: 'integer', description: 'Deterministic PCG64 seed (default 20260601).' },
        frequencyCycPerMm: { type: 'number', description: 'Spatial frequency in lp/mm for imaging lens MTF mode (default 30).' },
        minimumMtf: { type: 'number', description: 'Acceptance lower bound 0..1 for worst-field MTF (default 0.45).' },
        enableCompensation: { type: 'boolean', description: 'Enable focus-shim refocus compensation stage (default true).' },
        focusShimMm: { type: 'number', description: 'Symmetric focus-shim travel +/- mm (default 0.2).' },
        usePhysicalGroups: { type: 'boolean', description: 'Partition DOFs into physical error groups (2D isotropic radial decenter/tilt disks + shared channels).' },
        runIntervention: { type: 'boolean', description: 'Also run error-group intervention attribution (--intervene / counterfactual reset) on the resulting tolerance study.' },
      },
    },
    annotations: { readOnly: false, idempotent: true, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open or load a native project before running a tolerance study.')
      if (!host.tolerance) return failResult('Tolerance study service is unavailable.')
      try {
        const tier: ToleranceTier = typeof args.tier === 'string' && (TOLERANCE_TIERS as readonly string[]).includes(args.tier)
          ? (args.tier as ToleranceTier)
          : 'standard'
        const cfg = buildDefaultToleranceConfig(store.snapshot().text, tier)
        if (typeof args.samples === 'number' && Number.isInteger(args.samples) && args.samples >= 4 && args.samples <= 128) {
          cfg.samples = args.samples
        }
        if (typeof args.seed === 'number' && Number.isInteger(args.seed) && args.seed >= 1) {
          cfg.seed = args.seed
        }
        if (typeof args.frequencyCycPerMm === 'number' && Number.isFinite(args.frequencyCycPerMm) && args.frequencyCycPerMm > 0) {
          cfg.mtf.frequencyCycPerMm = args.frequencyCycPerMm
        }
        if (typeof args.minimumMtf === 'number' && Number.isFinite(args.minimumMtf) && args.minimumMtf >= 0 && args.minimumMtf <= 1) {
          cfg.mtf.minimumMtf = args.minimumMtf
        }
        if (typeof args.enableCompensation === 'boolean') {
          cfg.compensation.enabled = args.enableCompensation
        }
        if (typeof args.focusShimMm === 'number' && Number.isFinite(args.focusShimMm) && args.focusShimMm > 0 && args.focusShimMm <= 20) {
          cfg.compensation.focusShimBoundsMm = [-args.focusShimMm, args.focusShimMm]
        }
        if (args.usePhysicalGroups === true) {
          cfg.usePhysicalGroups = true
        }
        const report = await host.operations.run('tolerance', () => host.tolerance!.runTolerance(cfg, text => host.onProgress(text), host.getSignal?.()))
        if (report.execution === 'failed' || report.error) {
          return failResult(report.error ?? 'Monte Carlo tolerance study failed.', { taskId: report.taskId })
        }
        host.onToleranceCompleted?.(report)
        let interventionRows: unknown = undefined
        if (args.runIntervention === true) {
          const irep = await host.operations.run('tolerance:intervene', () =>
            host.tolerance!.runIntervention(report.taskId, text => host.onProgress(text), host.getSignal?.()),
          )
          if (irep.execution === 'completed') interventionRows = irep.rows
        }
        const asY = report.asBuilt ? `${report.asBuilt.passCount}/${report.requestedSamples} (${(report.asBuilt.passFraction * 100).toFixed(1)}%)` : 'n/a'
        const compY = report.compensated ? `${report.compensated.passCount}/${report.requestedSamples} (${(report.compensated.passFraction * 100).toFixed(1)}%)` : null
        return {
          result: {
            success: true,
            message: `Tolerance study (${report.tier}, seed=${report.seed}, plotted ${report.evaluatedSamples} of ${report.requestedSamples} values) finished: As-Built yield ${asY}${compY ? ` → Compensated yield ${compY}` : ''}.`,
            data: toJsonRecord({
              taskId: report.taskId,
              mode: report.mode,
              tier: report.tier,
              seed: report.seed,
              metricLabel: report.metricLabel,
              bounds: report.bounds,
              nominalValue: report.nominalValue,
              requestedSamples: report.requestedSamples,
              evaluatedSamples: report.evaluatedSamples,
              counts: report.counts,
              asBuilt: report.asBuilt ? { passCount: report.asBuilt.passCount, passFraction: report.asBuilt.passFraction, quantiles: report.asBuilt.quantiles } : null,
              compensated: report.compensated ? { passCount: report.compensated.passCount, passFraction: report.compensated.passFraction, quantiles: report.compensated.quantiles } : null,
              worstSamples: report.worstSamples ?? [],
              ...(interventionRows !== undefined ? { interventionAttribution: interventionRows } : {}),
            }),
          },
          receipt: { operationId: report.taskId },
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Tolerance study failed.'))
      }
    },
  }

  const consultOpticalSkillTool: DurableAgentTool = {
    name: 'consult_optical_skill',
    description: 'Read official os-optics-kit domain skill documentation installed in the private Python runtime (schema rules, sequential prescription import/export caveats, DFX public-screening rules, optimization & sweep contracts, tolerancing, ray-fans, diffraction imaging). Always call with reference="list" or "SKILL.md" first instead of guessing paths; exact examples include "guides/delivery/imaging.md", "tools/mtf.md", "tools/field.md", "tools/fans.md", "tools/dfx.md", "tools/tolerance.md", "tools/optimize.md", "tools/sweep.md", and "tools/node.md".',
    parameters: {
      type: 'object',
      properties: {
        reference: { type: 'string', description: 'Optional skill reference name (e.g. "list", "SKILL.md", or an exact page returned by "list" such as "guides/delivery/imaging.md" or "tools/mtf.md").' },
      },
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'parallel' },
    async execute(args) {
      if (!host.engineering) return failResult('Engineering skill consultation service is unavailable.')
      try {
        const ref = typeof args.reference === 'string' ? args.reference : undefined
        const ans = await host.engineering.consultSkill(ref, host.getSignal?.())
        return okResult(
          ans.mode === 'list' ? 'Listed installed os-optics-kit skill guides.' : `Loaded optical skill reference ${ans.reference}.`,
          ans,
        )
      } catch (e) {
        return failResult(formatToolError(e, 'Optical skill consultation failed.'))
      }
    },
  }

  const screenDfxTool: DurableAgentTool = {
    name: 'screen_dfx_manufacturability',
    description: 'Run first-principles optical solids extraction (exact sag-revolution bare & cylindrical blank volumes, honest optical mass basis, center/edge/min thicknesses, steepness D/2R & rim slope angle, axial air clearances) combined with os-optics-kit dfx check (PUBLIC_SCREENING DFM/DFA/DFT rules) on the active project without mutating project JSON. Synchronizes the Solids & DFX view in the workbench.',
    parameters: {
      type: 'object',
      properties: {
        configuration: { type: 'string', description: 'Optional configuration_id for multi-configuration projects.' },
      },
    },
    annotations: { readOnly: false, idempotent: true, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open or load a native project before running DFX manufacturability screening.')
      if (!host.engineering) return failResult('DFX manufacturability service is unavailable.')
      try {
        const cfg = typeof args.configuration === 'string' && args.configuration.trim() ? args.configuration.trim() : undefined
        const report = await host.operations.run('optimization:dfxRun', () =>
          host.engineering!.runDfx(cfg, text => host.onProgress(text), host.getSignal?.()),
        )
        if (report.execution === 'failed' || report.error) {
          return failResult(report.error ?? 'DFX manufacturability screening failed.', { taskId: report.taskId, ledger: report.ledger })
        }
        host.onDfxCompleted?.(report)
        return {
          result: {
            success: true,
            message: `Completed solids & DFX screening (${report.profileId} ${report.profileVersion}, worst=${report.worstStatus}, elements=${report.ledger.elementCount}, bareVolume=${report.ledger.totals.bareVolumeCm3} cm³, bareMass=${report.ledger.totals.bareMassG} g).`,
            data: toJsonRecord({
              taskId: report.taskId,
              configurationId: report.configurationId,
              profileStatus: report.profileStatus,
              worstStatus: report.worstStatus,
              counts: report.counts,
              notices: report.notices,
              ledgerTotals: report.ledger.totals,
              elements: report.ledger.elements,
              airGaps: report.ledger.airGaps,
              findings: report.findings.slice(0, 24),
            }),
          },
          receipt: { operationId: report.taskId },
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'DFX screening failed.'))
      }
    },
  }

  const runParameterSweepTool: DurableAgentTool = {
    name: 'run_parameter_sweep',
    description: 'Run a 1D response curve or 2D heatmap parameter sweep across surface radii, local vertex_z_mm, conic constants, or component pose DOFs without mutating project JSON. Supports both declared project targets (os-optics-kit sweep) and worst-field polychromatic sensor MTF, preserving out-of-model grid points.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['kit-targets', 'sensor-mtf'], description: 'Optional evaluation mode override.' },
        axis1Name: { type: 'string', description: 'Optional tunable parameter identifier for Sweep Axis 1 (from default candidates, e.g. surface radius or component dz).' },
        axis1Start: { type: 'number', description: 'Optional Axis 1 start value.' },
        axis1Stop: { type: 'number', description: 'Optional Axis 1 stop value.' },
        axis1Count: { type: 'integer', description: 'Optional Axis 1 grid sample count (2..49 for 1D, 2..9 for 2D).' },
        axis2Name: { type: 'string', description: 'Optional tunable parameter identifier for Sweep Axis 2 (enables 2D heatmap sweep).' },
        axis2Start: { type: 'number', description: 'Optional Axis 2 start value.' },
        axis2Stop: { type: 'number', description: 'Optional Axis 2 stop value.' },
        axis2Count: { type: 'integer', description: 'Optional Axis 2 grid sample count (2..9).' },
        frequencyCycPerMm: { type: 'number', description: 'Optional spatial frequency in lp/mm for sensor-mtf mode.' },
        targetId: { type: 'string', description: 'Optional target_id for kit-targets mode.' },
      },
    },
    annotations: { readOnly: false, idempotent: true, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open or load a native project before running a parameter sweep.')
      if (!host.engineering) return failResult('Parameter sweep service is unavailable.')
      try {
        const text = store.snapshot().text
        const discovered = discoverProjectTunableParameters(text)
        const cfg = buildDefaultSweepConfig(text)
        if (args.mode === 'kit-targets' || args.mode === 'sensor-mtf') cfg.mode = args.mode
        if (typeof args.frequencyCycPerMm === 'number' && Number.isFinite(args.frequencyCycPerMm) && args.frequencyCycPerMm > 0) {
          cfg.mtf.frequencyCycPerMm = args.frequencyCycPerMm
        }
        if (typeof args.targetId === 'string' && args.targetId.trim()) cfg.targetId = args.targetId.trim()

        const buildAxisFromCand = (candName: string, defaultCount: number) => {
          const c = discovered.candidates.find(item => item.name === candName)
          if (!c) return null
          return {
            name: c.name,
            label: c.label,
            unit: c.unit,
            kind: c.kind,
            start: c.kind.startsWith('component_') ? -0.5 : c.min,
            stop: c.kind.startsWith('component_') ? 0.5 : c.max,
            count: defaultCount,
            ...(c.modelId !== undefined ? { modelId: c.modelId } : {}),
            ...(c.surfaceIndex !== undefined ? { surfaceIndex: c.surfaceIndex } : {}),
            ...(c.kind.startsWith('surface_') ? { nominalValue: c.nominal } : {}),
            ...(c.instanceId !== undefined ? { instanceId: c.instanceId } : {}),
          }
        }

        if (typeof args.axis1Name === 'string' && args.axis1Name.trim()) {
          const found = buildAxisFromCand(args.axis1Name.trim(), 9)
          if (!found) {
            return failResult(`Unknown Axis 1 parameter '${args.axis1Name}'. Available parameters: ${discovered.candidates.map(c => c.name).slice(0, 16).join(', ')}`)
          }
          cfg.axes[0] = found
        }
        if (cfg.axes[0]) {
          if (typeof args.axis1Start === 'number' && Number.isFinite(args.axis1Start)) cfg.axes[0].start = args.axis1Start
          if (typeof args.axis1Stop === 'number' && Number.isFinite(args.axis1Stop)) cfg.axes[0].stop = args.axis1Stop
          if (typeof args.axis1Count === 'number' && Number.isInteger(args.axis1Count)) cfg.axes[0].count = args.axis1Count
        }
        if (typeof args.axis2Name === 'string' && args.axis2Name.trim()) {
          const found2 = buildAxisFromCand(args.axis2Name.trim(), 5)
          if (!found2) {
            return failResult(`Unknown Axis 2 parameter '${args.axis2Name}'. Available parameters: ${discovered.candidates.map(c => c.name).slice(0, 16).join(', ')}`)
          }
          cfg.axes[1] = found2
          if (typeof args.axis2Start === 'number' && Number.isFinite(args.axis2Start)) cfg.axes[1].start = args.axis2Start
          if (typeof args.axis2Stop === 'number' && Number.isFinite(args.axis2Stop)) cfg.axes[1].stop = args.axis2Stop
          if (typeof args.axis2Count === 'number' && Number.isInteger(args.axis2Count)) cfg.axes[1].count = args.axis2Count
          if (cfg.axes[0] && cfg.axes[0].count > 9) cfg.axes[0].count = 7
        }

        const report = await host.operations.run('optimization:sweepRun', () =>
          host.engineering!.runSweep(cfg, textOut => host.onProgress(textOut), host.getSignal?.()),
        )
        host.onSweepCompleted?.(report)
        return {
          result: {
            success: true,
            message: `Completed ${report.dimensions}D parameter sweep (${report.metricLabel}; evaluated ${report.evaluatedSamples}/${report.requestedSamples} grid points${report.bestSample ? `, best=${report.bestSample.value}` : ''}).`,
            data: toJsonRecord({
              taskId: report.taskId,
              mode: report.mode,
              dimensions: report.dimensions,
              metricLabel: report.metricLabel,
              unit: report.unit,
              requestedSamples: report.requestedSamples,
              evaluatedSamples: report.evaluatedSamples,
              counts: report.counts,
              axes: report.axes,
              bestSample: report.bestSample,
              samples: report.samples,
            }),
          },
          receipt: { operationId: report.taskId },
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Parameter sweep failed.'))
      }
    },
  }

  const compareLibraryLensesTool: DurableAgentTool = {
    name: 'compare_library_lenses',
    description: 'Compare 2..10 os-optics-lens prescriptions side-by-side via os-optics-lens compare, preserving comparability flags (comparable / differs_by) and UNCONFIRMED evidence boundaries.',
    parameters: {
      type: 'object',
      properties: {
        refs: {
          type: 'array',
          items: { type: 'string' },
          description: '2..10 lens record_id or record_id@configuration_id references.',
        },
        fields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of fact keys to compare.',
        },
      },
      required: ['refs'],
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'parallel' },
    async execute(args) {
      try {
        const refs = Array.isArray(args.refs) ? args.refs.map(String) : []
        const fields = Array.isArray(args.fields) ? args.fields.map(String) : undefined
        const ans = await host.interop.compareLenses(refs, fields, host.getSignal?.())
        return okResult(`Compared ${refs.length} lens candidates; inspect row.comparable and row.differs_by before ranking.`, ans?.result ?? ans)
      } catch (e) {
        return failResult(formatToolError(e, 'Lens comparison failed.'))
      }
    },
  }

  const manageDesignTreeTool: DurableAgentTool = {
    name: 'manage_design_tree',
    description: 'Manage the per-project os-optics-kit node multi-branch design tree without mutating the active project JSON: status, commit (snapshots active project + latest run metrics), startSolution (creates a new solution branch), solutionStatus (active/chosen/abandoned), mark (milestone/delivery), diff (compare two nodes), or reproduce (re-verify a node). To check out a node into the active workspace project, call checkout_design_tree_node.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'commit', 'startSolution', 'solutionStatus', 'mark', 'diff', 'reproduce'] },
        message: { type: 'string', description: 'Commit or mark message.' },
        branch: { type: 'string', description: 'Optional solution branch for commit.' },
        mark: { type: 'string', enum: ['milestone', 'delivery', 'none'], description: 'Optional mark when action="commit".' },
        name: { type: 'string', description: 'Solution branch name for startSolution or solutionStatus.' },
        fromRef: { type: 'string', description: 'Optional starting ref for startSolution (default HEAD).' },
        title: { type: 'string', description: 'Optional title for startSolution.' },
        status: { type: 'string', enum: ['active', 'abandoned', 'chosen'], description: 'Status for solutionStatus.' },
        reason: { type: 'string', description: 'Required reason when status="abandoned".' },
        ref: { type: 'string', description: 'Node ref for mark or reproduce.' },
        markKind: { type: 'string', enum: ['milestone', 'delivery'], description: 'Mark kind when action="mark".' },
        withdraw: { type: 'boolean', description: 'Withdraw mark when action="mark".' },
        refA: { type: 'string', description: 'Left node ref for action="diff".' },
        refB: { type: 'string', description: 'Right node ref for action="diff".' },
      },
      required: ['action'],
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      if (!store.loaded) return failResult('Open a native project first before using the design tree.')
      if (!host.designTree) return failResult('Design tree service is unavailable.')
      if (args.action === 'checkout') {
        return failResult('Use checkout_design_tree_node (requires user approval) to check out a node into the active workspace.')
      }
      try {
        const clean: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(args)) {
          if (v !== undefined && v !== null && v !== '') clean[k] = v
        }
        const validated = validateDesignTreeRequest(clean)
        const ans = await host.operations.run(`designTree:${validated.action}`, () =>
          host.designTree!.handle(validated, text => host.onProgress(text), host.getSignal?.()),
        )
        return okResult(`Completed design-tree action '${validated.action}'.`, ans)
      } catch (e) {
        return failResult(formatToolError(e, 'Design tree command failed.'))
      }
    },
  }

  const checkoutDesignTreeNodeTool: DurableAgentTool = {
    name: 'checkout_design_tree_node',
    description: 'Check out a verified node or solution branch from the project os-optics-kit node design tree into the active RimeOptics workspace project (requires user approval; passes os-optics project check and preserves Ctrl+Z Undo).',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Node ID, label, or solution branch ref to check out.' },
      },
      required: ['ref'],
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: true },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded) return failResult('Open a native project first.')
      if (!host.designTree) return failResult('Design tree service is unavailable.')
      const ref = typeof args.ref === 'string' ? args.ref.trim() : ''
      if (!ref) return failResult('Provide a valid design-tree ref.')
      try {
        const project = await host.operations.run(
          'designTree:checkout',
          () => host.designTree!.checkoutToActiveProject(ref, text => host.onProgress(text), host.getSignal?.()),
          false,
        )
        host.onProjectMutated({ status: 'ok', project, action: 'saved' })
        let receipt: DurableToolExecution['receipt']
        if (before) {
          const after = host.getBinding()
          if (!after) throw new Error('Project binding disappeared after design-tree checkout.')
          receipt = { stateChange: { before, after } }
        }
        return {
          result: {
            success: true,
            message: `Checked out design-tree ref '${ref}' into ${project.name}. Call run_simulation to synchronize Optical Path and Analysis views.`,
            data: toJsonRecord({ ref, projectName: project.name }),
          },
          ...(receipt ? { receipt } : {}),
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Design-tree checkout failed.'))
      }
    },
  }

  const inspectScientificInteropTool: DurableAgentTool = {
    name: 'inspect_scientific_interop',
    description: 'Query scientific computing interop & hardware capabilities: (1) mode="interop_catalog": os-optics interop list/show for external scientific tools (SciPy/SALib, prysm/POPPY, Finesse 3, TorchOptics, QuTiP/Perceval, GDSFactory, Meep, CadQuery); (2) mode="modulator_profiles": os-optics-kit modulator LCOS & DMD spatial light modulator profiles; (3) mode="linear_network": export active project as opensci-linear-optical-network/v1 complex transfer matrix T; (4) mode="assembly_plan": run os-optics assembly plan derive + BOM on active project.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['interop_catalog', 'modulator_profiles', 'linear_network', 'assembly_plan'] },
        entryId: { type: 'string', description: 'Optional entry_id when mode="interop_catalog".' },
        profileName: { type: 'string', description: 'Optional modulator profile name when mode="modulator_profiles".' },
        wavelengthNm: { type: 'number', description: 'Optional wavelength filter/override in nm.' },
        beamHeightMm: { type: 'number', description: 'Optional optical axis height in mm when mode="assembly_plan".' },
      },
      required: ['mode'],
    },
    annotations: { readOnly: false, idempotent: true, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      try {
        if (args.mode === 'interop_catalog') {
          const entryId = typeof args.entryId === 'string' && args.entryId.trim() ? args.entryId.trim() : undefined
          const data = await host.interop.interopCatalog(entryId, host.getSignal?.())
          return okResult(entryId ? `Loaded interop catalog entry '${entryId}'.` : 'Listed scientific interop catalog entries.', data)
        }
        if (args.mode === 'modulator_profiles') {
          const prof = typeof args.profileName === 'string' && args.profileName.trim() ? args.profileName.trim() : undefined
          const wl = typeof args.wavelengthNm === 'number' && Number.isFinite(args.wavelengthNm) ? args.wavelengthNm : undefined
          const data = await host.interop.modulatorCatalog(prof, wl, host.getSignal?.())
          return okResult(prof ? `Loaded spatial light modulator profile '${prof}'.` : 'Listed LCOS & DMD modulator profiles.', data)
        }
        if (!store.loaded) return failResult('Open a native project first for linear_network or assembly_plan.')
        if (!host.engineering) return failResult('Engineering service is unavailable.')
        if (args.mode === 'linear_network') {
          const wl = typeof args.wavelengthNm === 'number' && Number.isFinite(args.wavelengthNm) ? args.wavelengthNm : undefined
          const rep = await host.operations.run('optimization:linearNetworkRun', () =>
            host.engineering!.exportLinearNetwork(wl !== undefined ? { wavelengthNm: wl } : {}, text => host.onProgress(text), host.getSignal?.()),
          )
          if (rep.execution === 'failed' || rep.error) return failResult(rep.error ?? 'Linear optical network export failed.')
          return okResult('Exported opensci-linear-optical-network/v1 transfer matrix & modes.', rep)
        }
        if (args.mode === 'assembly_plan') {
          const bh = typeof args.beamHeightMm === 'number' && Number.isFinite(args.beamHeightMm) ? args.beamHeightMm : undefined
          const rep = await host.operations.run('optimization:assemblyPlanRun', () =>
            host.engineering!.runAssemblyPlan(bh !== undefined ? { beamHeightMm: bh } : {}, text => host.onProgress(text), host.getSignal?.()),
          )
          if (rep.execution === 'failed' || rep.error) return failResult(rep.error ?? 'Optomechanical assembly plan derivation refused.')
          return okResult('Derived optomechanical assembly plan and Design/Purchase BOM.', rep)
        }
        return failResult('Unsupported inspect_scientific_interop mode.')
      } catch (e) {
        return failResult(formatToolError(e, 'Scientific interop query failed.'))
      }
    },
  }

  const readContextArtifactTool: DurableAgentTool = {
    name: 'read_context_artifact',
    description: 'Inspect or reload offloaded large tool-result artifacts and compacted earlier conversation history persisted by RimeAgent context management. Use mode="list" to list offloaded artifactIds and compaction summaries; pass artifactId (with optional jsonPath, offset, maxChars) to load an offloaded artifact; or use mode="compacted_history" (with optional offset, limit) to reload original compacted entries on demand.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['list', 'artifact', 'compacted_history'], description: 'Operation mode (defaults to "artifact" when artifactId is provided, else "list").' },
        artifactId: { type: 'string', description: 'Exact artifactId from a truncated tool result (e.g. "context:...") or from mode="list".' },
        jsonPath: { type: 'string', description: 'Optional dot-separated JSON path inside the artifact value (e.g. "data.elements" or "data.rays.0").' },
        offset: { type: 'integer', description: 'Optional character offset (for artifact mode) or entry offset (for compacted_history mode).' },
        maxChars: { type: 'integer', description: 'Optional maximum characters to return when reading an artifact (default 12000, max 32000).' },
        limit: { type: 'integer', description: 'Optional maximum entries to return in compacted_history mode (default 12, max 40).' },
      },
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'parallel' },
    async execute(args) {
      if (!host.sessionStore || !host.artifactStore || !host.sessionId) {
        return failResult('Session context artifact store is unavailable.')
      }
      try {
        const artifactId = typeof args.artifactId === 'string' && args.artifactId.trim() ? args.artifactId.trim() : ''
        const mode = typeof args.mode === 'string' ? args.mode : (artifactId ? 'artifact' : 'list')

        const isInternalLineageRecord = (art: { artifactId: string; value: unknown } | null | undefined): boolean => {
          if (!art || !art.artifactId.startsWith('lineage_')) return false
          const v = art.value as Record<string, unknown> | null
          return Boolean(v && typeof v === 'object' && !Array.isArray(v) && v.schema === 'rimeoptics.session_lineage' && v.version === 1)
        }
        const lineageRecord = await host.artifactStore.get(`lineage_${host.sessionId}`).catch(() => null)
        const lineageVal =
          lineageRecord && lineageRecord.sessionId === host.sessionId && isInternalLineageRecord(lineageRecord)
            ? (lineageRecord.value as {
                ancestorSessionIds?: unknown
                compactedHistory?: unknown
                compactionCount?: unknown
                latestSummary?: unknown
              })
            : null
        const ancestorSessionIds = Array.isArray(lineageVal?.ancestorSessionIds)
          ? lineageVal!.ancestorSessionIds.filter((s): s is string => typeof s === 'string' && s.length > 0 && s !== host.sessionId)
          : []
        const allowedSessionIds = new Set<string>([host.sessionId, ...ancestorSessionIds])

        if (mode === 'artifact') {
          if (!artifactId) return failResult('Provide artifactId to load an offloaded context artifact, or use mode="list".')
          const art = await host.artifactStore.get(artifactId)
          if (!art || isInternalLineageRecord(art) || !allowedSessionIds.has(art.sessionId)) {
            return failResult(`Context artifact '${artifactId}' was not found in the active session.`)
          }
          let target: unknown = art.value
          if (typeof target === 'string' && typeof args.jsonPath === 'string' && args.jsonPath.trim()) {
            const trimmedVal = target.trim()
            if (trimmedVal.startsWith('{') || trimmedVal.startsWith('[')) {
              try { target = JSON.parse(trimmedVal) } catch { /* keep string */ }
            }
          }
          if (typeof args.jsonPath === 'string' && args.jsonPath.trim()) {
            const parts = args.jsonPath.trim().replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
            const traversed: string[] = []
            for (const part of parts) {
              const parentLabel = traversed.length > 0 ? traversed.join('.') : '<root>'
              const currentLabel = [...traversed, part].join('.')
              if (Array.isArray(target)) {
                if (/^\d+$/.test(part)) {
                  const idx = Number(part)
                  if (idx >= 0 && idx < target.length) {
                    target = target[idx]
                    traversed.push(part)
                    continue
                  }
                  const rangeHint = target.length > 0 ? `valid indices: 0..${target.length - 1}` : 'array is empty'
                  return failResult(`Path '${args.jsonPath}' failed at '${currentLabel}' inside artifact '${artifactId}': index ${idx} is out of range for array '${parentLabel}' of length ${target.length} (${rangeHint}).`)
                }
                return failResult(`Path '${args.jsonPath}' failed at '${currentLabel}' inside artifact '${artifactId}': '${parentLabel}' is an array of length ${target.length}, expected integer index 0..${Math.max(0, target.length - 1)} instead of '${part}'.`)
              }
              if (target && typeof target === 'object') {
                if (Object.hasOwn(target, part)) {
                  target = (target as Record<string, unknown>)[part]
                  traversed.push(part)
                  continue
                }
                const availableKeys = Object.keys(target as Record<string, unknown>)
                const preview = availableKeys.slice(0, 24).join(', ')
                const suffix = availableKeys.length > 24 ? ` (+${availableKeys.length - 24} more)` : ''
                return failResult(`Path '${args.jsonPath}' failed at '${currentLabel}' inside artifact '${artifactId}': key '${part}' not found. Available keys at '${parentLabel}': ${preview || '(none)'}${suffix}.`)
              }
              const kindDesc = target === null ? 'null' : typeof target
              return failResult(`Path '${args.jsonPath}' failed at '${currentLabel}' inside artifact '${artifactId}': '${parentLabel}' is ${kindDesc} and cannot be traversed further.`)
            }
          }
          const serialized = typeof target === 'string' ? target : JSON.stringify(target, null, 2)
          const offset = typeof args.offset === 'number' && Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
          const maxChars = typeof args.maxChars === 'number' && Number.isSafeInteger(args.maxChars)
            ? Math.max(500, Math.min(32_000, args.maxChars))
            : 12_000
          const slice = serialized.slice(offset, offset + maxChars)
          const hasMore = offset + slice.length < serialized.length
          return okResult(
            `Loaded context artifact '${artifactId}' (${slice.length}/${serialized.length} chars, offset=${offset}${hasMore ? ', more available' : ''}).`,
            {
              artifactId,
              totalChars: serialized.length,
              offset,
              returnedChars: slice.length,
              hasMore,
              nextOffset: hasMore ? offset + slice.length : null,
              content: slice,
            },
          )
        }

        const snap = await host.sessionStore.load(host.sessionId)
        const entries = snap?.entries ?? []
        const compactions = entries.filter(e => e.kind === 'compaction')
        const latestCompaction = compactions.at(-1)

        if (mode === 'compacted_history') {
          const compactedIds = new Set(latestCompaction && latestCompaction.kind === 'compaction' ? latestCompaction.compactedEntryIds : [])
          const combinedEntries: Array<Record<string, unknown>> = []
          const seenEntryIds = new Set<string>()
          const lineageCompacted = Array.isArray(lineageVal?.compactedHistory) ? lineageVal!.compactedHistory : []
          for (const rawItem of lineageCompacted) {
            if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue
            const rec = rawItem as Record<string, unknown>
            const id = typeof rec.id === 'string' ? rec.id : ''
            if (!id || seenEntryIds.has(id)) continue
            seenEntryIds.add(id)
            combinedEntries.push(rec)
          }
          for (const ancId of [...ancestorSessionIds].reverse()) {
            const ancSnap = await host.sessionStore.load(ancId).catch(() => null)
            const ancEntries = ancSnap?.entries ?? []
            const ancLastCompaction = ancEntries.findLast(e => e.kind === 'compaction')
            const ancCompactedIds = new Set(
              ancLastCompaction && ancLastCompaction.kind === 'compaction' ? ancLastCompaction.compactedEntryIds : [],
            )
            for (const e of ancEntries) {
              if (
                !ancCompactedIds.has(e.id) ||
                seenEntryIds.has(e.id) ||
                (e.kind !== 'user_message' && e.kind !== 'assistant_message' && e.kind !== 'tool_result')
              ) {
                continue
              }
              seenEntryIds.add(e.id)
              if (e.kind === 'user_message') {
                combinedEntries.push({ id: e.id, kind: e.kind, ts: e.ts, content: e.content.slice(0, 2000) })
              } else if (e.kind === 'assistant_message') {
                combinedEntries.push({
                  id: e.id,
                  kind: e.kind,
                  ts: e.ts,
                  content: e.content.slice(0, 2000),
                  toolCalls: e.toolCalls?.map(tc => ({ id: tc.id, name: tc.function.name, arguments: tc.function.arguments.slice(0, 400) })),
                })
              } else if (e.kind === 'tool_result') {
                combinedEntries.push({
                  id: e.id,
                  kind: e.kind,
                  ts: e.ts,
                  toolCallId: e.toolCallId,
                  success: e.result.success,
                  message: e.result.message.slice(0, 1500),
                  ...(e.artifactId ? { artifactId: e.artifactId } : {}),
                })
              }
            }
          }
          for (const e of entries) {
            if (
              !compactedIds.has(e.id) ||
              seenEntryIds.has(e.id) ||
              (e.kind !== 'user_message' && e.kind !== 'assistant_message' && e.kind !== 'tool_result')
            ) {
              continue
            }
            seenEntryIds.add(e.id)
            if (e.kind === 'user_message') {
              combinedEntries.push({ id: e.id, kind: e.kind, ts: e.ts, content: e.content.slice(0, 2000) })
            } else if (e.kind === 'assistant_message') {
              combinedEntries.push({
                id: e.id,
                kind: e.kind,
                ts: e.ts,
                content: e.content.slice(0, 2000),
                toolCalls: e.toolCalls?.map(tc => ({ id: tc.id, name: tc.function.name, arguments: tc.function.arguments.slice(0, 400) })),
              })
            } else if (e.kind === 'tool_result') {
              combinedEntries.push({
                id: e.id,
                kind: e.kind,
                ts: e.ts,
                toolCallId: e.toolCallId,
                success: e.result.success,
                message: e.result.message.slice(0, 1500),
                ...(e.artifactId ? { artifactId: e.artifactId } : {}),
              })
            }
          }
          const offset = typeof args.offset === 'number' && Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
          const limit = typeof args.limit === 'number' && Number.isSafeInteger(args.limit)
            ? Math.max(1, Math.min(40, args.limit))
            : 12
          const page = combinedEntries.slice(offset, offset + limit)
          return okResult(
            `Loaded ${page.length} of ${combinedEntries.length} compacted history entries (offset=${offset}).`,
            {
              totalCompactedEntries: combinedEntries.length,
              offset,
              returned: page.length,
              hasMore: offset + page.length < combinedEntries.length,
              entries: page,
            },
          )
        }

        const aggregatedArtifacts: Array<{ artifactId: string; contentType: string; approxChars: number }> = []
        const seenListArtifactIds = new Set<string>()
        for (const sid of [host.sessionId, ...ancestorSessionIds]) {
          const list = await host.artifactStore.list(sid).catch(() => [])
          for (const a of list) {
            if (isInternalLineageRecord(a) || seenListArtifactIds.has(a.artifactId)) continue
            seenListArtifactIds.add(a.artifactId)
            aggregatedArtifacts.push({
              artifactId: a.artifactId,
              contentType: a.contentType,
              approxChars: JSON.stringify(a.value).length,
            })
          }
        }
        let latestSummary: unknown = null
        const rawSummary =
          latestCompaction && latestCompaction.kind === 'compaction'
            ? latestCompaction.summary
            : typeof lineageVal?.latestSummary === 'string'
              ? lineageVal.latestSummary
              : null
        if (rawSummary) {
          try { latestSummary = JSON.parse(rawSummary) } catch { latestSummary = rawSummary }
        }
        const lineageCompactionCount =
          typeof lineageVal?.compactionCount === 'number' && Number.isFinite(lineageVal.compactionCount)
            ? lineageVal.compactionCount
            : 0
        const lineageCompactedCount = Array.isArray(lineageVal?.compactedHistory) ? lineageVal!.compactedHistory.length : 0
        const totalCompactionCount = compactions.length + lineageCompactionCount
        const totalCompactedEntryCount =
          (latestCompaction && latestCompaction.kind === 'compaction' ? latestCompaction.compactedEntryIds.length : 0) +
          lineageCompactedCount
        return okResult(
          `Found ${aggregatedArtifacts.length} offloaded artifact(s) and ${totalCompactionCount} compaction record(s) in active session.`,
          {
            sessionId: host.sessionId,
            compactionCount: totalCompactionCount,
            compactedEntryCount: totalCompactedEntryCount,
            latestSummary,
            artifacts: aggregatedArtifacts,
          },
        )
      } catch (e) {
        return failResult(formatToolError(e, 'Failed to read session context artifact.'))
      }
    },
  }

  const searchGlassCatalogTool: DurableAgentTool = {
    name: 'search_glass_catalog',
    description: 'Search the Engine public optical glass & material catalog (SCHOTT, OHARA, CDGM, HOYA, IR crystals, polymers, etc.) by glass name/substring, manufacturer, visible refractive index nd (587.5618 nm), Abbe number vd (F/C), target (targetNd, targetVd) glass-map proximity, vacuum wavelength coverage coversNm, or specific wavelength atNm (with optional thicknessMm bulk transmittance). Set includeModelMaterial=true (limit <= 6) to also receive the verbatim opensci.project model_materials object ready for apply_native_project_design. Always query this tool instead of guessing glass names.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional loose substring search across material_id, designation, and aliases (e.g. "BK7", "LAF", "FPL53", "SF11", "ZnSe").' },
        manufacturer: { type: 'string', description: 'Optional maker or catalog tag filter (e.g. "SCHOTT", "OHARA", "CDGM", "HOYA").' },
        ndMin: { type: 'number', description: 'Optional minimum refractive index nd at 587.5618 nm.' },
        ndMax: { type: 'number', description: 'Optional maximum refractive index nd at 587.5618 nm.' },
        vdMin: { type: 'number', description: 'Optional minimum Abbe number vd.' },
        vdMax: { type: 'number', description: 'Optional maximum Abbe number vd.' },
        targetNd: { type: 'number', description: 'Optional target nd for nearest-neighbor glass-map ranking.' },
        targetVd: { type: 'number', description: 'Optional target vd for nearest-neighbor glass-map ranking.' },
        coversNm: {
          type: 'array',
          items: { type: 'number' },
          minItems: 2,
          maxItems: 2,
          description: 'Optional [minNm, maxNm] vacuum wavelength band that valid_band_nm must cover (e.g. [400, 700] or [8000, 12000]).',
        },
        atNm: { type: 'number', description: 'Optional vacuum wavelength in nm to compute Engine n, n_group, GDD, and (with thicknessMm) internal transmittance.' },
        thicknessMm: { type: 'number', description: 'Optional sample thickness in mm for internal transmittance at atNm.' },
        availability: { type: 'string', enum: ['CURRENT', 'LEGACY', 'NOT_STATED'], description: 'Optional maker design availability filter.' },
        includeModelMaterial: { type: 'boolean', description: 'When true (limit capped at 6), includes verbatim opensci.project model_materials JSON copied from the catalog.' },
        limit: { type: 'integer', description: 'Maximum materials to return (1..30, or 1..6 when includeModelMaterial=true).' },
      },
    },
    annotations: { readOnly: true, idempotent: true, executionMode: 'parallel' },
    async execute(args) {
      if (!host.engineering) return failResult('Glass catalog service is unavailable.')
      try {
        const q: GlassCatalogSearchQuery = {}
        if (typeof args.query === 'string' && args.query.trim()) q.query = args.query.trim()
        if (typeof args.manufacturer === 'string' && args.manufacturer.trim()) q.manufacturer = args.manufacturer.trim()
        if (typeof args.ndMin === 'number') q.ndMin = args.ndMin
        if (typeof args.ndMax === 'number') q.ndMax = args.ndMax
        if (typeof args.vdMin === 'number') q.vdMin = args.vdMin
        if (typeof args.vdMax === 'number') q.vdMax = args.vdMax
        if (typeof args.targetNd === 'number') q.targetNd = args.targetNd
        if (typeof args.targetVd === 'number') q.targetVd = args.targetVd
        if (Array.isArray(args.coversNm) && args.coversNm.length === 2) {
          q.coversNm = [Number(args.coversNm[0]), Number(args.coversNm[1])]
        }
        if (typeof args.atNm === 'number') q.atNm = args.atNm
        if (typeof args.thicknessMm === 'number') q.thicknessMm = args.thicknessMm
        if (typeof args.availability === 'string') q.availability = args.availability as GlassCatalogSearchQuery['availability']
        if (args.includeModelMaterial === true) q.includeModelMaterial = true
        if (typeof args.limit === 'number') q.limit = args.limit
        const res = await host.engineering.searchGlassCatalog(q, host.getSignal?.())
        return okResult(
          `Found ${res.totalMatched} matching material(s) in catalog ${res.catalogVersion} (returned ${res.returned} of ${res.totalCatalogMaterials} total).`,
          res,
        )
      } catch (e) {
        return failResult(formatToolError(e, 'Glass catalog search failed.'))
      }
    },
  }

  const exportDeliverableTool: DurableAgentTool = {
    name: 'export_design_deliverable',
    description: 'Export audited engineering deliverables of the active project safely inside <projectDir>/.rimeoptics/deliverables/<slug>/ without modifying the active project JSON or writing outside the project directory. Supports format="zmx" (Zemax sequential export + loss-log.json), "manufacturing" (manufacturing package + loss-log.json), "tolerance-report" (requires toleranceTaskId from run_tolerance_study), or "bundle" (zmx + manufacturing + optional tolerance-report + prototype layout SVG + optional analysis SVGs + DELIVERABLE_MANIFEST.json).',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['zmx', 'manufacturing', 'tolerance-report', 'bundle'], description: 'Deliverable package format to export.' },
        name: { type: 'string', description: 'Optional safe deliverable folder slug (letters/digits/-/_ only, max 48 chars).' },
        configuration: { type: 'string', description: 'Optional configuration_id for multi-configuration projects.' },
        toleranceTaskId: { type: 'string', description: 'Completed Monte Carlo tolerance taskId (required for format="tolerance-report"; optional for "bundle").' },
        sensitivityTaskId: { type: 'string', description: 'Optional sensitivity taskId to pair with toleranceTaskId.' },
        analysisIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional up to 8 completed analysisId strings (from analyze_simulation) to export as publication SVGs in the deliverable folder.',
        },
        includeLayoutSvg: { type: 'boolean', description: 'Include a 2D optical prototype layout SVG (default true for "bundle", false otherwise).' },
        theme: { type: 'string', enum: ['light', 'dark'], description: 'SVG theme for layout export (default "light").' },
      },
      required: ['format'],
    },
    annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: false },
    async execute(args) {
      const before = host.getBinding()
      if (!store.loaded || !store.path) return failResult('Open a native optical project before exporting deliverables.')
      try {
        const format = String(args.format ?? '')
        if (!['zmx', 'manufacturing', 'tolerance-report', 'bundle'].includes(format)) {
          return failResult('format must be one of "zmx", "manufacturing", "tolerance-report", or "bundle".')
        }
        const rawName = typeof args.name === 'string' ? args.name.trim() : ''
        const safeSlug = (rawName.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || format).slice(0, 48)
        const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
        const dirId = `${safeSlug}-${stamp}-${randomUUID().slice(0, 6)}`
        const projectPath = store.path
        const projectDir = dirname(projectPath)
        const bytes = store.bytes()
        const snap = store.snapshot()
        const inputSha256 = sha256(bytes)
        const configuration = typeof args.configuration === 'string' && args.configuration.trim() ? args.configuration.trim() : null
        const theme: 'light' | 'dark' = args.theme === 'dark' ? 'dark' : 'light'

        const isCancellationError = (err: unknown): boolean => {
          if (host.getSignal?.()?.aborted) return true
          if (!err || typeof err !== 'object') return false
          const rec = err as { name?: unknown; code?: unknown; message?: unknown }
          if (rec.name === 'AbortError' || rec.code === 'ABORT_ERR' || rec.code === 'ERR_ABORTED') return true
          return typeof rec.message === 'string' && /\b(?:aborted|cancelled|canceled|stopped by user)\b/i.test(rec.message)
        }
        const throwIfCancelled = () => {
          if (host.getSignal?.()?.aborted) {
            throw Object.assign(new Error('Deliverable export was cancelled by user.'), { name: 'AbortError' })
          }
        }
        throwIfCancelled()

        const bundleDir = await createRimeopticsSubdirectory(projectDir, 'deliverables', dirId)
        const relDir = `.rimeoptics/deliverables/${dirId}`
        const exportedSections: Record<string, unknown> = {}
        const failedSections: Record<string, string> = {}
        const succeededSections: string[] = []
        const filesCreated: string[] = []
        const warnings: string[] = []

        const runOneExport = async (fmt: 'zmx' | 'manufacturing' | 'tolerance-report') => {
          throwIfCancelled()
          let tolCtx: Awaited<ReturnType<ToleranceService['resolveStudyForExport']>> | undefined
          if (fmt === 'tolerance-report') {
            if (!host.tolerance) throw new Error('Tolerance service is unavailable.')
            const tolId = typeof args.toleranceTaskId === 'string' ? args.toleranceTaskId.trim() : ''
            if (!tolId) throw new Error('toleranceTaskId is required for tolerance-report export.')
            const sensId = typeof args.sensitivityTaskId === 'string' && args.sensitivityTaskId.trim() ? args.sensitivityTaskId.trim() : undefined
            tolCtx = await host.tolerance.resolveStudyForExport(tolId, sensId)
          }
          throwIfCancelled()
          const dest = join(bundleDir, fmt)
          const res = await host.interop.exportProject(projectPath, bytes, dest, fmt, configuration, tolCtx, host.getSignal?.())
          throwIfCancelled()
          exportedSections[fmt] = {
            directory: `${relDir}/${fmt}`,
            lossStatus: res.loss?.status ?? null,
            lossEntriesCount: Array.isArray(res.loss?.entries) ? res.loss.entries.length : 0,
            files: res.files,
          }
          succeededSections.push(fmt)
          for (const f of res.files) filesCreated.push(`${relDir}/${fmt}/${f}`)
        }

        if (format === 'zmx' || format === 'manufacturing' || format === 'tolerance-report') {
          await host.operations.run(`interop:export:${format}`, () => runOneExport(format))
        } else {
          // bundle: attempt manufacturing + zmx + optional tolerance-report without letting one refusal hide the others,
          // but abort immediately on user cancellation without launching subsequent subprocesses.
          for (const fmt of ['manufacturing', 'zmx'] as const) {
            throwIfCancelled()
            try {
              await host.operations.run(`interop:export:${fmt}`, () => runOneExport(fmt))
            } catch (e) {
              if (isCancellationError(e)) throw e
              const msg = e instanceof Error ? e.message : `${fmt} export failed.`
              warnings.push(`${fmt}: ${msg}`)
              failedSections[fmt] = msg
            }
          }
          if (typeof args.toleranceTaskId === 'string' && args.toleranceTaskId.trim()) {
            throwIfCancelled()
            try {
              await host.operations.run('interop:export:tolerance-report', () => runOneExport('tolerance-report'))
            } catch (e) {
              if (isCancellationError(e)) throw e
              const msg = e instanceof Error ? e.message : 'tolerance-report export failed.'
              warnings.push(`tolerance-report: ${msg}`)
              failedSections['tolerance-report'] = msg
            }
          }
        }

        throwIfCancelled()
        const wantLayout = typeof args.includeLayoutSvg === 'boolean' ? args.includeLayoutSvg : format === 'bundle'
        if (wantLayout) {
          try {
            const layoutContent = prototypeLayoutSvg({
              projectText: snap.text,
              projectName: snap.name,
              inputSha256,
              runReport: host.workspace.currentRunReport(),
              ...(configuration ? { configuration } : {}),
              theme,
              showDimensions: true,
              showCallouts: true,
              showRays: true,
            })
            throwIfCancelled()
            const layoutPath = join(bundleDir, 'layout.svg')
            await assertSafeRimeopticsWrite(projectDir, 'deliverables', layoutPath)
            await writeFile(layoutPath, layoutContent, 'utf8')
            filesCreated.push(`${relDir}/layout.svg`)
            exportedSections.layoutSvg = `${relDir}/layout.svg`
            succeededSections.push('layoutSvg')
          } catch (e) {
            if (isCancellationError(e)) throw e
            const msg = e instanceof Error ? e.message : 'Layout SVG generation failed.'
            warnings.push(`layout.svg: ${msg}`)
            failedSections.layoutSvg = msg
          }
        }

        if (Array.isArray(args.analysisIds) && args.analysisIds.length > 0) {
          const ids = args.analysisIds.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 8)
          const exportedSvgs: string[] = []
          for (const rawId of ids) {
            throwIfCancelled()
            const id = rawId.trim()
            try {
              const answer = await host.workspace.analysisById(id)
              throwIfCancelled()
              const svg = analysisSvg(answer)
              const safeAid = id.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 48)
              const fname = `analysis-${safeAid}.svg`
              const svgPath = join(bundleDir, fname)
              await assertSafeRimeopticsWrite(projectDir, 'deliverables', svgPath)
              await writeFile(svgPath, svg, 'utf8')
              filesCreated.push(`${relDir}/${fname}`)
              exportedSvgs.push(`${relDir}/${fname}`)
            } catch (e) {
              if (isCancellationError(e)) throw e
              const msg = e instanceof Error ? e.message : 'SVG export failed.'
              warnings.push(`analysis ${id}: ${msg}`)
              failedSections[`analysis:${id}`] = msg
            }
          }
          if (exportedSvgs.length > 0) {
            exportedSections.analysisSvgs = exportedSvgs
            succeededSections.push('analysisSvgs')
          }
        }

        throwIfCancelled()
        const manifest = {
          schema: 'rimeoptics.deliverable-manifest',
          schemaVersion: 1,
          createdAt: new Date().toISOString(),
          format,
          projectName: snap.name,
          inputSha256,
          configuration,
          deliverableRelativeDir: relDir,
          succeededSections,
          sections: exportedSections,
          failedSections,
          files: filesCreated,
          warnings,
        }
        const manifestPath = join(bundleDir, 'DELIVERABLE_MANIFEST.json')
        await assertSafeRimeopticsWrite(projectDir, 'deliverables', manifestPath)
        await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
        filesCreated.push(`${relDir}/DELIVERABLE_MANIFEST.json`)

        const anySucceeded = succeededSections.length > 0
        if (!anySucceeded) {
          return {
            result: {
              success: false,
              message: `Failed to export any ${format} deliverable section (${warnings.length} error(s)); diagnostic manifest written to ${relDir}/DELIVERABLE_MANIFEST.json. Active project JSON was not modified.`,
              data: toJsonRecord({
                deliverableDir: relDir,
                manifestPath: `${relDir}/DELIVERABLE_MANIFEST.json`,
                format,
                inputSha256,
                succeededSections,
                sections: exportedSections,
                failedSections,
                files: filesCreated,
                warnings,
              }),
            },
            receipt: { operationId: dirId },
          }
        }

        return {
          result: {
            success: true,
            message: `Exported ${format} deliverable into ${relDir} (${succeededSections.length} section(s), ${filesCreated.length} file(s)${warnings.length ? `, ${warnings.length} warning(s)` : ''}). Active project JSON was not modified.`,
            data: toJsonRecord({
              deliverableDir: relDir,
              format,
              inputSha256,
              succeededSections,
              sections: exportedSections,
              failedSections,
              files: filesCreated,
              warnings,
            }),
          },
          receipt: { operationId: dirId },
        }
      } catch (e) {
        if (!sameBinding(before, host.getBinding())) throw e
        return failResult(formatToolError(e, 'Deliverable export failed.'))
      }
    },
  }

  return [
    inspectProjectTool,
    inspectModelTool,
    consultOpticalSkillTool,
    readContextArtifactTool,
    inspectScientificInteropTool,
    prepareRuntimeTool,
    searchLensTool,
    searchGlassCatalogTool,
    compareLibraryLensesTool,
    inspectResourceTool,
    loadLibraryResourceTool,
    applyNativeDesignTool,
    listTasksTool,
    runSimulationTool,
    analyzeSimulationTool,
    screenDfxTool,
    runParameterSweepTool,
    runSensitivityTool,
    runToleranceTool,
    runOptimizationTool,
    exportDeliverableTool,
    manageDesignTreeTool,
    checkoutDesignTreeNodeTool,
    editPoseTool,
    editModelTool,
    adoptOptimizationTool,
  ]
}
