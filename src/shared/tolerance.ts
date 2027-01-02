export const TOLERANCE_TIERS = ['standard', 'precision', 'alignment'] as const
export type ToleranceTier = (typeof TOLERANCE_TIERS)[number]

export const TOLERANCE_MODES = ['kit-targets', 'sensor-mtf'] as const
export type ToleranceMode = (typeof TOLERANCE_MODES)[number]

export type ToleranceParamKind =
  | 'surface_radius'
  | 'surface_vertex_z'
  | 'component_axial'
  | 'component_decenter_x'
  | 'component_decenter_y'
  | 'component_tilt_x'
  | 'component_tilt_y'

export interface ToleranceParameterSpec {
  name: string
  label: string
  unit: string
  kind: ToleranceParamKind
  enabled: boolean
  distribution: 'normal' | 'uniform'
  /** 1-sigma for normal, half-width for uniform */
  sigmaOrHalfWidth: number
  /** Finite symmetric clipping bound (+/- bound) */
  bound: number
  /** Characteristic scale for Taylor sensitivity ranking */
  scale: number
  modelId?: string
  surfaceIndex?: number
  nominalValue?: number
  instanceId?: string
}

export interface SensorMtfToleranceSettings {
  observationId: string
  frequencyCycPerMm: number
  minimumMtf: number
  maximumMtf: number
  fieldAnglesDeg: number[]
  wavelengthsNm: number[]
  referenceWavelengthNm: number
  pupilSamples: number
  stopSurfaceId?: string
}

export interface ToleranceCompensationSettings {
  enabled: boolean
  focusShimBoundsMm: [number, number]
  focusShimSteps: number
  observationId?: string
}

export type PhysicalGroupKind = 'shared' | 'radial' | 'surface_pv'

export interface PhysicalToleranceGroup {
  id: string
  kind: PhysicalGroupKind
  limit: number
  distribution: { kind: 'uniform' } | { kind: 'normal'; truncateSigma: number }
  channels: Record<string, string[]>
}

export interface ToleranceSpecConfig {
  mode: ToleranceMode
  tier: ToleranceTier
  seed: number
  samples: number
  workers: number
  verifySeed: boolean
  targetId?: string
  mtf: SensorMtfToleranceSettings
  compensation: ToleranceCompensationSettings
  parameters: ToleranceParameterSpec[]
  usePhysicalGroups?: boolean
  physicalGroups?: PhysicalToleranceGroup[]
}

export interface ToleranceInterventionGroupRow {
  groupId: string
  label: string
  members: string[]
  baselinePassFraction: number | null
  intervenedPassFraction: number | null
  yieldGain: number | null
  baselineMedian: number | null
  intervenedMedian: number | null
  meanImprovement: number | null
  status: string
}

export interface ToleranceInterventionReport {
  taskId: string
  sourceToleranceTaskId: string
  mode: ToleranceMode
  inputSha256: string
  execution: 'completed' | 'failed'
  exitCode: number | null
  error: string | null
  metricId: string
  metricLabel: string
  unit: string
  rows: ToleranceInterventionGroupRow[]
  rawSummary: unknown
}

export interface ToleranceQuantiles {
  min: number | null
  p05: number | null
  p25: number | null
  p50: number | null
  p75: number | null
  p95: number | null
  max: number | null
  mean: number | null
  std: number | null
}

export interface ToleranceDistributionStage {
  values: number[]
  sampleIndices: number[]
  quantiles: ToleranceQuantiles
  passCount: number
  passFraction: number
  shiftsMm?: (number | null)[]
  statusCounts?: Record<string, number>
}

export interface ToleranceSampleRecord {
  sampleIndex: number
  outcome: 'PASS' | 'FAIL' | 'ERROR' | 'OUT_OF_MODEL'
  asBuiltValue: number | null
  compensatedValue: number | null
  bestShiftMm: number | null
  perturbations: Record<string, number>
  reason?: string
}

export interface SensitivityParameterRow {
  parameter: string
  label: string
  rank: number
  derivative: number | null
  secondDifference: number | null
  scale: number
  linearTerm: number | null
  quadraticTerm: number | null
  taylorChangeAtScale: number | null
  unit: string
  method: string
  flags: string[]
}

export interface ToleranceNormalizedReport {
  taskId: string
  kind: 'tolerance' | 'sensitivity'
  mode: ToleranceMode
  tier: ToleranceTier
  inputSha256: string
  execution: 'completed' | 'failed'
  exitCode: number | null
  error: string | null
  cancelled?: boolean
  metricId: string
  metricLabel: string
  unit: string
  seed: number
  seedVerified?: boolean
  requestedSamples: number
  evaluatedSamples: number
  bounds: { minimum: number | null; maximum: number | null }
  nominalValue: number | null
  counts: {
    pass: number
    fail: number
    error: number
    outOfModel: number
    other: number
  }
  passFraction: number
  asBuilt?: ToleranceDistributionStage
  compensated?: ToleranceDistributionStage
  worstSamples?: ToleranceSampleRecord[]
  sensitivityRows?: SensitivityParameterRow[]
  config: ToleranceSpecConfig
  rawSummary: unknown
}

function parseDoc(docOrText: unknown): any | null {
  if (!docOrText) return null
  if (typeof docOrText === 'string') {
    try {
      const p = JSON.parse(docOrText)
      return p && typeof p === 'object' && !Array.isArray(p) ? p : null
    } catch {
      return null
    }
  }
  return typeof docOrText === 'object' && !Array.isArray(docOrText) ? docOrText : null
}

function tierPresetNumbers(tier: ToleranceTier) {
  if (tier === 'precision') {
    return {
      radiusFrac: 0.0008, // 0.08% radius tolerance
      vertexMm: 0.008,    // ±8 µm thickness/vertex tolerance
      axialMm: 0.012,     // ±12 µm element axial position
      decenterMm: 0.008,  // ±8 µm element decenter
      tiltDeg: 0.025,     // ±0.025° (~1.5 arcmin) element tilt
    }
  }
  if (tier === 'alignment') {
    return {
      radiusFrac: 0.0015,
      vertexMm: 0.02,
      axialMm: 0.08,
      decenterMm: 0.04,
      tiltDeg: 0.08,
    }
  }
  // standard commercial optical shop tier
  return {
    radiusFrac: 0.0025, // 0.25% radius tolerance
    vertexMm: 0.025,    // ±25 µm thickness/vertex tolerance
    axialMm: 0.035,     // ±35 µm element axial position
    decenterMm: 0.025,  // ±25 µm element decenter
    tiltDeg: 0.06,      // ±0.06° (~3.6 arcmin) element tilt
  }
}

function sanitizeParamId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'param'
}

export function buildDefaultToleranceConfig(
  docOrText: unknown,
  tier: ToleranceTier = 'standard',
): ToleranceSpecConfig {
  const doc = parseDoc(docOrText)
  const preset = tierPresetNumbers(tier)
  const hasTargets = Array.isArray(doc?.targets) && doc.targets.length > 0
  const observations = Array.isArray(doc?.observations) ? doc.observations : []
  const firstObsId = typeof observations[0]?.observation_id === 'string' ? observations[0].observation_id : 'sensor'
  const mode: ToleranceMode = hasTargets ? 'kit-targets' : 'sensor-mtf'
  const firstTargetId = hasTargets && typeof doc.targets[0]?.target_id === 'string' ? String(doc.targets[0].target_id) : undefined

  let refWl = 587.56
  for (const c of doc?.components ?? []) {
    const wl = Number(c?.source_model?.wavelength_nm)
    if (Number.isFinite(wl) && wl >= 200 && wl <= 15000) {
      refWl = wl
      break
    }
  }

  const parameters: ToleranceParameterSpec[] = []
  const usedNames = new Set<string>()
  const uniqueName = (base: string) => {
    const cleanBase = sanitizeParamId(base)
    let cand = cleanBase
    let k = 2
    while (usedNames.has(cand)) {
      const suffix = `_${k++}`
      cand = `${cleanBase.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`
    }
    usedNames.add(cand)
    return cand
  }

  // 1. Extract declared SURFACE_SEQUENCE surface radii & vertex_z tolerances (skipping catalog-locked models)
  const modelMap = new Map<string, any>()
  for (const m of doc?.optical_models ?? []) {
    if (typeof m?.model_id === 'string' && m.model) modelMap.set(m.model_id, m)
  }

  const visitedModels = new Set<string>()
  for (const comp of doc?.components ?? []) {
    if (!comp || typeof comp.instance_id !== 'string' || comp.optical_role === 'source') continue
    const compId = comp.instance_id
    if (typeof comp.optical_model_id === 'string' && modelMap.has(comp.optical_model_id)) {
      const top = modelMap.get(comp.optical_model_id)!
      const seqEntries: { modelId: string; labelPrefix: string; model: any }[] = []
      if (top.model?.model_kind === 'COMPOUND' && Array.isArray(top.model.members)) {
        for (const mem of top.model.members) {
          const child = typeof mem?.model_id === 'string' ? modelMap.get(mem.model_id) : null
          if (child?.model?.model_kind === 'SURFACE_SEQUENCE') {
            seqEntries.push({
              modelId: child.model_id,
              labelPrefix: `${compId}/${mem.member_id ?? child.model_id}`,
              model: child.model,
            })
          }
        }
      } else if (top.model?.model_kind === 'SURFACE_SEQUENCE') {
        seqEntries.push({ modelId: top.model_id, labelPrefix: compId, model: top.model })
      }

      for (const seq of seqEntries) {
        if (visitedModels.has(seq.modelId) || parameters.length >= 18) continue
        visitedModels.add(seq.modelId)
        const surfs = Array.isArray(seq.model.surfaces) ? seq.model.surfaces : []
        for (let sIdx = 0; sIdx < surfs.length && parameters.length < 18; sIdx++) {
          const s = surfs[sIdx]
          const sid = String(s?.surface_id ?? `S${sIdx + 1}`)
          const rVal = s?.radius_mm !== undefined ? Number(s.radius_mm) : NaN
          if (Number.isFinite(rVal) && Math.abs(rVal) > 0.5 && Math.abs(rVal) < 1e5) {
            const bound = Number(Math.max(0.005, Math.abs(rVal) * preset.radiusFrac).toPrecision(3))
            const sigma = Number((bound / 2).toPrecision(3))
            parameters.push({
              name: uniqueName(`dR_${seq.labelPrefix}_${sid}`),
              label: `${seq.labelPrefix} ${sid} Radius ΔR`,
              unit: 'mm',
              kind: 'surface_radius',
              enabled: true,
              distribution: 'normal',
              sigmaOrHalfWidth: sigma,
              bound,
              scale: bound,
              modelId: seq.modelId,
              surfaceIndex: sIdx,
              nominalValue: rVal,
            })
          }
          if (sIdx > 0 && parameters.length < 18) {
            const vz = Number(s?.vertex_z_mm)
            const prevVz = Number(surfs[sIdx - 1]?.vertex_z_mm)
            const maxSafeDelta = Number.isFinite(vz) && Number.isFinite(prevVz)
              ? Math.max(0.002, Math.abs(vz - prevVz) * 0.2)
              : preset.vertexMm
            if (Number.isFinite(vz)) {
              const bound = Number(Math.min(preset.vertexMm, maxSafeDelta).toPrecision(3))
              const sigma = Number((bound / 2).toPrecision(3))
              parameters.push({
                name: uniqueName(`dZ_${seq.labelPrefix}_${sid}`),
                label: `${seq.labelPrefix} ${sid} Thickness/Vertex Δz`,
                unit: 'mm',
                kind: 'surface_vertex_z',
                enabled: true,
                distribution: 'normal',
                sigmaOrHalfWidth: sigma,
                bound,
                scale: bound,
                modelId: seq.modelId,
                surfaceIndex: sIdx,
                nominalValue: vz,
              })
            }
          }
        }
      }
    }

    // 2. Component pose tolerances (axial, lateral decenter, tilt) — works for both declared lenses and catalog free-space optics!
    if (parameters.length < 24) {
      const axBound = preset.axialMm
      parameters.push({
        name: uniqueName(`dz_${compId}`),
        label: `${compId} Axial Δz`,
        unit: 'mm',
        kind: 'component_axial',
        enabled: true,
        distribution: 'normal',
        sigmaOrHalfWidth: Number((axBound / 2).toPrecision(3)),
        bound: axBound,
        scale: axBound,
        instanceId: compId,
      })
      const decBound = preset.decenterMm
      parameters.push({
        name: uniqueName(`dx_${compId}`),
        label: `${compId} Decenter Δx`,
        unit: 'mm',
        kind: 'component_decenter_x',
        enabled: true,
        distribution: 'normal',
        sigmaOrHalfWidth: Number((decBound / 2).toPrecision(3)),
        bound: decBound,
        scale: decBound,
        instanceId: compId,
      })
      if (parameters.length < 24) {
        parameters.push({
          name: uniqueName(`dy_${compId}`),
          label: `${compId} Decenter Δy`,
          unit: 'mm',
          kind: 'component_decenter_y',
          enabled: true,
          distribution: 'normal',
          sigmaOrHalfWidth: Number((decBound / 2).toPrecision(3)),
          bound: decBound,
          scale: decBound,
          instanceId: compId,
        })
      }
      const tiltBound = preset.tiltDeg
      parameters.push({
        name: uniqueName(`tilt_${compId}`),
        label: `${compId} Tilt Δθy`,
        unit: 'deg',
        kind: 'component_tilt_y',
        enabled: true,
        distribution: 'normal',
        sigmaOrHalfWidth: Number((tiltBound / 2).toPrecision(3)),
        bound: tiltBound,
        scale: tiltBound,
        instanceId: compId,
      })
    }
  }

  const wavelengthsNm = refWl >= 420 && refWl <= 680
    ? [486.13, 587.56, 656.27]
    : [refWl]

  return {
    mode,
    tier,
    seed: 20260601,
    samples: 24,
    workers: 2,
    verifySeed: false,
    ...(firstTargetId ? { targetId: firstTargetId } : {}),
    mtf: {
      observationId: firstObsId,
      frequencyCycPerMm: 30,
      minimumMtf: 0.45,
      maximumMtf: 1.0,
      fieldAnglesDeg: [0, 5, 8],
      wavelengthsNm,
      referenceWavelengthNm: refWl >= 420 && refWl <= 680 ? 587.56 : refWl,
      pupilSamples: 33,
    },
    compensation: {
      enabled: true,
      focusShimBoundsMm: [-0.2, 0.2],
      focusShimSteps: 9,
      observationId: firstObsId,
    },
    parameters,
  }
}

export function buildDefaultPhysicalGroups(
  parameters: readonly ToleranceParameterSpec[],
): PhysicalToleranceGroup[] {
  const active = parameters.filter(p => p.enabled)
  const claimed = new Set<string>()
  const groups: PhysicalToleranceGroup[] = []
  const usedIds = new Set<string>()
  const nextGroupId = (raw: string) => {
    const base = sanitizeParamId(raw)
    let cand = base
    let n = 2
    while (usedIds.has(cand)) {
      const suf = `_${n++}`
      cand = `${base.slice(0, Math.max(1, 64 - suf.length))}${suf}`
    }
    usedIds.add(cand)
    return cand
  }
  const lawOf = (p: ToleranceParameterSpec): PhysicalToleranceGroup['distribution'] =>
    p.distribution === 'uniform'
      ? { kind: 'uniform' }
      : {
          kind: 'normal',
          truncateSigma: Math.max(0.5, Number((p.bound / Math.max(1e-9, p.sigmaOrHalfWidth)).toFixed(4))),
        }

  // Pair 2D decenter (dx, dy) and 2D tilt (tx, ty) on the same component into isotropic radial disk groups
  const byInstance = new Map<string, ToleranceParameterSpec[]>()
  for (const p of active) {
    if (p.instanceId) {
      const list = byInstance.get(p.instanceId) ?? []
      list.push(p)
      byInstance.set(p.instanceId, list)
    }
  }
  for (const [instId, list] of byInstance.entries()) {
    const dx = list.find(p => p.kind === 'component_decenter_x' && !claimed.has(p.name))
    const dy = list.find(p => p.kind === 'component_decenter_y' && !claimed.has(p.name))
    if (dx && dy && dx.unit === dy.unit) {
      claimed.add(dx.name)
      claimed.add(dy.name)
      groups.push({
        id: nextGroupId(`rad_decenter_${instId}`),
        kind: 'radial',
        limit: Math.max(dx.bound, dy.bound),
        distribution: lawOf(dx),
        channels: { x: [dx.name], y: [dy.name] },
      })
    }
    const tx = list.find(p => p.kind === 'component_tilt_x' && !claimed.has(p.name))
    const ty = list.find(p => p.kind === 'component_tilt_y' && !claimed.has(p.name))
    if (tx && ty && tx.unit === ty.unit) {
      claimed.add(tx.name)
      claimed.add(ty.name)
      groups.push({
        id: nextGroupId(`rad_tilt_${instId}`),
        kind: 'radial',
        limit: Math.max(tx.bound, ty.bound),
        distribution: lawOf(tx),
        channels: { x: [tx.name], y: [ty.name] },
      })
    }
  }

  // Remaining active parameters become explicit singleton shared groups to satisfy complete partition
  for (const p of active) {
    if (claimed.has(p.name)) continue
    claimed.add(p.name)
    groups.push({
      id: nextGroupId(`grp_${p.name}`),
      kind: 'shared',
      limit: p.bound,
      distribution: lawOf(p),
      channels: { value: [p.name] },
    })
  }
  return groups
}

export function resolvePhysicalGroupsPartition(
  activeParams: readonly ToleranceParameterSpec[],
  explicitGroups?: readonly PhysicalToleranceGroup[],
): PhysicalToleranceGroup[] {
  if (!explicitGroups || explicitGroups.length === 0) {
    return buildDefaultPhysicalGroups(activeParams)
  }
  const activeMap = new Map(activeParams.map(p => [p.name, p]))
  const claimed = new Set<string>()
  const usedIds = new Set<string>()
  const resolved: PhysicalToleranceGroup[] = []

  for (const g of explicitGroups) {
    const filteredChannels: Record<string, string[]> = {}
    const groupClaimed = new Set<string>()
    let valid = true
    for (const [ch, names] of Object.entries(g.channels)) {
      const kept: string[] = []
      for (const n of names) {
        if (!activeMap.has(n) || claimed.has(n) || groupClaimed.has(n)) {
          if (groupClaimed.has(n)) {
            throw new Error(`Physical group '${g.id}' references parameter '${n}' more than once across or within channels.`)
          }
          continue
        }
        groupClaimed.add(n)
        kept.push(n)
      }
      if (kept.length === 0) {
        valid = false
        break
      }
      filteredChannels[ch] = kept
    }
    if (!valid) continue
    for (const n of groupClaimed) claimed.add(n)
    usedIds.add(g.id)
    resolved.push({ ...g, channels: filteredChannels })
  }

  for (const p of activeParams) {
    if (claimed.has(p.name)) continue
    claimed.add(p.name)
    let gid = sanitizeParamId(`grp_${p.name}`)
    let k = 2
    while (usedIds.has(gid)) gid = `${sanitizeParamId(`grp_${p.name}`).slice(0, 58)}_${k++}`
    usedIds.add(gid)
    resolved.push({
      id: gid,
      kind: 'shared',
      limit: p.bound,
      distribution:
        p.distribution === 'uniform'
          ? { kind: 'uniform' }
          : { kind: 'normal', truncateSigma: Math.max(0.5, Number((p.bound / Math.max(1e-9, p.sigmaOrHalfWidth)).toFixed(4))) },
      channels: { value: [p.name] },
    })
  }

  // Post-condition invariant: resolved groups must form an exact partition of activeParams (each appears once).
  const occurrenceCounts = new Map<string, number>()
  for (const g of resolved) {
    for (const names of Object.values(g.channels)) {
      for (const n of names) {
        occurrenceCounts.set(n, (occurrenceCounts.get(n) ?? 0) + 1)
      }
    }
  }
  for (const p of activeParams) {
    if (occurrenceCounts.get(p.name) !== 1) {
      throw new Error(`Resolved physical groups do not partition active parameter '${p.name}' uniquely.`)
    }
  }
  return resolved
}

export function compileKitToleranceSpec(
  config: ToleranceSpecConfig,
  kind: 'tolerance' | 'sensitivity',
  doc?: any,
): Record<string, unknown> {
  const activeParams = config.parameters.filter(p => p.enabled)
  if (activeParams.length === 0) {
    throw new Error('Enable at least one tolerance parameter.')
  }
  const emitPhysicalGroups =
    kind === 'tolerance' &&
    (config.usePhysicalGroups === true || (Array.isArray(config.physicalGroups) && config.physicalGroups.length > 0))

  const parameters = activeParams.map(p => {
    const distribution = p.distribution === 'uniform'
      ? { kind: 'uniform', low: -p.bound, high: p.bound }
      : { kind: 'normal', mean_offset: 0, sigma: p.sigmaOrHalfWidth, bounds: [-p.bound, p.bound] }

    let nominal = 0
    let ops: Record<string, unknown>[]
    if (p.kind === 'surface_radius') {
      if (!p.modelId || p.surfaceIndex === undefined || p.nominalValue === undefined) {
        throw new Error(`Surface tolerance parameter '${p.name}' requires modelId, surfaceIndex, and nominalValue.`)
      }
      nominal = p.nominalValue
      ops = [{
        op: 'set_optical_model_value',
        model_id: p.modelId,
        path: `/surfaces/${p.surfaceIndex}/radius_mm`,
        value: '$value',
      }]
    } else if (p.kind === 'surface_vertex_z') {
      if (!p.modelId || p.surfaceIndex === undefined || p.nominalValue === undefined) {
        throw new Error(`Surface tolerance parameter '${p.name}' requires modelId, surfaceIndex, and nominalValue.`)
      }
      nominal = p.nominalValue
      ops = [{
        op: 'set_optical_model_value',
        model_id: p.modelId,
        path: `/surfaces/${p.surfaceIndex}/vertex_z_mm`,
        value: '$value',
      }]
    } else if (p.kind === 'component_axial') {
      if (!p.instanceId) throw new Error(`Component tolerance parameter '${p.name}' requires instanceId.`)
      ops = [{
        op: 'transform',
        selector: { ids: [p.instanceId] },
        frame: { component: p.instanceId },
        translation_mm: [0, 0, '$value'],
      }]
    } else if (p.kind === 'component_decenter_x') {
      if (!p.instanceId) throw new Error(`Component tolerance parameter '${p.name}' requires instanceId.`)
      ops = [{
        op: 'transform',
        selector: { ids: [p.instanceId] },
        frame: { component: p.instanceId },
        translation_mm: ['$value', 0, 0],
      }]
    } else if (p.kind === 'component_decenter_y') {
      if (!p.instanceId) throw new Error(`Component tolerance parameter '${p.name}' requires instanceId.`)
      ops = [{
        op: 'transform',
        selector: { ids: [p.instanceId] },
        frame: { component: p.instanceId },
        translation_mm: [0, '$value', 0],
      }]
    } else if (p.kind === 'component_tilt_x') {
      if (!p.instanceId) throw new Error(`Component tolerance parameter '${p.name}' requires instanceId.`)
      ops = [{
        op: 'transform',
        selector: { ids: [p.instanceId] },
        frame: { component: p.instanceId },
        pivot: 'frame_origin',
        rotation: { axis: [1, 0, 0], angle_deg: '$value' },
      }]
    } else {
      if (!p.instanceId) throw new Error(`Component tolerance parameter '${p.name}' requires instanceId.`)
      ops = [{
        op: 'transform',
        selector: { ids: [p.instanceId] },
        frame: { component: p.instanceId },
        pivot: 'frame_origin',
        rotation: { axis: [0, 1, 0], angle_deg: '$value' },
      }]
    }

    if (kind === 'sensitivity') {
      const step1 = Number(Math.max(1e-5, p.scale * 0.2).toPrecision(4))
      const step2 = Number(Math.max(step1 * 2, p.scale * 0.5).toPrecision(4))
      return {
        name: p.name,
        unit: p.unit,
        nominal,
        steps: [step1, step2],
        scale: p.scale,
        ops,
      }
    }
    if (emitPhysicalGroups) {
      return {
        name: p.name,
        unit: p.unit,
        nominal,
        ops,
      }
    }
    return {
      name: p.name,
      unit: p.unit,
      nominal,
      distribution,
      ops,
    }
  })

  const targetsList = config.targetId ? [config.targetId] : undefined

  if (kind === 'sensitivity') {
    return {
      value_use: 'reported',
      ...(targetsList ? { targets: targetsList } : {}),
      parameters,
    }
  }

  const spec: Record<string, unknown> = {
    seed: config.seed,
    samples: config.samples,
    ...(targetsList ? { targets: targetsList } : {}),
    parameters,
  }
  if (emitPhysicalGroups) {
    const groups = resolvePhysicalGroupsPartition(activeParams, config.physicalGroups)
    spec.physical_groups = groups.map(g => ({
      id: g.id,
      kind: g.kind,
      limit: g.limit,
      distribution:
        g.distribution.kind === 'uniform'
          ? { kind: 'uniform' }
          : { kind: 'normal', truncate_sigma: g.distribution.truncateSigma },
      channels: g.channels,
    }))
  }

  const rawTargets: any[] = Array.isArray(doc?.targets) ? doc.targets : []
  const selectedTarget = config.targetId
    ? rawTargets.find(t => t?.target_id === config.targetId)
    : rawTargets[0]
  const obsExists = config.compensation.observationId &&
    Array.isArray(doc?.observations) &&
    doc.observations.some((o: any) => o?.observation_id === config.compensation.observationId)

  if (config.compensation.enabled && obsExists && selectedTarget?.target_id) {
    const [lo, hi] = config.compensation.focusShimBoundsMm
    const tMin = typeof selectedTarget.minimum === 'number' ? selectedTarget.minimum : null
    const tMax = typeof selectedTarget.maximum === 'number' ? selectedTarget.maximum : null
    const goal = tMin !== null && tMax !== null ? (tMin + tMax) / 2 : tMax !== null ? 0 : (tMin ?? 0)
    const scale = tMin !== null && tMax !== null
      ? Math.max(1e-6, Math.abs(tMax - tMin) * 0.25)
      : Math.max(1e-5, Math.abs(tMax ?? tMin ?? 0.01) * 0.25)
    spec.compensation = {
      enabled: true,
      objective: [{ target: String(selectedTarget.target_id), goal, scale }],
      compensators: [
        {
          name: 'refocus',
          unit: 'mm',
          nominal: 0,
          bounds: [lo, hi],
          tolerance: 0.002,
          ops: [
            {
              op: 'transform',
              selector: { ids: [config.compensation.observationId!] },
              frame: { component: config.compensation.observationId! },
              translation_mm: [0, 0, '$value'],
            },
          ],
        },
      ],
      max_evaluations: 24,
      max_sweeps: 2,
    }
  }
  return spec
}

export function computeQuantiles(values: readonly number[]): ToleranceQuantiles {
  const finite = values.filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b)
  if (finite.length === 0) {
    return { min: null, p05: null, p25: null, p50: null, p75: null, p95: null, max: null, mean: null, std: null }
  }
  const q = (p: number) => {
    if (finite.length === 1) return finite[0]!
    const idx = p * (finite.length - 1)
    const lo = Math.floor(idx)
    const hi = Math.ceil(idx)
    const frac = idx - lo
    return finite[lo]! * (1 - frac) + finite[hi]! * frac
  }
  const mean = finite.reduce((s, x) => s + x, 0) / finite.length
  const variance = finite.length > 1
    ? finite.reduce((s, x) => s + (x - mean) ** 2, 0) / (finite.length - 1)
    : 0
  return {
    min: finite[0]!,
    p05: q(0.05),
    p25: q(0.25),
    p50: q(0.5),
    p75: q(0.75),
    p95: q(0.95),
    max: finite[finite.length - 1]!,
    mean,
    std: Math.sqrt(Math.max(0, variance)),
  }
}

export function isValueWithinBounds(
  value: number,
  bounds: { minimum: number | null; maximum: number | null },
): boolean {
  if (!Number.isFinite(value)) return false
  if (bounds.minimum !== null && value < bounds.minimum - 1e-12) return false
  if (bounds.maximum !== null && value > bounds.maximum + 1e-12) return false
  return true
}

export interface HistogramBin {
  x0: number
  x1: number
  count: number
  passCount: number
  failCount: number
}

export function computeHistogramBins(
  values: readonly number[],
  bounds: { minimum: number | null; maximum: number | null },
  nominalValue: number | null = null,
  binCount = 14,
): { bins: HistogramBin[]; domainMin: number; domainMax: number; maxCount: number } {
  const finite = values.filter(v => typeof v === 'number' && Number.isFinite(v))
  const anchors = [
    ...finite,
    ...(bounds.minimum !== null && Number.isFinite(bounds.minimum) ? [bounds.minimum] : []),
    ...(bounds.maximum !== null && Number.isFinite(bounds.maximum) && bounds.maximum < 1e6 ? [bounds.maximum] : []),
    ...(nominalValue !== null && Number.isFinite(nominalValue) ? [nominalValue] : []),
  ]
  let lo = anchors.length > 0 ? Math.min(...anchors) : 0
  let hi = anchors.length > 0 ? Math.max(...anchors) : 1
  const span = Math.max(1e-6, hi - lo)
  lo -= span * 0.08
  hi += span * 0.08
  if (bounds.minimum !== null && bounds.minimum >= 0 && lo < 0 && Math.min(...finite, bounds.minimum) >= 0) {
    lo = 0
  }
  if (bounds.maximum === 1.0 && Math.max(...finite, nominalValue ?? 0) <= 1.0) {
    hi = Math.min(1.02, hi)
  }
  if (hi <= lo + 1e-9) {
    lo -= 0.05
    hi += 0.05
  }

  const nBins = Math.max(6, Math.min(32, Math.round(binCount)))
  const step = (hi - lo) / nBins
  const bins: HistogramBin[] = Array.from({ length: nBins }, (_, i) => ({
    x0: lo + i * step,
    x1: lo + (i + 1) * step,
    count: 0,
    passCount: 0,
    failCount: 0,
  }))

  for (const v of finite) {
    const idx = Math.max(0, Math.min(nBins - 1, Math.floor((v - lo) / step)))
    const b = bins[idx]!
    b.count++
    if (isValueWithinBounds(v, bounds)) b.passCount++
    else b.failCount++
  }

  const maxCount = Math.max(1, ...bins.map(b => b.count))
  return { bins, domainMin: lo, domainMax: hi, maxCount }
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function validateToleranceConfig(v: unknown): ToleranceSpecConfig {
  if (!isPlain(v)) throw new Error('Invalid tolerance study configuration.')
  const allowedTop = new Set(['mode', 'tier', 'seed', 'samples', 'workers', 'verifySeed', 'targetId', 'mtf', 'compensation', 'parameters', 'usePhysicalGroups', 'physicalGroups'])
  if (Object.keys(v).some(k => !allowedTop.has(k))) throw new Error('Unknown tolerance configuration key.')
  if (v.usePhysicalGroups !== undefined && typeof v.usePhysicalGroups !== 'boolean') {
    throw new Error('Invalid usePhysicalGroups flag.')
  }
  if (!TOLERANCE_MODES.includes(v.mode as ToleranceMode)) throw new Error('Invalid tolerance evaluation mode.')
  if (!TOLERANCE_TIERS.includes(v.tier as ToleranceTier)) throw new Error('Invalid tolerance tier.')
  if (typeof v.seed !== 'number' || !Number.isInteger(v.seed) || v.seed < 1 || v.seed > 2147483647) throw new Error('Seed must be an integer 1..2147483647.')
  if (typeof v.samples !== 'number' || !Number.isInteger(v.samples) || v.samples < 2 || v.samples > 256) throw new Error('Sample count must be an integer 2..256.')
  if (typeof v.workers !== 'number' || !Number.isInteger(v.workers) || v.workers < 1 || v.workers > 4) throw new Error('Workers must be 1..4.')
  if (typeof v.verifySeed !== 'boolean') throw new Error('Invalid verifySeed flag.')
  if (v.targetId !== undefined && (typeof v.targetId !== 'string' || !v.targetId.trim() || v.targetId.length > 128 || /[\x00-\x1f]/.test(v.targetId))) {
    throw new Error('Invalid targetId.')
  }

  if (!isPlain(v.mtf)) throw new Error('Invalid MTF tolerance settings.')
  const mtf = v.mtf
  const allowedMtf = new Set(['observationId', 'frequencyCycPerMm', 'minimumMtf', 'maximumMtf', 'fieldAnglesDeg', 'wavelengthsNm', 'referenceWavelengthNm', 'pupilSamples', 'stopSurfaceId'])
  if (Object.keys(mtf).some(k => !allowedMtf.has(k))) throw new Error('Unknown MTF tolerance key.')
  if (typeof mtf.observationId !== 'string' || !mtf.observationId.trim() || mtf.observationId.length > 128 || /[\x00-\x1f]/.test(mtf.observationId)) {
    throw new Error('Invalid observationId.')
  }
  if (typeof mtf.frequencyCycPerMm !== 'number' || !Number.isFinite(mtf.frequencyCycPerMm) || mtf.frequencyCycPerMm <= 0 || mtf.frequencyCycPerMm > 1000) {
    throw new Error('Invalid MTF spatial frequency.')
  }
  if (typeof mtf.minimumMtf !== 'number' || !Number.isFinite(mtf.minimumMtf) || mtf.minimumMtf < 0 || mtf.minimumMtf > 1) {
    throw new Error('minimumMtf must be within 0..1.')
  }
  const maxMtf = mtf.maximumMtf === undefined ? 1.0 : mtf.maximumMtf
  if (typeof maxMtf !== 'number' || !Number.isFinite(maxMtf) || maxMtf < mtf.minimumMtf || maxMtf > 1.05) {
    throw new Error('Invalid maximumMtf.')
  }
  if (!Array.isArray(mtf.fieldAnglesDeg) || mtf.fieldAnglesDeg.length < 1 || mtf.fieldAnglesDeg.length > 8 || mtf.fieldAnglesDeg.some((a: any) => typeof a !== 'number' || !Number.isFinite(a) || a < 0 || a > 89)) {
    throw new Error('fieldAnglesDeg must have 1..8 angles in 0..89 deg.')
  }
  if (!Array.isArray(mtf.wavelengthsNm) || mtf.wavelengthsNm.length < 1 || mtf.wavelengthsNm.length > 6 || mtf.wavelengthsNm.some((w: any) => typeof w !== 'number' || !Number.isFinite(w) || w < 100 || w > 20000)) {
    throw new Error('wavelengthsNm must have 1..6 wavelengths in 100..20000 nm.')
  }
  if (typeof mtf.referenceWavelengthNm !== 'number' || !Number.isFinite(mtf.referenceWavelengthNm) || mtf.referenceWavelengthNm < 100 || mtf.referenceWavelengthNm > 20000) {
    throw new Error('Invalid referenceWavelengthNm.')
  }
  if (typeof mtf.pupilSamples !== 'number' || !Number.isInteger(mtf.pupilSamples) || mtf.pupilSamples < 16 || mtf.pupilSamples > 129) {
    throw new Error('pupilSamples must be an integer 16..129.')
  }
  if (mtf.stopSurfaceId !== undefined && (typeof mtf.stopSurfaceId !== 'string' || mtf.stopSurfaceId.length > 128 || /[\x00-\x1f]/.test(mtf.stopSurfaceId))) {
    throw new Error('Invalid stopSurfaceId.')
  }

  if (!isPlain(v.compensation)) throw new Error('Invalid compensation settings.')
  const comp = v.compensation
  const allowedComp = new Set(['enabled', 'focusShimBoundsMm', 'focusShimSteps', 'observationId'])
  if (Object.keys(comp).some(k => !allowedComp.has(k))) throw new Error('Unknown compensation key.')
  if (typeof comp.enabled !== 'boolean') throw new Error('Invalid compensation.enabled.')
  if (!Array.isArray(comp.focusShimBoundsMm) || comp.focusShimBoundsMm.length !== 2 || typeof comp.focusShimBoundsMm[0] !== 'number' || typeof comp.focusShimBoundsMm[1] !== 'number' || !Number.isFinite(comp.focusShimBoundsMm[0]) || !Number.isFinite(comp.focusShimBoundsMm[1]) || comp.focusShimBoundsMm[0] >= comp.focusShimBoundsMm[1] || Math.abs(comp.focusShimBoundsMm[0]) > 50 || Math.abs(comp.focusShimBoundsMm[1]) > 50) {
    throw new Error('Invalid focusShimBoundsMm.')
  }
  if (typeof comp.focusShimSteps !== 'number' || !Number.isInteger(comp.focusShimSteps) || comp.focusShimSteps < 3 || comp.focusShimSteps > 25) {
    throw new Error('focusShimSteps must be an integer 3..25.')
  }
  if (comp.observationId !== undefined && (typeof comp.observationId !== 'string' || comp.observationId.length > 128 || /[\x00-\x1f]/.test(comp.observationId))) {
    throw new Error('Invalid compensation observationId.')
  }

  if (!Array.isArray(v.parameters) || v.parameters.length < 1 || v.parameters.length > 64) {
    throw new Error('parameters must contain 1..64 items.')
  }
  const paramKinds: readonly ToleranceParamKind[] = [
    'surface_radius',
    'surface_vertex_z',
    'component_axial',
    'component_decenter_x',
    'component_decenter_y',
    'component_tilt_x',
    'component_tilt_y',
  ]
  const allowedParamKeys = new Set(['name', 'label', 'unit', 'kind', 'enabled', 'distribution', 'sigmaOrHalfWidth', 'bound', 'scale', 'modelId', 'surfaceIndex', 'nominalValue', 'instanceId'])
  const names = new Set<string>()
  for (const p of v.parameters) {
    if (!isPlain(p) || Object.keys(p).some(k => !allowedParamKeys.has(k))) throw new Error('Invalid tolerance parameter entry.')
    if (typeof p.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(p.name)) throw new Error(`Invalid parameter identifier: ${String(p.name)}`)
    if (names.has(p.name)) throw new Error(`Duplicate parameter identifier: ${p.name}`)
    names.add(p.name)
    if (typeof p.label !== 'string' || !p.label.trim() || p.label.length > 160 || /[\x00-\x1f]/.test(p.label)) throw new Error('Invalid parameter label.')
    if (typeof p.unit !== 'string' || !p.unit.trim() || p.unit.length > 24 || /[\x00-\x1f]/.test(p.unit)) throw new Error('Invalid parameter unit.')
    if (!paramKinds.includes(p.kind as ToleranceParamKind)) throw new Error('Invalid parameter kind.')
    if (typeof p.enabled !== 'boolean') throw new Error('Invalid parameter enabled flag.')
    if (p.distribution !== 'normal' && p.distribution !== 'uniform') throw new Error('Invalid parameter distribution.')
    for (const numKey of ['sigmaOrHalfWidth', 'bound', 'scale'] as const) {
      const val = p[numKey]
      if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0 || val > 1e5) throw new Error(`Invalid parameter ${numKey}.`)
    }
    if (p.kind === 'surface_radius' || p.kind === 'surface_vertex_z') {
      if (typeof p.modelId !== 'string' || !p.modelId.trim() || p.modelId.length > 128 || /[\x00-\x1f/\\]/.test(p.modelId)) {
        throw new Error(`Surface tolerance parameter '${p.name}' requires a valid modelId.`)
      }
      if (typeof p.surfaceIndex !== 'number' || !Number.isInteger(p.surfaceIndex) || p.surfaceIndex < 0 || p.surfaceIndex > 200) {
        throw new Error(`Surface tolerance parameter '${p.name}' requires a valid surfaceIndex.`)
      }
      if (typeof p.nominalValue !== 'number' || !Number.isFinite(p.nominalValue) || (p.kind === 'surface_radius' && Math.abs(p.nominalValue) <= 1e-9)) {
        throw new Error(`Surface tolerance parameter '${p.name}' requires a finite nominalValue.`)
      }
      if (p.instanceId !== undefined && (typeof p.instanceId !== 'string' || !p.instanceId.trim() || p.instanceId.length > 128 || /[\x00-\x1f/\\]/.test(p.instanceId))) {
        throw new Error('Invalid parameter instanceId.')
      }
    } else {
      if (typeof p.instanceId !== 'string' || !p.instanceId.trim() || p.instanceId.length > 128 || /[\x00-\x1f/\\]/.test(p.instanceId)) {
        throw new Error(`Component pose tolerance parameter '${p.name}' requires a valid instanceId.`)
      }
      if (p.modelId !== undefined && (typeof p.modelId !== 'string' || !p.modelId.trim() || p.modelId.length > 128 || /[\x00-\x1f/\\]/.test(p.modelId))) {
        throw new Error('Invalid parameter modelId.')
      }
      if (p.surfaceIndex !== undefined && (typeof p.surfaceIndex !== 'number' || !Number.isInteger(p.surfaceIndex) || p.surfaceIndex < 0 || p.surfaceIndex > 200)) {
        throw new Error('Invalid parameter surfaceIndex.')
      }
      if (p.nominalValue !== undefined && (typeof p.nominalValue !== 'number' || !Number.isFinite(p.nominalValue))) {
        throw new Error('Invalid parameter nominalValue.')
      }
    }
  }
  if (!v.parameters.some((p: any) => p.enabled === true)) {
    throw new Error('Enable at least one tolerance parameter.')
  }

  if (v.physicalGroups !== undefined) {
    if (!Array.isArray(v.physicalGroups) || v.physicalGroups.length > 64) {
      throw new Error('physicalGroups must be an array of at most 64 groups.')
    }
    const groupIds = new Set<string>()
    const assignedParams = new Set<string>()
    const expectedChannels: Record<PhysicalGroupKind, readonly string[]> = {
      shared: ['value'],
      radial: ['x', 'y'],
      surface_pv: ['quartic', 'astig_0', 'astig_45'],
    }
    for (const g of v.physicalGroups) {
      if (!isPlain(g) || Object.keys(g).some(k => !['id', 'kind', 'limit', 'distribution', 'channels'].includes(k))) {
        throw new Error('Invalid physical group schema.')
      }
      if (typeof g.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(g.id) || groupIds.has(g.id)) {
        throw new Error(`Invalid or duplicate physical group id: ${String(g.id)}`)
      }
      groupIds.add(g.id)
      if (g.kind !== 'shared' && g.kind !== 'radial' && g.kind !== 'surface_pv') {
        throw new Error(`Invalid physical group kind: ${String(g.kind)}`)
      }
      if (typeof g.limit !== 'number' || !Number.isFinite(g.limit) || g.limit < 0 || g.limit > 1e5) {
        throw new Error(`Invalid limit for physical group ${g.id}.`)
      }
      if (!isPlain(g.distribution)) throw new Error(`Invalid distribution for physical group ${g.id}.`)
      if (g.distribution.kind === 'uniform') {
        if (Object.keys(g.distribution).length !== 1) throw new Error('Uniform physical group distribution takes no extra keys.')
      } else if (g.distribution.kind === 'normal') {
        if (
          Object.keys(g.distribution).some(k => k !== 'kind' && k !== 'truncateSigma') ||
          typeof g.distribution.truncateSigma !== 'number' ||
          !Number.isFinite(g.distribution.truncateSigma) ||
          g.distribution.truncateSigma <= 0 ||
          g.distribution.truncateSigma > 12
        ) {
          throw new Error(`Invalid truncateSigma for physical group ${g.id}.`)
        }
      } else {
        throw new Error(`Invalid distribution kind for physical group ${g.id}.`)
      }
      if (!isPlain(g.channels)) throw new Error(`Invalid channels for physical group ${g.id}.`)
      const expCh = expectedChannels[g.kind]
      if (Object.keys(g.channels).sort().join(',') !== [...expCh].sort().join(',')) {
        throw new Error(`Physical group ${g.id} (${g.kind}) requires channels: ${expCh.join(', ')}.`)
      }
      const seenInGroup = new Set<string>()
      for (const ch of expCh) {
        const arr = (g.channels as Record<string, unknown>)[ch]
        if (!Array.isArray(arr) || arr.length === 0 || arr.some(n => typeof n !== 'string' || !names.has(n))) {
          throw new Error(`Physical group ${g.id}.${ch} references unknown or empty parameter names.`)
        }
        for (const paramName of arr as string[]) {
          if (seenInGroup.has(paramName)) {
            throw new Error(`Physical group ${g.id} references parameter '${paramName}' multiple times.`)
          }
          if (assignedParams.has(paramName)) {
            throw new Error(`Parameter '${paramName}' is assigned to multiple physical groups.`)
          }
          seenInGroup.add(paramName)
          assignedParams.add(paramName)
        }
      }
    }
  }

  return v as unknown as ToleranceSpecConfig
}

const escapeXml = (v: unknown) =>
  String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!))

function fmtMetric(v: number | null, digits = 4): string {
  return v !== null && Number.isFinite(v) ? Number(v.toFixed(digits)).toString() : '—'
}

export function renderToleranceHistogramSvg(
  report: ToleranceNormalizedReport,
  options?: { theme?: 'light' | 'dark'; showCompensated?: boolean },
): string {
  if (report.kind !== 'tolerance' || !report.asBuilt) {
    throw new Error('Report does not contain Monte Carlo tolerance distribution data.')
  }
  const theme = options?.theme ?? 'light'
  const dark = theme === 'dark'
  const bg = dark ? '#101826' : '#ffffff'
  const text = dark ? '#e2e8f0' : '#1e293b'
  const muted = dark ? '#94a3b8' : '#64748b'
  const axis = dark ? '#475569' : '#334155'
  const acceptFill = dark ? 'rgba(56, 189, 248, 0.14)' : 'rgba(37, 99, 235, 0.10)'
  const acceptStroke = dark ? '#38bdf8' : '#2563eb'
  const passBar = dark ? '#2563eb' : '#2b6cb0'
  const failBar = dark ? '#e11d48' : '#c53030'
  const compBar = dark ? 'rgba(16, 185, 129, 0.62)' : 'rgba(21, 128, 61, 0.56)'

  const useComp = options?.showCompensated !== false && !!report.compensated
  const primaryStage = useComp ? report.compensated! : report.asBuilt
  const allValues = [
    ...report.asBuilt.values,
    ...(useComp ? report.compensated!.values : []),
  ]
  const histBase = computeHistogramBins(allValues, report.bounds, report.nominalValue, 14)
  const { domainMin, domainMax } = histBase
  const step = (domainMax - domainMin) / histBase.bins.length

  const binValues = (vals: readonly number[]) => {
    const counts = Array.from({ length: histBase.bins.length }, () => ({ pass: 0, fail: 0, total: 0 }))
    for (const v of vals) {
      if (!Number.isFinite(v)) continue
      const idx = Math.max(0, Math.min(counts.length - 1, Math.floor((v - domainMin) / step)))
      counts[idx]!.total++
      if (isValueWithinBounds(v, report.bounds)) counts[idx]!.pass++
      else counts[idx]!.fail++
    }
    return counts
  }

  const asBuiltCounts = binValues(report.asBuilt.values)
  const compCounts = useComp ? binValues(report.compensated!.values) : null
  const maxBar = Math.max(
    1,
    ...asBuiltCounts.map(b => b.total),
    ...(compCounts ? compCounts.map(b => b.total) : []),
  )

  const W = 820
  const H = 390
  const x0 = 64
  const x1 = 710
  const y0 = 58
  const y1 = 304
  const plotW = x1 - x0
  const plotH = y1 - y0
  const sx = (v: number) => Math.max(x0, Math.min(x1, x0 + ((v - domainMin) / Math.max(1e-9, domainMax - domainMin)) * plotW))
  const sy = (c: number) => y1 - (c / maxBar) * plotH

  // Shaded target bounds acceptance band
  const bandMinX = report.bounds.minimum !== null ? sx(report.bounds.minimum) : x0
  const bandMaxX = report.bounds.maximum !== null ? sx(report.bounds.maximum) : x1
  const bandXml = (report.bounds.minimum !== null || report.bounds.maximum !== null) && bandMaxX >= bandMinX
    ? `<rect x="${bandMinX.toFixed(2)}" y="${y0}" width="${Math.max(1, bandMaxX - bandMinX).toFixed(2)}" height="${plotH}" fill="${acceptFill}"/>` +
      (report.bounds.minimum !== null ? `<line x1="${bandMinX.toFixed(2)}" y1="${y0}" x2="${bandMinX.toFixed(2)}" y2="${y1}" stroke="${acceptStroke}" stroke-width="1.6" stroke-dasharray="5 3"/>` : '') +
      (report.bounds.maximum !== null && report.bounds.maximum < 1e6 ? `<line x1="${bandMaxX.toFixed(2)}" y1="${y0}" x2="${bandMaxX.toFixed(2)}" y2="${y1}" stroke="${acceptStroke}" stroke-width="1.6" stroke-dasharray="5 3"/>` : '')
    : ''

  const barW = plotW / histBase.bins.length
  const asBuiltBarsXml = asBuiltCounts.map((b, i) => {
    if (b.total === 0) return ''
    const bx = x0 + i * barW + 1.5
    const bw = Math.max(2, barW - 3)
    const bh = (b.total / maxBar) * plotH
    const by = y1 - bh
    const col = b.fail > 0 && b.pass === 0 ? failBar : passBar
    const op = useComp ? '0.36' : '0.82'
    return `<rect x="${bx.toFixed(2)}" y="${by.toFixed(2)}" width="${bw.toFixed(2)}" height="${bh.toFixed(2)}" fill="${col}" fill-opacity="${op}" stroke="${col}" stroke-width="1"/>`
  }).join('')

  const compBarsXml = compCounts
    ? compCounts.map((b, i) => {
        if (b.total === 0) return ''
        const bx = x0 + i * barW + 3
        const bw = Math.max(2, barW - 6)
        const bh = (b.total / maxBar) * plotH
        const by = y1 - bh
        return `<rect x="${bx.toFixed(2)}" y="${by.toFixed(2)}" width="${bw.toFixed(2)}" height="${bh.toFixed(2)}" fill="${compBar}" stroke="#10b981" stroke-width="1.15"/>`
      }).join('')
    : ''

  // Reference lines: Nominal, Q50, Q05
  const markerLine = (val: number | null, label: string, color: string, dash: string, yLabelOffset: number) => {
    if (val === null || !Number.isFinite(val)) return ''
    const mx = sx(val)
    return `<line x1="${mx.toFixed(2)}" y1="${y0}" x2="${mx.toFixed(2)}" y2="${y1}" stroke="${color}" stroke-width="1.4" ${dash}/><text x="${(mx + 3).toFixed(2)}" y="${y0 + yLabelOffset}" fill="${color}" font-size="9.5" font-weight="600">${escapeXml(label)} ${fmtMetric(val, 3)}</text>`
  }
  const markersXml =
    markerLine(report.nominalValue, 'Nom', dark ? '#f8fafc' : '#0f172a', '', 12) +
    markerLine(primaryStage.quantiles.p50, 'Q50', dark ? '#fbbf24' : '#b45309', 'stroke-dasharray="4 3"', 25) +
    markerLine(primaryStage.quantiles.p05, 'Q05', failBar, 'stroke-dasharray="2 2"', 38)

  // Non-evaluated / Error / Out-of-model honest denominator bucket on right
  const failedTrials = report.counts.error + report.counts.outOfModel + report.counts.other
  const errSlotXml = `<g transform="translate(724, ${y0})"><rect x="0" y="0" width="80" height="${plotH}" rx="5" fill="${dark ? '#172234' : '#f8fafc'}" stroke="${failedTrials > 0 ? failBar : axis}" stroke-dasharray="${failedTrials > 0 ? '' : '3 3'}"/><text x="40" y="22" text-anchor="middle" fill="${muted}" font-size="9.5" font-weight="600">Out/Err</text><text x="40" y="46" text-anchor="middle" fill="${failedTrials > 0 ? failBar : text}" font-size="16" font-weight="700">${failedTrials}</text><text x="40" y="64" text-anchor="middle" fill="${muted}" font-size="9">of ${report.requestedSamples}</text><text x="40" y="96" text-anchor="middle" fill="${muted}" font-size="9">Yield</text><text x="40" y="116" text-anchor="middle" fill="${primaryStage.passCount > 0 ? acceptStroke : failBar}" font-size="13" font-weight="700">${primaryStage.passCount}/${report.requestedSamples}</text><text x="40" y="132" text-anchor="middle" fill="${muted}" font-size="9.5">(${(primaryStage.passFraction * 100).toFixed(1)}%)</text></g>`

  const xTicksXml = [0, 0.25, 0.5, 0.75, 1].map(t => {
    const val = domainMin + t * (domainMax - domainMin)
    const tx = x0 + t * plotW
    return `<line x1="${tx.toFixed(2)}" y1="${y1}" x2="${tx.toFixed(2)}" y2="${y1 + 5}" stroke="${axis}"/><text x="${tx.toFixed(2)}" y="${y1 + 18}" text-anchor="middle" fill="${muted}" font-size="10">${fmtMetric(val, 3)}</text>`
  }).join('')

  const yTicksXml = [0, 0.5, 1].map(t => {
    const c = Math.round(t * maxBar)
    const ty = sy(c)
    return `<line x1="${x0 - 4}" y1="${ty.toFixed(2)}" x2="${x0}" y2="${ty.toFixed(2)}" stroke="${axis}"/><text x="${x0 - 8}" y="${(ty + 3.5).toFixed(2)}" text-anchor="end" fill="${muted}" font-size="10">${c}</text>`
  }).join('')

  const plottedCount = primaryStage.values.length
  const headerTitle = `${report.metricLabel} · ${report.tier} budget (plotted ${plottedCount} of ${report.requestedSamples} values · seed ${report.seed})`
  const subSummary = useComp
    ? `As-Built yield ${report.asBuilt.passCount}/${report.requestedSamples} (${(report.asBuilt.passFraction * 100).toFixed(1)}%) → Compensated ${report.compensated!.passCount}/${report.requestedSamples} (${(report.compensated!.passFraction * 100).toFixed(1)}%)`
    : `Yield ${report.asBuilt.passCount}/${report.requestedSamples} (${(report.asBuilt.passFraction * 100).toFixed(1)}%) · Q05=${fmtMetric(report.asBuilt.quantiles.p05, 4)} · Q50=${fmtMetric(report.asBuilt.quantiles.p50, 4)}`

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="${bg}"/><g font-family="Inter,'Segoe UI',system-ui,sans-serif"><text x="24" y="24" fill="${text}" font-size="12.5" font-weight="700">${escapeXml(headerTitle)}</text><text x="24" y="42" fill="${muted}" font-size="10.5">${escapeXml(subSummary)}</text>${bandXml}<path d="M${x0} ${y0}V${y1}H${x1}" fill="none" stroke="${axis}" stroke-width="1.2"/>${asBuiltBarsXml}${compBarsXml}${markersXml}${xTicksXml}${yTicksXml}${errSlotXml}<text x="${((x0 + x1) / 2).toFixed(2)}" y="${y1 + 38}" text-anchor="middle" fill="${text}" font-size="11">${escapeXml(report.metricLabel)}${report.unit ? ` (${escapeXml(report.unit)})` : ''}</text><text x="24" y="${H - 12}" fill="${muted}" font-size="9.5">Task ${escapeXml(report.taskId)} · input SHA-256 ${escapeXml(report.inputSha256.slice(0, 16))} · PCG64 deterministic Monte Carlo</text></g></svg>`
}

export function renderSensitivityTornadoSvg(
  report: ToleranceNormalizedReport,
  options?: { theme?: 'light' | 'dark' },
): string {
  const rows = (report.sensitivityRows ?? []).slice(0, 16)
  if (report.kind !== 'sensitivity' || rows.length === 0) {
    throw new Error('Report does not contain finite-difference sensitivity rows.')
  }
  const theme = options?.theme ?? 'light'
  const dark = theme === 'dark'
  const bg = dark ? '#101826' : '#ffffff'
  const text = dark ? '#e2e8f0' : '#1e293b'
  const muted = dark ? '#94a3b8' : '#64748b'
  const linCol = dark ? '#38bdf8' : '#2563eb'
  const quadCol = dark ? '#fb923c' : '#d97706'

  const maxTaylor = Math.max(1e-9, ...rows.map(r => r.taylorChangeAtScale ?? 0))
  const W = 820
  const rowH = 26
  const topY = 58
  const H = topY + rows.length * rowH + 54
  const barX0 = 250
  const barMaxW = 420

  const rowsXml = rows.map((r, i) => {
    const y = topY + i * rowH
    const linW = ((r.linearTerm ?? 0) / maxTaylor) * barMaxW
    const quadW = ((r.quadraticTerm ?? 0) / maxTaylor) * barMaxW
    const flagText = r.flags.length > 0 ? ` [${r.flags.join(',')}]` : ''
    return `<g><text x="${barX0 - 10}" y="${y + 15}" text-anchor="end" fill="${text}" font-size="10.5">${escapeXml(r.label.slice(0, 34))}</text><rect x="${barX0}" y="${y + 4}" width="${Math.max(1, linW).toFixed(2)}" height="14" fill="${linCol}" rx="2"/><rect x="${(barX0 + linW).toFixed(2)}" y="${y + 4}" width="${Math.max(0, quadW).toFixed(2)}" height="14" fill="${quadCol}" rx="2"/><text x="${(barX0 + linW + quadW + 7).toFixed(2)}" y="${y + 15}" fill="${muted}" font-size="10">${fmtMetric(r.taylorChangeAtScale, 5)}${escapeXml(flagText)}</text></g>`
  }).join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="${bg}"/><g font-family="Inter,'Segoe UI',system-ui,sans-serif"><text x="24" y="24" fill="${text}" font-size="12.5" font-weight="700">Sensitivity Tornado · ${escapeXml(report.metricLabel)} · Taylor impact |D|·s + ½|f&apos;&apos;|·s²</text><text x="24" y="42" fill="${muted}" font-size="10.5">Nominal = ${fmtMetric(report.nominalValue, 4)} ${escapeXml(report.unit)} · Blue = 1st-order linear |D|·s · Amber = 2nd-order quadratic ½|f&apos;&apos;|·s²</text><line x1="${barX0}" y1="${topY - 4}" x2="${barX0}" y2="${topY + rows.length * rowH}" stroke="${muted}" stroke-width="1"/>${rowsXml}<text x="24" y="${H - 12}" fill="${muted}" font-size="9.5">Task ${escapeXml(report.taskId)} · input SHA-256 ${escapeXml(report.inputSha256.slice(0, 16))}</text></g></svg>`
}
