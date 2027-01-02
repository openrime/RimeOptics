import { evalSurfaceSagMm, evalSurfaceSlopeDr, resolveConfigurationDoc } from './prototype-layout'

export type GlassMassBasis = 'DECLARED_DENSITY' | 'CATEGORY_REFERENCE_ESTIMATE'

export interface ElementPhysicalRow {
  id: string
  componentId: string
  memberId: string | null
  elementIndex: number
  materialId: string
  category: 'crown' | 'flint' | 'polymer' | 'cover' | 'mirror'
  clearDiameterMm: number
  outerDiameterMm: number
  centerThicknessMm: number
  edgeThicknessMm: number
  minThicknessMm: number
  aspectRatioDToCt: number
  frontRadiusMm: number | null
  backRadiusMm: number | null
  maxDiameterTo2R: number
  maxSlopeAngleDeg: number
  steepWarning: boolean
  edgeCrossoverWarning: boolean
  bareVolumeMm3: number
  bareVolumeCm3: number
  blankVolumeMm3: number
  blankVolumeCm3: number
  densityGCm3: number
  massBasis: GlassMassBasis
  bareMassG: number
  blankMassG: number
  aspheric: boolean
  cemented: boolean
}

export interface AxialAirGapRow {
  fromElementId: string
  toElementId: string
  axialCenterGapMm: number
  negativeGapWarning: boolean
}

export interface FirstPrinciplesLedger {
  available: boolean
  configurationId: string | null
  elementCount: number
  elements: ElementPhysicalRow[]
  airGaps: AxialAirGapRow[]
  airGapsApplicable?: boolean
  airGapsReason?: string | null
  totals: {
    bareVolumeCm3: number
    blankVolumeCm3: number
    bareMassG: number
    blankMassG: number
    hasEstimatedDensity: boolean
    steepElementCount: number
    thinOrCrossoverCount: number
  }
  solidsStatus: string | null
  solidsValid: boolean | null
  solidsIssues: { code: string; message: string; elementId?: string }[]
}

export type DfxRuleOutcome =
  | 'PASS'
  | 'ADVISORY'
  | 'MANUAL_REVIEW'
  | 'FAIL'
  | 'NOT_EVALUATED'
  | 'NOT_APPLICABLE'
  | 'UNKNOWN'

export interface DfxRuleFindingRow {
  ruleId: string
  family: string
  subjectId: string
  subjectKind: string
  title: string
  status: DfxRuleOutcome
  metricId: string | null
  metricValue: string | null
  metricUnit: string | null
  comparator: string | null
  limitValue: string | null
  policy: string | null
  process: string | null
  message: string
}

export interface DfxNormalizedReport {
  taskId: string
  inputSha256: string
  configurationId: string | null
  execution: 'completed' | 'failed'
  exitCode: number | null
  error: string | null
  profileId: string
  profileVersion: string
  profileStatus: string
  worstStatus: string
  familyStatuses: Record<string, string>
  counts: Record<string, number>
  notices: string[]
  findings: DfxRuleFindingRow[]
  ledger: FirstPrinciplesLedger
}

export type SweepParamKind =
  | 'surface_radius'
  | 'surface_vertex_z'
  | 'surface_conic'
  | 'surface_asphere'
  | 'component_axial'
  | 'component_decenter_x'
  | 'component_decenter_y'
  | 'component_tilt_x'
  | 'component_tilt_y'

export interface SweepAxisSpec {
  name: string
  label: string
  unit: string
  kind: SweepParamKind
  start: number
  stop: number
  count: number
  modelId?: string
  surfaceIndex?: number
  nominalValue?: number
  instanceId?: string
}

export interface SweepSpecConfig {
  mode: 'kit-targets' | 'sensor-mtf'
  targetId?: string
  sense: 'maximize' | 'minimize'
  axes: SweepAxisSpec[]
  mtf: {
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
}

export interface SweepSamplePoint {
  sampleIndex: number
  x: number
  y?: number
  value: number | null
  outcome: 'PASS' | 'FAIL' | 'OUT_OF_MODEL' | 'ERROR' | 'OTHER'
  feasible: boolean
}

export interface SweepNormalizedReport {
  taskId: string
  mode: 'kit-targets' | 'sensor-mtf'
  dimensions: 1 | 2
  inputSha256: string
  execution: 'completed' | 'failed'
  exitCode: number | null
  error: string | null
  metricId: string
  metricLabel: string
  unit: string
  sense: 'maximize' | 'minimize'
  bounds: { minimum: number | null; maximum: number | null }
  requestedSamples: number
  evaluatedSamples: number
  counts: { pass: number; fail: number; outOfModel: number; error: number }
  axes: { name: string; label: string; unit: string; values: number[] }[]
  samples: SweepSamplePoint[]
  bestSample: SweepSamplePoint | null
  config: SweepSpecConfig
}

export interface GenericOptimizeVariableSpec {
  name: string
  label: string
  unit: string
  kind: SweepParamKind
  enabled: boolean
  min: number
  max: number
  nominal: number
  scale: number
  modelId?: string
  surfaceIndex?: number
  asphereIndex?: number
  instanceId?: string
}

export interface GenericOptimizeConfig {
  method: 'trf' | 'slsqp'
  maxEvaluations: number
  objectiveTargetId: string
  objectiveGoal: number
  objectiveScale: number
  variables: GenericOptimizeVariableSpec[]
}

export type OptimizeParaxialQuantity =
  | 'efl_mm'
  | 'bfl_mm'
  | 'ffd_mm'
  | 'front_principal_plane_mm'
  | 'rear_principal_plane_mm'

export type OptimizeSolidsQuantity =
  | 'min_thickness_mm'
  | 'edge_thickness_mm'
  | 'centre_thickness_mm'
  | 'clear_aperture_min_thickness_mm'

export type OptimizeObjectiveSource =
  | { target: string }
  | {
      paraxial: {
        components: string[]
        wavelength_nm: number
        quantity: OptimizeParaxialQuantity
        axis?: 'X' | 'Y'
        source_id?: string
      }
    }
  | {
      solids: {
        quantity: OptimizeSolidsQuantity
        component?: string
        member?: string
      }
    }

export type OptimizeConstraintSource =
  | OptimizeObjectiveSource
  | { rays: { target: string } }
  | {
      mtf: {
        observation: string
        frequency_cyc_per_mm: number
        direction?: 'tangential' | 'sagittal'
        source_id?: string
        wavelength_nm?: number
        quantity_id?: string
      }
    }

export interface CustomOptimizeObjectiveSpec {
  name: string
  source: OptimizeObjectiveSource
  goal: number
  scale: number
  weight?: number
}

export interface CustomOptimizeConstraintSpec {
  name: string
  source: OptimizeConstraintSource
  minimum?: number
  maximum?: number
  scale: number
}

export interface CustomOptimizeImagingRequest {
  launch_grid?: number
  include_psf_map?: boolean
  fields?: string[]
  wavelengths_nm?: number[]
}

export interface CustomOptimizeConfig {
  method: 'trf' | 'slsqp'
  maxEvaluations: number
  aggregation?: 'sum_squares' | 'sum_abs' | 'max_abs'
  rayLoss?: 'infeasible' | 'report'
  configuration?: string
  imaging?: CustomOptimizeImagingRequest
  variables: GenericOptimizeVariableSpec[]
  objectives: CustomOptimizeObjectiveSpec[]
  constraints?: CustomOptimizeConstraintSpec[]
  includeDeclaredTargetConstraints?: boolean
}

const SAFE_ID_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^([^A-Za-z_])/, '_$1')
  return (cleaned || 'p_0').slice(0, 64)
}

function makeUniqueIdGen(): (base: string) => string {
  const used = new Set<string>()
  return (base: string) => {
    const clean = sanitizeId(base)
    let cand = clean
    let k = 2
    while (used.has(cand)) {
      const suffix = `_${k++}`
      cand = `${clean.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`
    }
    used.add(cand)
    return cand
  }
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

function isAir(med: unknown): boolean {
  if (typeof med !== 'string') return true
  const s = med.trim().toLowerCase()
  return s === '' || s === 'air' || s === 'vacuum' || s === 'none'
}

function resolveMaterialDensityAndCategory(
  materialId: string,
  matEntry: any,
  isFlatThinPlate: boolean,
  isReflective: boolean,
): { category: ElementPhysicalRow['category']; densityGCm3: number; basis: GlassMassBasis } {
  const declared = Number(matEntry?.density_g_cm3 ?? matEntry?.properties?.density_g_cm3)
  const hay = `${materialId} ${matEntry?.display_name ?? ''} ${matEntry?.basis ?? ''}`.toUpperCase()
  let category: ElementPhysicalRow['category'] = 'crown'
  let fallbackDensity = 2.51 // typical crown / N-BK7 class reference density (g/cm³)

  if (isReflective) {
    category = 'mirror'
    fallbackDensity = 2.53
  } else if (/\b(POLYMER|PMMA|PC|POLYCARBONATE|COP|COC|ZEONEX|APEL|APL|OKP|EP\d|E48R|RESIN|PLASTIC|ACRYLIC)\b/.test(hay)) {
    category = 'polymer'
    fallbackDensity = 1.18
  } else if (isFlatThinPlate || /\b(SILICA|FUSED|QUARTZ|SIO2)\b/.test(hay)) {
    category = isFlatThinPlate ? 'cover' : 'crown'
    fallbackDensity = 2.20
  } else if (/\b(FLINT|SF\d|N-SF|H-ZF|ZF\d|FD\d|TIH|LASF|N-LASF|H-ZLAF|TAFD|PBH|F\d)\b/.test(hay)) {
    category = 'flint'
    fallbackDensity = 3.60
  }

  if (Number.isFinite(declared) && declared > 0.2 && declared < 30) {
    return { category, densityGCm3: declared, basis: 'DECLARED_DENSITY' }
  }
  return { category, densityGCm3: fallbackDensity, basis: 'CATEGORY_REFERENCE_ESTIMATE' }
}

/**
 * Integrates exact rotational solid volume V = 2π ∫_0^{R_edge} max(0, z_back(r) - z_front(r)) r dr
 * using composite Simpson's rule over exact spherical/conic/even-aspheric sag + flat mechanical rim.
 */
export function integrateElementRevolutionVolumeMm3(
  front: { vertexZMm: number; radiusMm: number | null; conic: number; aspheres: readonly number[]; clearRadiusMm: number },
  back: { vertexZMm: number; radiusMm: number | null; conic: number; aspheres: readonly number[]; clearRadiusMm: number },
  edgeRadiusMm: number,
): { bareVolumeMm3: number; blankVolumeMm3: number; minThicknessMm: number; edgeThicknessMm: number } {
  const safeClearR = (s: typeof front) => {
    let r = Math.max(0.05, s.clearRadiusMm)
    if (s.radiusMm !== null && Math.abs(s.radiusMm) > 1e-9 && 1 + s.conic > 0) {
      const c = 1 / s.radiusMm
      const lim = 0.9999 / Math.sqrt((1 + s.conic) * c * c)
      if (r > lim) r = lim
    }
    return r
  }
  const fClear = safeClearR(front)
  const bClear = safeClearR(back)
  const outerR = Math.max(edgeRadiusMm, fClear, bClear)

  const zFront = (r: number) => {
    const rc = Math.min(r, fClear)
    return front.vertexZMm + evalSurfaceSagMm(rc, front.radiusMm, front.conic, front.aspheres)
  }
  const zBack = (r: number) => {
    const rc = Math.min(r, bClear)
    return back.vertexZMm + evalSurfaceSagMm(rc, back.radiusMm, back.conic, back.aspheres)
  }

  const N = 128 // even panel count for composite Simpson rule
  const h = outerR / N
  let simpsonSum = 0
  let minThick = Infinity
  let zMin = Infinity
  let zMax = -Infinity

  for (let i = 0; i <= N; i++) {
    const r = i * h
    const zf = zFront(r)
    const zb = zBack(r)
    if (zf < zMin) zMin = zf
    if (zb < zMin) zMin = zb
    if (zf > zMax) zMax = zf
    if (zb > zMax) zMax = zb
    const rawThick = zb - zf
    if (rawThick < minThick) minThick = rawThick
    const clampedThick = Math.max(0, rawThick)
    const weight = i === 0 || i === N ? 1 : i % 2 === 1 ? 4 : 2
    simpsonSum += weight * clampedThick * r
  }

  const bareVolumeMm3 = Math.max(0, 2 * Math.PI * (h / 3) * simpsonSum)
  const blankSpan = Math.max(0, zMax - zMin)
  const blankVolumeMm3 = Math.PI * outerR * outerR * blankSpan
  const edgeThicknessMm = zBack(outerR) - zFront(outerR)

  return {
    bareVolumeMm3,
    blankVolumeMm3,
    minThicknessMm: Number.isFinite(minThick) ? minThick : 0,
    edgeThicknessMm,
  }
}

type Vec3 = [number, number, number]
type QuatWxyz = [number, number, number, number]

function parsePoseVec3(v: unknown): Vec3 {
  if (Array.isArray(v) && v.length === 3 && v.every(x => Number.isFinite(Number(x)))) {
    return [Number(v[0]), Number(v[1]), Number(v[2])]
  }
  return [0, 0, 0]
}

function parsePoseQuat(v: unknown): QuatWxyz {
  if (Array.isArray(v) && v.length === 4 && v.every(x => Number.isFinite(Number(x)))) {
    const [w, x, y, z] = v.map(Number) as QuatWxyz
    const n = Math.hypot(w, x, y, z)
    if (n > 1e-12) return [w / n, x / n, y / n, z / n]
  }
  return [1, 0, 0, 0]
}

function multiplyPoseQuat(a: QuatWxyz, b: QuatWxyz): QuatWxyz {
  const [aw, ax, ay, az] = a
  const [bw, bx, by, bz] = b
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ]
}

function rotatePoseVec(q: QuatWxyz, v: Vec3): Vec3 {
  const [w, x, y, z] = q
  const [vx, vy, vz] = v
  const tx = 2 * (y * vz - z * vy)
  const ty = 2 * (z * vx - x * vz)
  const tz = 2 * (x * vy - y * vx)
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ]
}

function addPoseVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function subPoseVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function dotPoseVec(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function buildFirstPrinciplesLedger(
  docOrText: unknown,
  options?: { configurationId?: string | null; solidsReport?: any },
): FirstPrinciplesLedger {
  const rawDoc = parseDoc(docOrText)
  if (!rawDoc || rawDoc.schema !== 'opensci.project') {
    return {
      available: false,
      configurationId: options?.configurationId ?? null,
      elementCount: 0,
      elements: [],
      airGaps: [],
      airGapsApplicable: true,
      airGapsReason: null,
      totals: {
        bareVolumeCm3: 0,
        blankVolumeCm3: 0,
        bareMassG: 0,
        blankMassG: 0,
        hasEstimatedDensity: false,
        steepElementCount: 0,
        thinOrCrossoverCount: 0,
      },
      solidsStatus: null,
      solidsValid: null,
      solidsIssues: [],
    }
  }

  const configs = Array.isArray(rawDoc.configurations) ? rawDoc.configurations : []
  const resolvedCfgId = configs.length > 0
    ? (options?.configurationId && configs.some((c: any) => c?.configuration_id === options.configurationId)
        ? options.configurationId
        : String(configs[0]?.configuration_id ?? ''))
    : null
  const doc = resolveConfigurationDoc(rawDoc, resolvedCfgId)

  const matMap = new Map<string, any>()
  for (const m of [...(doc.model_materials ?? []), ...(doc.materials ?? [])]) {
    if (typeof m?.material_id === 'string') matMap.set(m.material_id, m)
  }
  const modelMap = new Map<string, any>()
  for (const m of doc.optical_models ?? []) {
    if (typeof m?.model_id === 'string' && m.model) modelMap.set(m.model_id, m)
  }

  const solidsReport = options?.solidsReport
  const solidsGapMap = new Map<string, any>()
  let solidsStatus: string | null = null
  let solidsValid: boolean | null = null
  const solidsIssues: { code: string; message: string; elementId?: string }[] = []

  if (solidsReport && solidsReport.schema === 'opensci.optical_solids_report') {
    solidsStatus = String(solidsReport.status ?? 'UNKNOWN')
    const rawIss = Array.isArray(solidsReport.issues) ? solidsReport.issues : []
    solidsValid = solidsStatus === 'VALID' && rawIss.length === 0
    for (const iss of rawIss.slice(0, 24)) {
      solidsIssues.push({
        code: String(iss?.code ?? 'ISSUE'),
        message: String(iss?.message ?? JSON.stringify(iss)),
        ...(typeof iss?.instance_id === 'string' ? { elementId: iss.instance_id } : {}),
      })
    }
    for (const el of solidsReport.elements ?? []) {
      const prefix = `${el?.instance_id ?? ''}::${el?.member_id ?? ''}`
      for (const [gIdx, gap] of (el?.gaps ?? []).entries()) {
        solidsGapMap.set(`${prefix}::${gIdx}`, gap)
      }
    }
  }

  const elements: ElementPhysicalRow[] = []
  const worldElementSpans: {
    id: string
    frontCenterWorld: Vec3
    backCenterWorld: Vec3
    axisWorld: Vec3
    outerRadiusMm: number
    reflective: boolean
  }[] = []

  for (const comp of doc.components ?? []) {
    if (!comp || typeof comp.instance_id !== 'string' || !comp.optical_model_id) continue
    const topEntry = modelMap.get(comp.optical_model_id)
    if (!topEntry?.model) continue
    const cPos = parsePoseVec3(comp.nominal_pose?.position_mm)
    const cQuat = parsePoseQuat(comp.nominal_pose?.quaternion_wxyz)

    const seqUnits: { memberId: string | null; model: any; worldPos: Vec3; worldQuat: QuatWxyz }[] = []
    if (topEntry.model.model_kind === 'COMPOUND' && Array.isArray(topEntry.model.members)) {
      for (const mem of topEntry.model.members) {
        const child = typeof mem?.model_id === 'string' ? modelMap.get(mem.model_id) : null
        if (child?.model?.model_kind === 'SURFACE_SEQUENCE') {
          const mPos = parsePoseVec3(mem.pose?.position_mm)
          const mQuat = parsePoseQuat(mem.pose?.quaternion_wxyz)
          seqUnits.push({
            memberId: typeof mem.member_id === 'string' ? mem.member_id : null,
            model: child.model,
            worldPos: addPoseVec(cPos, rotatePoseVec(cQuat, mPos)),
            worldQuat: multiplyPoseQuat(cQuat, mQuat),
          })
        }
      }
    } else if (topEntry.model.model_kind === 'SURFACE_SEQUENCE') {
      seqUnits.push({ memberId: null, model: topEntry.model, worldPos: cPos, worldQuat: cQuat })
    }

    for (const unit of seqUnits) {
      const surfs: any[] = Array.isArray(unit.model.surfaces) ? unit.model.surfaces : []
      const media: string[] = Array.isArray(unit.model.media) ? unit.model.media.map(String) : []
      if (surfs.length < 2) continue
      const maxClear = Math.max(0.5, ...surfs.map(s => Number(s?.clear_radius_mm) || 0))
      const edgeR = Math.max(maxClear, Number(unit.model.edge_radius_mm) || maxClear)

      const nonAirGapCount = media.filter(m => !isAir(m)).length
      for (let gIdx = 0; gIdx < surfs.length - 1; gIdx++) {
        const med = media[gIdx] ?? 'air'
        if (isAir(med)) continue
        const sf = surfs[gIdx]!
        const sb = surfs[gIdx + 1]!
        const parseSurf = (s: any) => {
          const rawR = s?.radius_mm !== null && s?.radius_mm !== undefined ? Number(s.radius_mm) : null
          const radiusMm = rawR !== null && Number.isFinite(rawR) && Math.abs(rawR) > 1e-9 ? rawR : null
          const conic = Number.isFinite(Number(s?.conic)) ? Number(s.conic) : 0
          const aspheres: number[] = Array.isArray(s?.aspheric_coefficients)
            ? s.aspheric_coefficients.map((x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : 0))
            : []
          const clearRadiusMm = Math.max(0.1, Number(s?.clear_radius_mm) || maxClear)
          const vertexZMm = Number(s?.vertex_z_mm) || 0
          const reflective = String(s?.traced ?? '').toUpperCase() === 'REFLECTED'
          return { vertexZMm, radiusMm, conic, aspheres, clearRadiusMm, reflective }
        }
        const f = parseSurf(sf)
        const b = parseSurf(sb)
        const vol = integrateElementRevolutionVolumeMm3(f, b, edgeR)
        const solidGap = solidsGapMap.get(`${comp.instance_id}::${unit.memberId ?? ''}::${gIdx}`)

        const ct = typeof solidGap?.centre_thickness_mm === 'number'
          ? solidGap.centre_thickness_mm
          : Math.abs(b.vertexZMm - f.vertexZMm)
        const et = typeof solidGap?.edge_thickness_mm === 'number'
          ? solidGap.edge_thickness_mm
          : vol.edgeThicknessMm
        const minT = typeof solidGap?.min_thickness_mm === 'number'
          ? solidGap.min_thickness_mm
          : vol.minThicknessMm

        const clearD = 2 * Math.max(f.clearRadiusMm, b.clearRadiusMm)
        const outerD = 2 * edgeR
        const d2rFront = f.radiusMm !== null ? (2 * f.clearRadiusMm) / (2 * Math.abs(f.radiusMm)) : 0
        const d2rBack = b.radiusMm !== null ? (2 * b.clearRadiusMm) / (2 * Math.abs(b.radiusMm)) : 0
        const maxD2R = Math.max(d2rFront, d2rBack)

        const maxSlopeFor = (s: ReturnType<typeof parseSurf>) => {
          let rEval = s.clearRadiusMm
          if (s.radiusMm !== null && 1 + s.conic > 0) {
            const c = 1 / s.radiusMm
            rEval = Math.min(rEval, 0.9995 / Math.sqrt((1 + s.conic) * c * c))
          }
          let maxSlope = 0
          for (let k = 1; k <= 16; k++) {
            const rk = (rEval * k) / 16
            maxSlope = Math.max(maxSlope, Math.abs(evalSurfaceSlopeDr(rk, s.radiusMm, s.conic, s.aspheres)))
          }
          return (Math.atan(maxSlope) * 180) / Math.PI
        }
        const maxSlopeAngleDeg = Math.max(maxSlopeFor(f), maxSlopeFor(b))

        const isFlatPlate = f.radiusMm === null && b.radiusMm === null && !f.aspheres.some(Boolean) && !b.aspheres.some(Boolean) && ct <= 4.0
        const matInfo = resolveMaterialDensityAndCategory(med, matMap.get(med), isFlatPlate, f.reflective || b.reflective)

        const bareCm3 = vol.bareVolumeMm3 / 1000
        const blankCm3 = vol.blankVolumeMm3 / 1000
        const bareMassG = bareCm3 * matInfo.densityGCm3
        const blankMassG = blankCm3 * matInfo.densityGCm3

        const elemId = `${comp.instance_id}${unit.memberId ? `/${unit.memberId}` : ''}${nonAirGapCount > 1 ? `:G${gIdx + 1}` : ''}`
        const aspheric = f.aspheres.some(Boolean) || b.aspheres.some(Boolean) || Math.abs(f.conic) > 0 || Math.abs(b.conic) > 0
        const cemented = (gIdx > 0 && !isAir(media[gIdx - 1])) || (gIdx + 1 < media.length && !isAir(media[gIdx + 1]))

        elements.push({
          id: elemId,
          componentId: comp.instance_id,
          memberId: unit.memberId,
          elementIndex: elements.length + 1,
          materialId: med,
          category: matInfo.category,
          clearDiameterMm: Number(clearD.toFixed(4)),
          outerDiameterMm: Number(outerD.toFixed(4)),
          centerThicknessMm: Number(ct.toFixed(4)),
          edgeThicknessMm: Number(et.toFixed(4)),
          minThicknessMm: Number(minT.toFixed(4)),
          aspectRatioDToCt: ct > 1e-6 ? Number((outerD / ct).toFixed(3)) : 0,
          frontRadiusMm: f.radiusMm,
          backRadiusMm: b.radiusMm,
          maxDiameterTo2R: Number(maxD2R.toFixed(4)),
          maxSlopeAngleDeg: Number(maxSlopeAngleDeg.toFixed(2)),
          steepWarning: maxD2R >= 0.85 || maxSlopeAngleDeg >= 55,
          edgeCrossoverWarning: minT <= 0.15 || et <= 0.15,
          bareVolumeMm3: Number(vol.bareVolumeMm3.toFixed(3)),
          bareVolumeCm3: Number(bareCm3.toFixed(6)),
          blankVolumeMm3: Number(vol.blankVolumeMm3.toFixed(3)),
          blankVolumeCm3: Number(blankCm3.toFixed(6)),
          densityGCm3: matInfo.densityGCm3,
          massBasis: matInfo.basis,
          bareMassG: Number(bareMassG.toFixed(4)),
          blankMassG: Number(blankMassG.toFixed(4)),
          aspheric,
          cemented,
        })

        const frontWorld = addPoseVec(unit.worldPos, rotatePoseVec(unit.worldQuat, [0, 0, f.vertexZMm]))
        const backWorld = addPoseVec(unit.worldPos, rotatePoseVec(unit.worldQuat, [0, 0, b.vertexZMm]))
        const axisWorld = rotatePoseVec(unit.worldQuat, [0, 0, 1])
        worldElementSpans.push({
          id: elemId,
          frontCenterWorld: frontWorld,
          backCenterWorld: backWorld,
          axisWorld,
          outerRadiusMm: edgeR,
          reflective: f.reflective || b.reflective,
        })
      }
    }
  }

  let airGapsApplicable = true
  let airGapsReason: string | null = null
  const airGaps: AxialAirGapRow[] = []

  if (worldElementSpans.length >= 2) {
    // Determine common reference optical axis from the first element (preferring +Z orientation when collinear with Z)
    let refAxis = worldElementSpans[0]!.axisWorld
    if (Math.abs(refAxis[2]) > 0.999) {
      refAxis = [0, 0, 1]
    } else {
      const len = Math.hypot(refAxis[0], refAxis[1], refAxis[2]) || 1
      refAxis = [refAxis[0] / len, refAxis[1] / len, refAxis[2] / len]
      if (refAxis[2] < -1e-6 || (Math.abs(refAxis[2]) <= 1e-6 && refAxis[0] < 0)) {
        refAxis = [-refAxis[0], -refAxis[1], -refAxis[2]]
      }
    }
    const refOrigin = worldElementSpans[0]!.frontCenterWorld
    const COS_5_DEG = Math.cos((5 * Math.PI) / 180)

    for (const sp of worldElementSpans) {
      // Collinear (including 180-deg flipped lenses where dot = -1!) vs folded/tilted elements
      if (Math.abs(dotPoseVec(sp.axisWorld, refAxis)) < COS_5_DEG || sp.reflective) {
        airGapsApplicable = false
        airGapsReason = 'Folded, reflective, or non-coaxial 3D element orientations; 1D shared-axis center air gaps are not applicable.'
        break
      }
      const midWorld: Vec3 = [
        0.5 * (sp.frontCenterWorld[0] + sp.backCenterWorld[0]),
        0.5 * (sp.frontCenterWorld[1] + sp.backCenterWorld[1]),
        0.5 * (sp.frontCenterWorld[2] + sp.backCenterWorld[2]),
      ]
      const rel = subPoseVec(midWorld, refOrigin)
      const axial = dotPoseVec(rel, refAxis)
      const perpX = rel[0] - axial * refAxis[0]
      const perpY = rel[1] - axial * refAxis[1]
      const perpZ = rel[2] - axial * refAxis[2]
      const lateralOffset = Math.hypot(perpX, perpY, perpZ)
      if (lateralOffset > Math.max(0.5, sp.outerRadiusMm * 0.5)) {
        airGapsApplicable = false
        airGapsReason = 'Elements do not share a common optical axis (significant lateral offset); 1D axial air gaps are not applicable.'
        break
      }
    }

    if (airGapsApplicable) {
      const projected = worldElementSpans.map(sp => {
        const sA = dotPoseVec(subPoseVec(sp.frontCenterWorld, refOrigin), refAxis)
        const sB = dotPoseVec(subPoseVec(sp.backCenterWorld, refOrigin), refAxis)
        return {
          id: sp.id,
          zFrontWorld: Math.min(sA, sB),
          zBackWorld: Math.max(sA, sB),
        }
      })
      projected.sort((a, b) => a.zFrontWorld - b.zFrontWorld || a.zBackWorld - b.zBackWorld)
      for (let i = 0; i < projected.length - 1; i++) {
        const cur = projected[i]!
        const nxt = projected[i + 1]!
        const gap = nxt.zFrontWorld - cur.zBackWorld
        // Skip zero-gap cemented interfaces
        if (Math.abs(gap) < 1e-5) continue
        airGaps.push({
          fromElementId: cur.id,
          toElementId: nxt.id,
          axialCenterGapMm: Number(gap.toFixed(4)),
          negativeGapWarning: gap < -1e-4,
        })
      }
    }
  }

  const bareVolumeCm3 = Number(elements.reduce((s, e) => s + e.bareVolumeCm3, 0).toFixed(5))
  const blankVolumeCm3 = Number(elements.reduce((s, e) => s + e.blankVolumeCm3, 0).toFixed(5))
  const bareMassG = Number(elements.reduce((s, e) => s + e.bareMassG, 0).toFixed(4))
  const blankMassG = Number(elements.reduce((s, e) => s + e.blankMassG, 0).toFixed(4))

  return {
    available: elements.length > 0,
    configurationId: resolvedCfgId,
    elementCount: elements.length,
    elements,
    airGaps,
    airGapsApplicable,
    airGapsReason,
    totals: {
      bareVolumeCm3,
      blankVolumeCm3,
      bareMassG,
      blankMassG,
      hasEstimatedDensity: elements.some(e => e.massBasis === 'CATEGORY_REFERENCE_ESTIMATE'),
      steepElementCount: elements.filter(e => e.steepWarning).length,
      thinOrCrossoverCount: elements.filter(e => e.edgeCrossoverWarning).length,
    },
    solidsStatus,
    solidsValid,
    solidsIssues,
  }
}

export function discoverProjectTunableParameters(docOrText: unknown): {
  hasTargets: boolean
  targets: { targetId: string; minimum: number | null; maximum: number | null; unit: string }[]
  observations: string[]
  lensComponents: string[]
  referenceWavelengthNm: number
  candidates: GenericOptimizeVariableSpec[]
} {
  const doc = parseDoc(docOrText)
  const rawTargets: any[] = Array.isArray(doc?.targets) ? doc.targets : []
  const targets = rawTargets
    .filter(t => typeof t?.target_id === 'string' && t.target_id.length > 0)
    .map(t => ({
      targetId: String(t.target_id),
      minimum: typeof t.minimum === 'number' && Number.isFinite(t.minimum) ? t.minimum : null,
      maximum: typeof t.maximum === 'number' && Number.isFinite(t.maximum) ? t.maximum : null,
      unit: typeof t.unit === 'string' ? t.unit : '',
    }))
  const observations: string[] = Array.isArray(doc?.observations)
    ? doc.observations.map((o: any) => String(o?.observation_id ?? '')).filter(Boolean)
    : []

  let refWl = 587.56
  for (const c of doc?.components ?? []) {
    const wl = Number(c?.source_model?.wavelength_nm)
    if (Number.isFinite(wl) && wl >= 200 && wl <= 15000) {
      refWl = wl
      break
    }
  }

  const uniqueId = makeUniqueIdGen()
  const candidates: GenericOptimizeVariableSpec[] = []
  const modelMap = new Map<string, any>()
  for (const m of doc?.optical_models ?? []) {
    if (typeof m?.model_id === 'string' && m.model) modelMap.set(m.model_id, m)
  }

  const seenModels = new Set<string>()
  const lensComponents: string[] = []
  for (const comp of doc?.components ?? []) {
    if (!comp || typeof comp.instance_id !== 'string' || comp.optical_role === 'source') continue
    const cid = comp.instance_id
    if (typeof comp.optical_model_id === 'string' && modelMap.has(comp.optical_model_id)) {
      lensComponents.push(cid)
    }

    if (typeof comp.optical_model_id === 'string' && modelMap.has(comp.optical_model_id)) {
      const top = modelMap.get(comp.optical_model_id)!
      const seqs: { modelId: string; prefix: string; model: any }[] = []
      if (top.model?.model_kind === 'COMPOUND' && Array.isArray(top.model.members)) {
        for (const mem of top.model.members) {
          const child = typeof mem?.model_id === 'string' ? modelMap.get(mem.model_id) : null
          if (child?.model?.model_kind === 'SURFACE_SEQUENCE') {
            seqs.push({ modelId: child.model_id, prefix: `${cid}/${mem.member_id ?? child.model_id}`, model: child.model })
          }
        }
      } else if (top.model?.model_kind === 'SURFACE_SEQUENCE') {
        seqs.push({ modelId: top.model_id, prefix: cid, model: top.model })
      }

      for (const sq of seqs) {
        if (seenModels.has(sq.modelId) || candidates.length >= 24) continue
        seenModels.add(sq.modelId)
        const surfs: any[] = Array.isArray(sq.model.surfaces) ? sq.model.surfaces : []
        const maxClear = Math.max(0.5, ...surfs.map(s => Number(s?.clear_radius_mm) || 0))
        for (let sIdx = 0; sIdx < surfs.length && candidates.length < 24; sIdx++) {
          const s = surfs[sIdx]
          const sid = String(s?.surface_id ?? `S${sIdx + 1}`)
          const rVal = s?.radius_mm !== null && s?.radius_mm !== undefined ? Number(s.radius_mm) : NaN
          if (Number.isFinite(rVal) && Math.abs(rVal) > maxClear * 1.08 && Math.abs(rVal) < 1e5) {
            const span = Math.max(0.4, Math.abs(rVal) * 0.12)
            // Keep bounds strictly away from hemisphere limit |R| > clearR * 1.05 and zero-crossing
            const safeMin = rVal > 0 ? Math.max(maxClear * 1.08, rVal - span) : rVal - span
            const safeMax = rVal > 0 ? rVal + span : Math.min(-maxClear * 1.08, rVal + span)
            if (safeMax > safeMin + 1e-4) {
              candidates.push({
                name: uniqueId(`R_${sq.prefix}_${sid}`),
                label: `${sq.prefix} ${sid} Radius R`,
                unit: 'mm',
                kind: 'surface_radius',
                enabled: candidates.length < 3,
                min: Number(safeMin.toPrecision(5)),
                max: Number(safeMax.toPrecision(5)),
                nominal: rVal,
                scale: Number((Math.abs(rVal) * 0.02).toPrecision(3)),
                modelId: sq.modelId,
                surfaceIndex: sIdx,
              })
            }
          }
          if (sIdx > 0 && candidates.length < 24) {
            const vz = Number(s?.vertex_z_mm)
            const prevVz = Number(surfs[sIdx - 1]?.vertex_z_mm)
            if (Number.isFinite(vz) && Number.isFinite(prevVz) && vz > prevVz + 0.3) {
              const halfSpan = Math.min(0.8, (vz - prevVz) * 0.22)
              candidates.push({
                name: uniqueId(`Z_${sq.prefix}_${sid}`),
                label: `${sq.prefix} ${sid} Vertex Z`,
                unit: 'mm',
                kind: 'surface_vertex_z',
                enabled: false,
                min: Number((vz - halfSpan).toPrecision(5)),
                max: Number((vz + halfSpan).toPrecision(5)),
                nominal: vz,
                scale: 0.05,
                modelId: sq.modelId,
                surfaceIndex: sIdx,
              })
            }
          }
        }
      }
    }

    if (candidates.length < 30) {
      candidates.push({
        name: uniqueId(`dz_${cid}`),
        label: `${cid} Axial Δz`,
        unit: 'mm',
        kind: 'component_axial',
        enabled: candidates.length === 0,
        min: -2.0,
        max: 2.0,
        nominal: 0,
        scale: 0.1,
        instanceId: cid,
      })
    }
  }

  return {
    hasTargets: targets.length > 0,
    targets,
    observations,
    lensComponents,
    referenceWavelengthNm: refWl,
    candidates,
  }
}

export function buildDefaultSweepConfig(docOrText: unknown): SweepSpecConfig {
  const disc = discoverProjectTunableParameters(docOrText)
  const mode: SweepSpecConfig['mode'] = disc.hasTargets ? 'kit-targets' : 'sensor-mtf'
  const firstObs = disc.observations[0] ?? 'sensor'
  const firstTarget = disc.targets[0]
  const sense: SweepSpecConfig['sense'] =
    mode === 'sensor-mtf'
      ? 'maximize'
      : firstTarget && firstTarget.maximum !== null && firstTarget.minimum === null
        ? 'minimize'
        : 'maximize'

  const c0 = disc.candidates.find(c => c.kind === 'component_axial') ?? disc.candidates[0]
  const axes: SweepAxisSpec[] = c0
    ? [
        {
          name: c0.name,
          label: c0.label,
          unit: c0.unit,
          kind: c0.kind,
          start: c0.kind.startsWith('component_') ? -0.5 : c0.min,
          stop: c0.kind.startsWith('component_') ? 0.5 : c0.max,
          count: 9,
          ...(c0.modelId !== undefined ? { modelId: c0.modelId } : {}),
          ...(c0.surfaceIndex !== undefined ? { surfaceIndex: c0.surfaceIndex } : {}),
          ...(c0.kind.startsWith('surface_') ? { nominalValue: c0.nominal } : {}),
          ...(c0.instanceId !== undefined ? { instanceId: c0.instanceId } : {}),
        },
      ]
    : []

  const wls = disc.referenceWavelengthNm >= 420 && disc.referenceWavelengthNm <= 680
    ? [486.13, 587.56, 656.27]
    : [disc.referenceWavelengthNm]

  return {
    mode,
    ...(firstTarget ? { targetId: firstTarget.targetId } : {}),
    sense,
    axes,
    mtf: {
      observationId: firstObs,
      frequencyCycPerMm: 30,
      minimumMtf: 0.45,
      maximumMtf: 1.0,
      fieldAnglesDeg: [0, 5, 8],
      wavelengthsNm: wls,
      referenceWavelengthNm: disc.referenceWavelengthNm >= 420 && disc.referenceWavelengthNm <= 680 ? 587.56 : disc.referenceWavelengthNm,
      pupilSamples: 33,
    },
  }
}

export function buildDefaultGenericOptimizeConfig(docOrText: unknown): GenericOptimizeConfig {
  const disc = discoverProjectTunableParameters(docOrText)
  const firstTarget = disc.targets[0]
  const goal = firstTarget
    ? firstTarget.minimum !== null && firstTarget.maximum !== null
      ? 0.5 * (firstTarget.minimum + firstTarget.maximum)
      : firstTarget.maximum !== null
        ? 0
        : (firstTarget.minimum ?? 0)
    : 0
  const scale = firstTarget
    ? Math.max(1e-5, Math.abs((firstTarget.maximum ?? firstTarget.minimum ?? 0.1) || 0.1) * 0.2)
    : 0.05

  return {
    method: 'trf',
    maxEvaluations: 40,
    objectiveTargetId: firstTarget?.targetId ?? '',
    objectiveGoal: goal,
    objectiveScale: Number(scale.toPrecision(3)),
    variables: disc.candidates,
  }
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

const SWEEP_KINDS: readonly SweepParamKind[] = [
  'surface_radius',
  'surface_vertex_z',
  'surface_conic',
  'surface_asphere',
  'component_axial',
  'component_decenter_x',
  'component_decenter_y',
  'component_tilt_x',
  'component_tilt_y',
]

const PARAXIAL_QUANTITIES: readonly OptimizeParaxialQuantity[] = [
  'efl_mm',
  'bfl_mm',
  'ffd_mm',
  'front_principal_plane_mm',
  'rear_principal_plane_mm',
]

const SOLIDS_QUANTITIES: readonly OptimizeSolidsQuantity[] = [
  'min_thickness_mm',
  'edge_thickness_mm',
  'centre_thickness_mm',
  'clear_aperture_min_thickness_mm',
]

function validateLocatorByKind(p: Record<string, unknown>, labelForErr: string): void {
  const kind = p.kind as SweepParamKind
  if (kind === 'surface_radius' || kind === 'surface_vertex_z' || kind === 'surface_conic' || kind === 'surface_asphere') {
    if (typeof p.modelId !== 'string' || !p.modelId.trim() || p.modelId.length > 128 || /[\x00-\x1f/\\]/.test(p.modelId)) {
      throw new Error(`Surface parameter '${labelForErr}' requires a valid modelId.`)
    }
    if (typeof p.surfaceIndex !== 'number' || !Number.isInteger(p.surfaceIndex) || p.surfaceIndex < 0 || p.surfaceIndex > 200) {
      throw new Error(`Surface parameter '${labelForErr}' requires a valid surfaceIndex.`)
    }
    if (kind === 'surface_asphere') {
      if (typeof p.asphereIndex !== 'number' || !Number.isInteger(p.asphereIndex) || p.asphereIndex < 0 || p.asphereIndex > 9) {
        throw new Error(`Asphere parameter '${labelForErr}' requires an integer asphereIndex in 0..9.`)
      }
    }
  } else {
    if (typeof p.instanceId !== 'string' || !p.instanceId.trim() || p.instanceId.length > 128 || /[\x00-\x1f/\\]/.test(p.instanceId)) {
      throw new Error(`Component parameter '${labelForErr}' requires a valid instanceId.`)
    }
  }
}

export function compileParameterOps(p: {
  kind: SweepParamKind
  modelId?: string
  surfaceIndex?: number
  asphereIndex?: number
  instanceId?: string
}): Record<string, unknown>[] {
  if (p.kind === 'surface_radius') {
    return [{ op: 'set_optical_model_value', model_id: p.modelId!, path: `/surfaces/${p.surfaceIndex!}/radius_mm`, value: '$value' }]
  }
  if (p.kind === 'surface_vertex_z') {
    return [{ op: 'set_optical_model_value', model_id: p.modelId!, path: `/surfaces/${p.surfaceIndex!}/vertex_z_mm`, value: '$value' }]
  }
  if (p.kind === 'surface_conic') {
    return [{ op: 'set_optical_model_value', model_id: p.modelId!, path: `/surfaces/${p.surfaceIndex!}/conic`, value: '$value' }]
  }
  if (p.kind === 'surface_asphere') {
    return [{ op: 'set_optical_model_value', model_id: p.modelId!, path: `/surfaces/${p.surfaceIndex!}/aspheric_coefficients/${p.asphereIndex!}`, value: '$value' }]
  }
  const cid = p.instanceId!
  if (p.kind === 'component_axial') {
    return [{ op: 'transform', selector: { ids: [cid] }, frame: { component: cid }, translation_mm: [0, 0, '$value'] }]
  }
  if (p.kind === 'component_decenter_x') {
    return [{ op: 'transform', selector: { ids: [cid] }, frame: { component: cid }, translation_mm: ['$value', 0, 0] }]
  }
  if (p.kind === 'component_decenter_y') {
    return [{ op: 'transform', selector: { ids: [cid] }, frame: { component: cid }, translation_mm: [0, '$value', 0] }]
  }
  if (p.kind === 'component_tilt_x') {
    return [{ op: 'transform', selector: { ids: [cid] }, frame: { component: cid }, pivot: 'frame_origin', rotation: { axis: [1, 0, 0], angle_deg: '$value' } }]
  }
  return [{ op: 'transform', selector: { ids: [cid] }, frame: { component: cid }, pivot: 'frame_origin', rotation: { axis: [0, 1, 0], angle_deg: '$value' } }]
}

export function validateSweepConfig(v: unknown): SweepSpecConfig {
  if (!isPlain(v)) throw new Error('Invalid parameter sweep configuration.')
  const allowedTop = new Set(['mode', 'targetId', 'sense', 'axes', 'mtf'])
  if (Object.keys(v).some(k => !allowedTop.has(k))) throw new Error('Unknown sweep configuration key.')
  if (v.mode !== 'kit-targets' && v.mode !== 'sensor-mtf') throw new Error('Invalid sweep mode.')
  if (v.sense !== 'maximize' && v.sense !== 'minimize') throw new Error('Invalid sweep sense.')
  if (v.targetId !== undefined && (typeof v.targetId !== 'string' || !v.targetId.trim() || v.targetId.length > 128 || /[\x00-\x1f]/.test(v.targetId))) {
    throw new Error('Invalid targetId.')
  }
  if (!Array.isArray(v.axes) || v.axes.length < 1 || v.axes.length > 2) {
    throw new Error('Sweep requires 1 or 2 parameter axes.')
  }
  const axisKeys = new Set(['name', 'label', 'unit', 'kind', 'start', 'stop', 'count', 'modelId', 'surfaceIndex', 'nominalValue', 'instanceId'])
  const names = new Set<string>()
  let totalGrid = 1
  for (const ax of v.axes) {
    if (!isPlain(ax) || Object.keys(ax).some(k => !axisKeys.has(k))) throw new Error('Invalid sweep axis entry.')
    if (typeof ax.name !== 'string' || !SAFE_ID_RE.test(ax.name)) throw new Error(`Invalid sweep axis identifier: ${String(ax.name)}`)
    if (names.has(ax.name)) throw new Error(`Duplicate sweep axis identifier: ${ax.name}`)
    names.add(ax.name)
    if (typeof ax.label !== 'string' || !ax.label.trim() || ax.label.length > 160 || /[\x00-\x1f]/.test(ax.label)) throw new Error('Invalid sweep axis label.')
    if (typeof ax.unit !== 'string' || !ax.unit.trim() || ax.unit.length > 24 || /[\x00-\x1f]/.test(ax.unit)) throw new Error('Invalid sweep axis unit.')
    if (!SWEEP_KINDS.includes(ax.kind as SweepParamKind)) throw new Error('Invalid sweep axis kind.')
    if (typeof ax.start !== 'number' || !Number.isFinite(ax.start) || typeof ax.stop !== 'number' || !Number.isFinite(ax.stop) || Math.abs(ax.stop - ax.start) < 1e-9 || Math.abs(ax.start) > 1e6 || Math.abs(ax.stop) > 1e6) {
      throw new Error('Sweep axis start and stop must be distinct finite numbers.')
    }
    if (ax.kind === 'surface_radius' && ax.start * ax.stop <= 0) {
      throw new Error('Surface radius sweep range cannot cross R = 0 mm.')
    }
    if (typeof ax.count !== 'number' || !Number.isInteger(ax.count) || ax.count < 2 || ax.count > 49) {
      throw new Error('Sweep axis count must be an integer 2..49.')
    }
    totalGrid *= ax.count
    validateLocatorByKind(ax, ax.name)
  }
  if (totalGrid > 81) {
    throw new Error('Total 1D/2D sweep grid evaluations cannot exceed 81 points.')
  }

  if (!isPlain(v.mtf)) throw new Error('Invalid sweep MTF settings.')
  const mtf = v.mtf
  const allowedMtf = new Set(['observationId', 'frequencyCycPerMm', 'minimumMtf', 'maximumMtf', 'fieldAnglesDeg', 'wavelengthsNm', 'referenceWavelengthNm', 'pupilSamples', 'stopSurfaceId'])
  if (Object.keys(mtf).some(k => !allowedMtf.has(k))) throw new Error('Unknown sweep MTF key.')
  if (typeof mtf.observationId !== 'string' || !mtf.observationId.trim() || mtf.observationId.length > 128 || /[\x00-\x1f]/.test(mtf.observationId)) throw new Error('Invalid observationId.')
  if (typeof mtf.frequencyCycPerMm !== 'number' || !Number.isFinite(mtf.frequencyCycPerMm) || mtf.frequencyCycPerMm <= 0 || mtf.frequencyCycPerMm > 1000) throw new Error('Invalid frequencyCycPerMm.')
  if (typeof mtf.minimumMtf !== 'number' || !Number.isFinite(mtf.minimumMtf) || mtf.minimumMtf < 0 || mtf.minimumMtf > 1) throw new Error('Invalid minimumMtf.')
  if (typeof mtf.maximumMtf !== 'number' || !Number.isFinite(mtf.maximumMtf) || mtf.maximumMtf < mtf.minimumMtf || mtf.maximumMtf > 1.05) throw new Error('Invalid maximumMtf.')
  if (!Array.isArray(mtf.fieldAnglesDeg) || mtf.fieldAnglesDeg.length < 1 || mtf.fieldAnglesDeg.length > 8 || mtf.fieldAnglesDeg.some((a: any) => typeof a !== 'number' || !Number.isFinite(a) || a < 0 || a > 89)) throw new Error('Invalid fieldAnglesDeg.')
  if (!Array.isArray(mtf.wavelengthsNm) || mtf.wavelengthsNm.length < 1 || mtf.wavelengthsNm.length > 6 || mtf.wavelengthsNm.some((w: any) => typeof w !== 'number' || !Number.isFinite(w) || w < 100 || w > 20000)) throw new Error('Invalid wavelengthsNm.')
  if (typeof mtf.referenceWavelengthNm !== 'number' || !Number.isFinite(mtf.referenceWavelengthNm) || mtf.referenceWavelengthNm < 100 || mtf.referenceWavelengthNm > 20000) throw new Error('Invalid referenceWavelengthNm.')
  if (typeof mtf.pupilSamples !== 'number' || !Number.isInteger(mtf.pupilSamples) || mtf.pupilSamples < 16 || mtf.pupilSamples > 129) throw new Error('Invalid pupilSamples.')

  return v as unknown as SweepSpecConfig
}

export function validateGenericOptimizeConfig(v: unknown): GenericOptimizeConfig {
  if (!isPlain(v)) throw new Error('Invalid generic optimization configuration.')
  const allowedTop = new Set(['method', 'maxEvaluations', 'objectiveTargetId', 'objectiveGoal', 'objectiveScale', 'variables'])
  if (Object.keys(v).some(k => !allowedTop.has(k))) throw new Error('Unknown generic optimization key.')
  if (v.method !== 'trf' && v.method !== 'slsqp') throw new Error('Optimization method must be trf or slsqp.')
  if (typeof v.maxEvaluations !== 'number' || !Number.isInteger(v.maxEvaluations) || v.maxEvaluations < 2 || v.maxEvaluations > 300) {
    throw new Error('maxEvaluations must be an integer 2..300.')
  }
  if (typeof v.objectiveTargetId !== 'string' || !v.objectiveTargetId.trim() || v.objectiveTargetId.length > 128 || /[\x00-\x1f]/.test(v.objectiveTargetId)) {
    throw new Error('Select a valid project targetId as optimization objective.')
  }
  if (typeof v.objectiveGoal !== 'number' || !Number.isFinite(v.objectiveGoal)) {
    throw new Error('objectiveGoal must be finite.')
  }
  if (typeof v.objectiveScale !== 'number' || !Number.isFinite(v.objectiveScale) || v.objectiveScale <= 0) {
    throw new Error('objectiveScale must be positive.')
  }
  if (!Array.isArray(v.variables) || v.variables.length < 1 || v.variables.length > 48) {
    throw new Error('variables must contain 1..48 items.')
  }
  const varKeys = new Set(['name', 'label', 'unit', 'kind', 'enabled', 'min', 'max', 'nominal', 'scale', 'modelId', 'surfaceIndex', 'asphereIndex', 'instanceId'])
  const names = new Set<string>()
  for (const item of v.variables) {
    if (!isPlain(item) || Object.keys(item).some(k => !varKeys.has(k))) throw new Error('Invalid optimization variable entry.')
    if (typeof item.name !== 'string' || !SAFE_ID_RE.test(item.name)) throw new Error(`Invalid variable identifier: ${String(item.name)}`)
    if (names.has(item.name)) throw new Error(`Duplicate variable identifier: ${item.name}`)
    names.add(item.name)
    if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 160 || /[\x00-\x1f]/.test(item.label)) throw new Error('Invalid variable label.')
    if (typeof item.unit !== 'string' || !item.unit.trim() || item.unit.length > 24 || /[\x00-\x1f]/.test(item.unit)) throw new Error('Invalid variable unit.')
    if (!SWEEP_KINDS.includes(item.kind as SweepParamKind)) throw new Error('Invalid variable kind.')
    if (typeof item.enabled !== 'boolean') throw new Error('Invalid variable enabled flag.')
    if (typeof item.min !== 'number' || !Number.isFinite(item.min) || typeof item.max !== 'number' || !Number.isFinite(item.max) || item.min >= item.max) {
      throw new Error(`Variable '${item.name}' requires min < max.`)
    }
    if (typeof item.nominal !== 'number' || !Number.isFinite(item.nominal) || item.nominal < item.min - 1e-9 || item.nominal > item.max + 1e-9) {
      throw new Error(`Variable '${item.name}' nominal value must lie within [min, max].`)
    }
    if (item.kind === 'surface_radius' && item.min * item.max <= 0) {
      throw new Error(`Surface radius variable '${item.name}' bounds cannot cross R = 0 mm.`)
    }
    if (typeof item.scale !== 'number' || !Number.isFinite(item.scale) || item.scale <= 0) {
      throw new Error(`Variable '${item.name}' requires positive scale.`)
    }
    validateLocatorByKind(item, item.name)
  }
  const active = v.variables.filter((x: any) => x.enabled === true)
  if (active.length < 1 || active.length > 16) {
    throw new Error('Enable between 1 and 16 optimization variables.')
  }
  return v as unknown as GenericOptimizeConfig
}

function validateSafeStringId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || /[\x00-\x1f]/.test(value)) {
    throw new Error(`Invalid ${label}.`)
  }
  return value.trim()
}

function validateOptimizeSource(source: unknown, allowConstraintOnly: boolean, label: string): OptimizeConstraintSource {
  if (!isPlain(source)) throw new Error(`${label} source must be an object.`)
  const keys = Object.keys(source)
  if (keys.length !== 1) throw new Error(`${label} source must specify exactly one key (target, paraxial, solids${allowConstraintOnly ? ', rays, or mtf' : ''}).`)
  const key = keys[0]!

  if (key === 'target') {
    return { target: validateSafeStringId(source.target, `${label}.source.target`) }
  }
  if (key === 'paraxial') {
    const p = source.paraxial
    if (!isPlain(p)) throw new Error(`${label}.source.paraxial must be an object.`)
    const allowed = new Set(['components', 'wavelength_nm', 'quantity', 'axis', 'source_id'])
    if (Object.keys(p).some(k => !allowed.has(k))) throw new Error(`Unknown key in ${label}.source.paraxial.`)
    if (!Array.isArray(p.components) || p.components.length < 1 || p.components.length > 32) {
      throw new Error(`${label}.source.paraxial.components must be a non-empty list of component instance_ids.`)
    }
    const components = p.components.map((c: unknown) => validateSafeStringId(c, `${label}.source.paraxial.components[]`))
    if (typeof p.wavelength_nm !== 'number' || !Number.isFinite(p.wavelength_nm) || p.wavelength_nm < 100 || p.wavelength_nm > 25000) {
      throw new Error(`${label}.source.paraxial.wavelength_nm must be a finite wavelength in 100..25000 nm.`)
    }
    if (typeof p.quantity !== 'string' || !(PARAXIAL_QUANTITIES as readonly string[]).includes(p.quantity)) {
      throw new Error(`${label}.source.paraxial.quantity must be one of: ${PARAXIAL_QUANTITIES.join(', ')}.`)
    }
    if (p.axis !== undefined && p.axis !== 'X' && p.axis !== 'Y') {
      throw new Error(`${label}.source.paraxial.axis must be "X" or "Y".`)
    }
    const source_id = p.source_id !== undefined ? validateSafeStringId(p.source_id, `${label}.source.paraxial.source_id`) : undefined
    return {
      paraxial: {
        components,
        wavelength_nm: p.wavelength_nm,
        quantity: p.quantity as OptimizeParaxialQuantity,
        ...(p.axis ? { axis: p.axis } : {}),
        ...(source_id ? { source_id } : {}),
      },
    }
  }
  if (key === 'solids') {
    const s = source.solids
    if (!isPlain(s)) throw new Error(`${label}.source.solids must be an object.`)
    const allowed = new Set(['quantity', 'component', 'member'])
    if (Object.keys(s).some(k => !allowed.has(k))) throw new Error(`Unknown key in ${label}.source.solids.`)
    if (typeof s.quantity !== 'string' || !(SOLIDS_QUANTITIES as readonly string[]).includes(s.quantity)) {
      throw new Error(`${label}.source.solids.quantity must be one of: ${SOLIDS_QUANTITIES.join(', ')}.`)
    }
    const component = s.component !== undefined ? validateSafeStringId(s.component, `${label}.source.solids.component`) : undefined
    const member = s.member !== undefined ? validateSafeStringId(s.member, `${label}.source.solids.member`) : undefined
    return {
      solids: {
        quantity: s.quantity as OptimizeSolidsQuantity,
        ...(component ? { component } : {}),
        ...(member ? { member } : {}),
      },
    }
  }
  if (key === 'rays') {
    if (!allowConstraintOnly) throw new Error(`${label}: "rays" source is allowed in constraints only.`)
    const r = source.rays
    if (!isPlain(r) || Object.keys(r).some(k => k !== 'target')) throw new Error(`${label}.source.rays requires {"target": "<target_id>"}.`)
    return { rays: { target: validateSafeStringId(r.target, `${label}.source.rays.target`) } }
  }
  if (key === 'mtf') {
    if (!allowConstraintOnly) {
      throw new Error(`${label}: "mtf" is supported in constraints only (upstream os-optics-kit refuses mtf as an objective; set an MTF floor constraint such as minimum=0.4 instead).`)
    }
    const m = source.mtf
    if (!isPlain(m)) throw new Error(`${label}.source.mtf must be an object.`)
    const allowed = new Set(['observation', 'frequency_cyc_per_mm', 'direction', 'source_id', 'wavelength_nm', 'quantity_id'])
    if (Object.keys(m).some(k => !allowed.has(k))) throw new Error(`Unknown key in ${label}.source.mtf.`)
    const observation = validateSafeStringId(m.observation, `${label}.source.mtf.observation`)
    if (typeof m.frequency_cyc_per_mm !== 'number' || !Number.isFinite(m.frequency_cyc_per_mm) || m.frequency_cyc_per_mm <= 0 || m.frequency_cyc_per_mm > 2000) {
      throw new Error(`${label}.source.mtf.frequency_cyc_per_mm must be positive finite (<= 2000).`)
    }
    if (m.direction !== undefined && m.direction !== 'tangential' && m.direction !== 'sagittal') {
      throw new Error(`${label}.source.mtf.direction must be "tangential" or "sagittal".`)
    }
    const source_id = m.source_id !== undefined ? validateSafeStringId(m.source_id, `${label}.source.mtf.source_id`) : undefined
    const quantity_id = m.quantity_id !== undefined ? validateSafeStringId(m.quantity_id, `${label}.source.mtf.quantity_id`) : undefined
    if (m.wavelength_nm !== undefined && (typeof m.wavelength_nm !== 'number' || !Number.isFinite(m.wavelength_nm) || m.wavelength_nm < 100 || m.wavelength_nm > 25000)) {
      throw new Error(`${label}.source.mtf.wavelength_nm must be a finite wavelength in 100..25000 nm.`)
    }
    return {
      mtf: {
        observation,
        frequency_cyc_per_mm: m.frequency_cyc_per_mm,
        ...(m.direction ? { direction: m.direction } : {}),
        ...(source_id ? { source_id } : {}),
        ...(typeof m.wavelength_nm === 'number' ? { wavelength_nm: m.wavelength_nm } : {}),
        ...(quantity_id ? { quantity_id } : {}),
      },
    }
  }
  throw new Error(`Unsupported optimization source kind '${key}' in ${label}.`)
}

export function validateCustomOptimizeConfig(v: unknown): CustomOptimizeConfig {
  if (!isPlain(v)) throw new Error('Invalid custom optimization configuration.')
  const allowedTop = new Set([
    'method',
    'maxEvaluations',
    'aggregation',
    'rayLoss',
    'configuration',
    'imaging',
    'variables',
    'objectives',
    'constraints',
    'includeDeclaredTargetConstraints',
  ])
  if (Object.keys(v).some(k => !allowedTop.has(k))) throw new Error('Unknown custom optimization key.')
  if (v.method !== 'trf' && v.method !== 'slsqp') throw new Error('Optimization method must be trf or slsqp.')
  if (typeof v.maxEvaluations !== 'number' || !Number.isInteger(v.maxEvaluations) || v.maxEvaluations < 2 || v.maxEvaluations > 300) {
    throw new Error('maxEvaluations must be an integer 2..300.')
  }
  const aggregation = v.aggregation ?? 'sum_squares'
  if (aggregation !== 'sum_squares' && aggregation !== 'sum_abs' && aggregation !== 'max_abs') {
    throw new Error('aggregation must be sum_squares, sum_abs, or max_abs.')
  }
  if (v.method === 'trf' && aggregation !== 'sum_squares') {
    throw new Error('trf solver requires aggregation="sum_squares" (use method="slsqp" for sum_abs or max_abs).')
  }
  const rayLoss = v.rayLoss ?? 'infeasible'
  if (rayLoss !== 'infeasible' && rayLoss !== 'report') {
    throw new Error('rayLoss must be "infeasible" or "report".')
  }
  const configuration = v.configuration !== undefined ? validateSafeStringId(v.configuration, 'configuration') : undefined

  let imaging: CustomOptimizeImagingRequest | undefined
  if (v.imaging !== undefined) {
    if (!isPlain(v.imaging)) throw new Error('imaging must be an object.')
    const allowedImg = new Set(['launch_grid', 'include_psf_map', 'fields', 'wavelengths_nm'])
    if (Object.keys(v.imaging).some(k => !allowedImg.has(k))) throw new Error('Unknown key in imaging.')
    const img: CustomOptimizeImagingRequest = {}
    if (v.imaging.launch_grid !== undefined) {
      if (typeof v.imaging.launch_grid !== 'number' || !Number.isInteger(v.imaging.launch_grid) || v.imaging.launch_grid < 8 || v.imaging.launch_grid > 128) {
        throw new Error('imaging.launch_grid must be an integer 8..128.')
      }
      img.launch_grid = v.imaging.launch_grid
    }
    if (v.imaging.include_psf_map !== undefined) {
      if (typeof v.imaging.include_psf_map !== 'boolean') throw new Error('imaging.include_psf_map must be boolean.')
      img.include_psf_map = v.imaging.include_psf_map
    }
    if (v.imaging.fields !== undefined) {
      if (!Array.isArray(v.imaging.fields) || v.imaging.fields.length < 1 || v.imaging.fields.length > 16) {
        throw new Error('imaging.fields must be 1..16 source/field IDs.')
      }
      img.fields = v.imaging.fields.map((f: unknown) => validateSafeStringId(f, 'imaging.fields[]'))
    }
    if (v.imaging.wavelengths_nm !== undefined) {
      if (!Array.isArray(v.imaging.wavelengths_nm) || v.imaging.wavelengths_nm.length < 1 || v.imaging.wavelengths_nm.length > 12) {
        throw new Error('imaging.wavelengths_nm must contain 1..12 finite wavelengths.')
      }
      for (const w of v.imaging.wavelengths_nm) {
        if (typeof w !== 'number' || !Number.isFinite(w) || w < 100 || w > 25000) {
          throw new Error('imaging.wavelengths_nm entries must be finite in 100..25000 nm.')
        }
      }
      img.wavelengths_nm = v.imaging.wavelengths_nm as number[]
    }
    imaging = img
  }

  if (!Array.isArray(v.variables) || v.variables.length < 1 || v.variables.length > 48) {
    throw new Error('variables must contain 1..48 items.')
  }
  const varKeys = new Set(['name', 'label', 'unit', 'kind', 'enabled', 'min', 'max', 'nominal', 'scale', 'modelId', 'surfaceIndex', 'asphereIndex', 'instanceId'])
  const varNames = new Set<string>()
  for (const item of v.variables) {
    if (!isPlain(item) || Object.keys(item).some(k => !varKeys.has(k))) throw new Error('Invalid optimization variable entry.')
    if (typeof item.name !== 'string' || !SAFE_ID_RE.test(item.name)) throw new Error(`Invalid variable identifier: ${String(item.name)}`)
    if (varNames.has(item.name)) throw new Error(`Duplicate variable identifier: ${item.name}`)
    varNames.add(item.name)
    if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 160 || /[\x00-\x1f]/.test(item.label)) throw new Error('Invalid variable label.')
    if (typeof item.unit !== 'string' || !item.unit.trim() || item.unit.length > 24 || /[\x00-\x1f]/.test(item.unit)) throw new Error('Invalid variable unit.')
    if (!SWEEP_KINDS.includes(item.kind as SweepParamKind)) throw new Error('Invalid variable kind.')
    if (typeof item.enabled !== 'boolean') throw new Error('Invalid variable enabled flag.')
    if (typeof item.min !== 'number' || !Number.isFinite(item.min) || typeof item.max !== 'number' || !Number.isFinite(item.max) || item.min >= item.max) {
      throw new Error(`Variable '${item.name}' requires min < max.`)
    }
    if (typeof item.nominal !== 'number' || !Number.isFinite(item.nominal) || item.nominal < item.min - 1e-9 || item.nominal > item.max + 1e-9) {
      throw new Error(`Variable '${item.name}' nominal value must lie within [min, max].`)
    }
    if (item.kind === 'surface_radius' && item.min * item.max <= 0) {
      throw new Error(`Surface radius variable '${item.name}' bounds cannot cross R = 0 mm.`)
    }
    if (typeof item.scale !== 'number' || !Number.isFinite(item.scale) || item.scale <= 0) {
      throw new Error(`Variable '${item.name}' requires positive scale.`)
    }
    validateLocatorByKind(item, item.name)
  }
  const activeVars = v.variables.filter((x: any) => x.enabled === true)
  if (activeVars.length < 1 || activeVars.length > 16) {
    throw new Error('Enable between 1 and 16 optimization variables.')
  }

  if (!Array.isArray(v.objectives) || v.objectives.length < 1 || v.objectives.length > 12) {
    throw new Error('objectives must contain 1..12 entries.')
  }
  const termNames = new Set<string>()
  const objectives: CustomOptimizeObjectiveSpec[] = []
  for (let i = 0; i < v.objectives.length; i++) {
    const raw = v.objectives[i]
    if (!isPlain(raw)) throw new Error(`Objective #${i + 1} must be an object.`)
    const allowedObj = new Set(['name', 'source', 'goal', 'scale', 'weight'])
    if (Object.keys(raw).some(k => !allowedObj.has(k))) throw new Error(`Unknown key in objective #${i + 1}.`)
    const name = typeof raw.name === 'string' && SAFE_ID_RE.test(raw.name) ? raw.name : ''
    if (!name) throw new Error(`Objective #${i + 1} requires a safe identifier name.`)
    if (termNames.has(name)) throw new Error(`Duplicate objective/constraint name '${name}'.`)
    termNames.add(name)
    const source = validateOptimizeSource(raw.source, false, `objective '${name}'`) as OptimizeObjectiveSource
    if (typeof raw.goal !== 'number' || !Number.isFinite(raw.goal)) throw new Error(`Objective '${name}' goal must be finite.`)
    if (typeof raw.scale !== 'number' || !Number.isFinite(raw.scale) || raw.scale <= 0) throw new Error(`Objective '${name}' scale must be positive finite.`)
    if (raw.weight !== undefined && (typeof raw.weight !== 'number' || !Number.isFinite(raw.weight) || raw.weight < 0)) {
      throw new Error(`Objective '${name}' weight must be finite and >= 0.`)
    }
    objectives.push({
      name,
      source,
      goal: raw.goal,
      scale: raw.scale,
      ...(typeof raw.weight === 'number' ? { weight: raw.weight } : {}),
    })
  }

  const constraints: CustomOptimizeConstraintSpec[] = []
  if (v.constraints !== undefined) {
    if (!Array.isArray(v.constraints) || v.constraints.length > 24) {
      throw new Error('constraints must contain 0..24 entries.')
    }
    for (let i = 0; i < v.constraints.length; i++) {
      const raw = v.constraints[i]
      if (!isPlain(raw)) throw new Error(`Constraint #${i + 1} must be an object.`)
      const allowedCon = new Set(['name', 'source', 'minimum', 'maximum', 'scale'])
      if (Object.keys(raw).some(k => !allowedCon.has(k))) throw new Error(`Unknown key in constraint #${i + 1}.`)
      const name = typeof raw.name === 'string' && SAFE_ID_RE.test(raw.name) ? raw.name : ''
      if (!name) throw new Error(`Constraint #${i + 1} requires a safe identifier name.`)
      if (termNames.has(name)) throw new Error(`Duplicate objective/constraint name '${name}'.`)
      termNames.add(name)
      const source = validateOptimizeSource(raw.source, true, `constraint '${name}'`)
      const hasMin = raw.minimum !== undefined
      const hasMax = raw.maximum !== undefined
      if (!hasMin && !hasMax) throw new Error(`Constraint '${name}' requires minimum and/or maximum.`)
      if (hasMin && (typeof raw.minimum !== 'number' || !Number.isFinite(raw.minimum))) throw new Error(`Constraint '${name}' minimum must be finite.`)
      if (hasMax && (typeof raw.maximum !== 'number' || !Number.isFinite(raw.maximum))) throw new Error(`Constraint '${name}' maximum must be finite.`)
      if (hasMin && hasMax && (raw.minimum as number) > (raw.maximum as number)) throw new Error(`Constraint '${name}' requires minimum <= maximum.`)
      if (typeof raw.scale !== 'number' || !Number.isFinite(raw.scale) || raw.scale <= 0) throw new Error(`Constraint '${name}' scale must be positive finite.`)
      constraints.push({
        name,
        source,
        ...(hasMin ? { minimum: raw.minimum as number } : {}),
        ...(hasMax ? { maximum: raw.maximum as number } : {}),
        scale: raw.scale,
      })
    }
  }

  return {
    method: v.method,
    maxEvaluations: v.maxEvaluations,
    aggregation,
    rayLoss,
    ...(configuration ? { configuration } : {}),
    ...(imaging ? { imaging } : {}),
    variables: v.variables as unknown as GenericOptimizeVariableSpec[],
    objectives,
    ...(constraints.length > 0 ? { constraints } : {}),
    ...(typeof v.includeDeclaredTargetConstraints === 'boolean'
      ? { includeDeclaredTargetConstraints: v.includeDeclaredTargetConstraints }
      : {}),
  }
}

export function compileCustomOptimizeSpec(
  config: CustomOptimizeConfig,
  doc: any,
  projectPath = 'input.json',
): Record<string, unknown> {
  const active = config.variables.filter(v => v.enabled)
  const declaredTargetIds = new Set<string>(
    (Array.isArray(doc?.targets) ? doc.targets : [])
      .map((t: any) => (typeof t?.target_id === 'string' ? t.target_id : ''))
      .filter(Boolean),
  )

  const usedTargets = new Set<string>()
  const verifyTargetRef = (src: OptimizeConstraintSource) => {
    if ('target' in src) {
      if (!declaredTargetIds.has(src.target)) {
        throw new Error(`Project does not declare target '${src.target}'.`)
      }
      usedTargets.add(src.target)
    } else if ('rays' in src) {
      if (!declaredTargetIds.has(src.rays.target)) {
        throw new Error(`Project does not declare target '${src.rays.target}' for rays constraint.`)
      }
      usedTargets.add(src.rays.target)
    }
  }
  for (const o of config.objectives) verifyTargetRef(o.source)
  for (const c of config.constraints ?? []) verifyTargetRef(c.source)

  const usedNames = new Set<string>([
    ...config.objectives.map(o => o.name),
    ...(config.constraints ?? []).map(c => c.name),
  ])
  const uniqueTermName = (base: string) => {
    const clean = sanitizeId(base)
    let cand = clean
    let k = 2
    while (usedNames.has(cand)) {
      const suffix = `_${k++}`
      cand = `${clean.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`
    }
    usedNames.add(cand)
    return cand
  }

  const compiledConstraints: Record<string, unknown>[] = (config.constraints ?? []).map(c => ({
    name: c.name,
    source: c.source,
    ...(c.minimum !== undefined ? { minimum: c.minimum } : {}),
    ...(c.maximum !== undefined ? { maximum: c.maximum } : {}),
    scale: c.scale,
  }))

  const shouldIncludeDeclared = config.includeDeclaredTargetConstraints ?? config.objectives.some(o => 'target' in o.source)
  if (shouldIncludeDeclared && Array.isArray(doc?.targets)) {
    for (const t of doc.targets) {
      const tid = typeof t?.target_id === 'string' ? t.target_id : ''
      if (!tid || usedTargets.has(tid)) continue
      const min = typeof t.minimum === 'number' && Number.isFinite(t.minimum) ? t.minimum : undefined
      const max = typeof t.maximum === 'number' && Number.isFinite(t.maximum) ? t.maximum : undefined
      if (min === undefined && max === undefined) continue
      const sc = Math.max(1e-5, Math.abs((max ?? min ?? 0.1) || 0.1) * 0.25)
      compiledConstraints.push({
        name: uniqueTermName(`c_${tid}`),
        source: { target: tid },
        ...(min !== undefined ? { minimum: min } : {}),
        ...(max !== undefined ? { maximum: max } : {}),
        scale: sc,
      })
    }
  }

  const configs: any[] = Array.isArray(doc?.configurations) ? doc.configurations : []
  const resolvedConfig = config.configuration
    ?? (configs.length > 0 && typeof configs[0]?.configuration_id === 'string' ? configs[0].configuration_id : undefined)

  const usesMtf = compiledConstraints.some(c => isPlain(c.source) && 'mtf' in c.source)
  const imaging = config.imaging ?? (usesMtf ? { launch_grid: 24, include_psf_map: false } : undefined)

  return {
    schema: 'os-optics-kit.optimize-spec',
    schema_version: 1,
    project: projectPath,
    ...(resolvedConfig ? { configuration: resolvedConfig } : {}),
    ...(config.aggregation && config.aggregation !== 'sum_squares' ? { aggregation: config.aggregation } : {}),
    ...(config.rayLoss && config.rayLoss !== 'infeasible' ? { ray_loss: config.rayLoss } : {}),
    ...(imaging ? { imaging } : {}),
    variables: active.map(v => ({
      name: v.name,
      ...(v.unit && v.unit !== '1' ? { unit: v.unit } : {}),
      bounds: [v.min, v.max],
      ...(v.kind.startsWith('component_') ? { nominal: 0 } : {}),
      scale: v.scale,
      ops: compileParameterOps(v),
    })),
    objectives: config.objectives.map(o => ({
      name: o.name,
      source: o.source,
      goal: o.goal,
      scale: o.scale,
      ...(o.weight !== undefined ? { weight: o.weight } : {}),
    })),
    ...(compiledConstraints.length > 0 ? { constraints: compiledConstraints } : {}),
    solver: {
      method: config.method,
      max_evaluations: config.maxEvaluations,
    },
    verify: {
      ops: [
        {
          op: 'set_compute_budget',
          compute_budget: {
            max_paths: 4096,
            max_trace_steps: 16384,
            max_interactions_per_path: 128,
            max_interference_pairs: 4096,
          },
        },
      ],
    },
  }
}

export function compileKitSweepSpec(config: SweepSpecConfig): Record<string, unknown> {
  const total = config.axes.reduce((p, a) => p * a.count, 1)
  return {
    max_evaluations: total,
    value_use: 'reported',
    ...(config.targetId ? { targets: [config.targetId] } : {}),
    ...(config.targetId
      ? {
          objective: {
            column: `target:${config.targetId}`,
            sense: config.sense,
          },
        }
      : {}),
    parameters: config.axes.map(ax => ({
      name: ax.name,
      ...(ax.unit && ax.unit !== '1' ? { unit: ax.unit } : {}),
      range: { start: ax.start, stop: ax.stop, count: ax.count },
      ops: compileParameterOps(ax),
    })),
  }
}

export function compileGenericOptimizeSpec(
  config: GenericOptimizeConfig,
  doc: any,
  projectPath = 'input.json',
): Record<string, unknown> {
  const active = config.variables.filter(v => v.enabled)
  const rawTargets: any[] = Array.isArray(doc?.targets) ? doc.targets : []
  const constraints: Record<string, unknown>[] = []
  for (const t of rawTargets) {
    const tid = typeof t?.target_id === 'string' ? t.target_id : ''
    if (!tid || tid === config.objectiveTargetId) continue
    const min = typeof t.minimum === 'number' && Number.isFinite(t.minimum) ? t.minimum : undefined
    const max = typeof t.maximum === 'number' && Number.isFinite(t.maximum) ? t.maximum : undefined
    if (min === undefined && max === undefined) continue
    const sc = Math.max(1e-5, Math.abs((max ?? min ?? 0.1) || 0.1) * 0.25)
    constraints.push({
      name: sanitizeId(`c_${tid}`),
      source: { target: tid },
      ...(min !== undefined ? { minimum: min } : {}),
      ...(max !== undefined ? { maximum: max } : {}),
      scale: sc,
    })
  }

  const firstConfigId =
    Array.isArray(doc?.configurations) && doc.configurations.length > 0 && typeof doc.configurations[0]?.configuration_id === 'string'
      ? doc.configurations[0].configuration_id
      : undefined

  return {
    schema: 'os-optics-kit.optimize-spec',
    schema_version: 1,
    project: projectPath,
    ...(firstConfigId ? { configuration: firstConfigId } : {}),
    variables: active.map(v => ({
      name: v.name,
      ...(v.unit && v.unit !== '1' ? { unit: v.unit } : {}),
      bounds: [v.min, v.max],
      ...(v.kind.startsWith('component_') ? { nominal: 0 } : {}),
      scale: v.scale,
      ops: compileParameterOps(v),
    })),
    objectives: [
      {
        name: sanitizeId(`obj_${config.objectiveTargetId}`),
        source: { target: config.objectiveTargetId },
        goal: config.objectiveGoal,
        scale: config.objectiveScale,
      },
    ],
    ...(constraints.length > 0 ? { constraints } : {}),
    solver: {
      method: config.method,
      max_evaluations: config.maxEvaluations,
    },
    verify: {
      ops: [
        {
          op: 'set_compute_budget',
          compute_budget: {
            max_paths: 4096,
            max_trace_steps: 16384,
            max_interactions_per_path: 128,
            max_interference_pairs: 4096,
          },
        },
      ],
    },
  }
}

const escapeXml = (v: unknown) =>
  String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!))

function heatColor(norm: number, dark: boolean): string {
  const t = Math.max(0, Math.min(1, norm))
  // Accessible 4-stop perceptual ramp (deep indigo -> teal -> emerald -> gold)
  const stops: [number, number, number][] = dark
    ? [[30, 41, 82], [14, 116, 144], [16, 185, 129], [250, 204, 21]]
    : [[224, 231, 255], [125, 211, 252], [52, 211, 153], [21, 128, 61]]
  const scaled = t * (stops.length - 1)
  const idx = Math.min(stops.length - 2, Math.floor(scaled))
  const frac = scaled - idx
  const a = stops[idx]!, b = stops[idx + 1]!
  const r = Math.round(a[0] + (b[0] - a[0]) * frac)
  const g = Math.round(a[1] + (b[1] - a[1]) * frac)
  const bl = Math.round(a[2] + (b[2] - a[2]) * frac)
  return `rgb(${r},${g},${bl})`
}

export function renderParameterSweepSvg(
  report: SweepNormalizedReport,
  options?: { theme?: 'light' | 'dark' },
): string {
  const dark = options?.theme === 'dark'
  const bg = dark ? '#101826' : '#ffffff'
  const text = dark ? '#e2e8f0' : '#1e293b'
  const muted = dark ? '#94a3b8' : '#64748b'
  const axis = dark ? '#475569' : '#334155'
  const lineCol = dark ? '#38bdf8' : '#2563eb'
  const passCol = dark ? '#10b981' : '#15803d'
  const failCol = dark ? '#f43f5e' : '#c53030'

  if (report.dimensions === 2 && report.axes.length === 2) {
    const axX = report.axes[0]!
    const axY = report.axes[1]!
    const nx = Math.max(1, axX.values.length)
    const ny = Math.max(1, axY.values.length)
    const W = 780
    const H = 430
    const padL = 94
    const padR = 96
    const padT = 56
    const padB = 64
    const cellW = (W - padL - padR) / nx
    const cellH = (H - padT - padB) / ny

    const finiteVals = report.samples.map(s => s.value).filter((v): v is number => v !== null && Number.isFinite(v))
    const vMin = finiteVals.length ? Math.min(...finiteVals) : 0
    const vMax = finiteVals.length ? Math.max(...finiteVals) : 1
    const vSpan = Math.max(1e-9, vMax - vMin)

    const cellsXml: string[] = []
    for (let yi = 0; yi < ny; yi++) {
      const yVal = axY.values[ny - 1 - yi]!
      for (let xi = 0; xi < nx; xi++) {
        const xVal = axX.values[xi]!
        const samp = report.samples.find(s => Math.abs(s.x - xVal) < 1e-7 && s.y !== undefined && Math.abs(s.y - yVal) < 1e-7)
        const cx = padL + xi * cellW
        const cy = padT + yi * cellH
        const val = samp?.value ?? null
        const isBest = report.bestSample && samp && samp.sampleIndex === report.bestSample.sampleIndex
        if (val === null || !Number.isFinite(val)) {
          cellsXml.push(`<rect x="${cx.toFixed(2)}" y="${cy.toFixed(2)}" width="${cellW.toFixed(2)}" height="${cellH.toFixed(2)}" fill="${dark ? '#1e293b' : '#f1f5f9'}" stroke="${axis}" stroke-width="0.8"/><text x="${(cx + cellW / 2).toFixed(2)}" y="${(cy + cellH / 2 + 4).toFixed(2)}" text-anchor="middle" fill="${failCol}" font-size="9.5">${escapeXml(samp?.outcome ?? 'N/A')}</text>`)
        } else {
          const norm = report.sense === 'minimize' ? 1 - (val - vMin) / vSpan : (val - vMin) / vSpan
          const fill = heatColor(norm, dark)
          const stroke = isBest ? '#f59e0b' : axis
          const sw = isBest ? '2.4' : '0.7'
          cellsXml.push(`<rect x="${cx.toFixed(2)}" y="${cy.toFixed(2)}" width="${cellW.toFixed(2)}" height="${cellH.toFixed(2)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"><title>${escapeXml(`${axX.name}=${xVal}, ${axY.name}=${yVal} -> ${val.toPrecision(4)} (${samp?.outcome})`)}</title></rect><text x="${(cx + cellW / 2).toFixed(2)}" y="${(cy + cellH / 2 + 3.5).toFixed(2)}" text-anchor="middle" fill="${dark ? '#f8fafc' : '#0f172a'}" font-size="9.5" font-weight="${isBest ? '700' : '500'}">${Number(val.toPrecision(3))}</text>`)
        }
      }
    }

    const xTicks = axX.values.map((xv, xi) => `<text x="${(padL + (xi + 0.5) * cellW).toFixed(2)}" y="${H - padB + 18}" text-anchor="middle" fill="${muted}" font-size="10">${Number(xv.toPrecision(4))}</text>`).join('')
    const yTicks = axY.values.map((yv, idx) => {
      const yi = ny - 1 - idx
      return `<text x="${padL - 8}" y="${(padT + (yi + 0.5) * cellH + 3.5).toFixed(2)}" text-anchor="end" fill="${muted}" font-size="10">${Number(yv.toPrecision(4))}</text>`
    }).join('')

    const header = `${report.metricLabel} · 2D Parameter Sweep (plotted ${report.evaluatedSamples} of ${report.requestedSamples} grid points)`
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="${bg}"/><g font-family="Inter,'Segoe UI',system-ui,sans-serif"><text x="20" y="26" fill="${text}" font-size="13" font-weight="650">${escapeXml(header)}</text><text x="20" y="43" fill="${muted}" font-size="10.5">PASS ${report.counts.pass}/${report.requestedSamples}${report.bestSample && report.bestSample.value !== null ? ` · Best = ${Number(report.bestSample.value.toPrecision(4))} at (${report.bestSample.x}, ${report.bestSample.y})` : ''}</text>${cellsXml.join('')}${xTicks}${yTicks}<text x="${(padL + (W - padR)) / 2}" y="${H - 16}" text-anchor="middle" fill="${text}" font-size="11" font-weight="600">${escapeXml(`${axX.label} (${axX.unit})`)}</text><text x="20" y="${(padT + (H - padB)) / 2}" transform="rotate(-90 20 ${(padT + (H - padB)) / 2})" text-anchor="middle" fill="${text}" font-size="11" font-weight="600">${escapeXml(`${axY.label} (${axY.unit})`)}</text></g></svg>`
  }

  // 1D Parameter Sweep Curve
  const ax = report.axes[0] ?? { name: 'x', label: 'Parameter', unit: 'mm', values: [0, 1] }
  const W = 760
  const H = 320
  const padL = 66
  const padR = 36
  const padT = 54
  const padB = 56

  const xs = report.samples.map(s => s.x)
  const xMin = xs.length ? Math.min(...xs) : 0
  const xMax = xs.length ? Math.max(...xs) : 1
  const xSpan = Math.max(1e-9, xMax - xMin)

  const finiteVals = [
    ...report.samples.map(s => s.value).filter((v): v is number => v !== null && Number.isFinite(v)),
    ...(report.bounds.minimum !== null ? [report.bounds.minimum] : []),
    ...(report.bounds.maximum !== null && report.bounds.maximum < 1e5 ? [report.bounds.maximum] : []),
  ]
  let yMin = finiteVals.length ? Math.min(...finiteVals) : 0
  let yMax = finiteVals.length ? Math.max(...finiteVals) : 1
  const rawYSpan = Math.max(1e-6, yMax - yMin)
  yMin -= rawYSpan * 0.1
  yMax += rawYSpan * 0.1
  const ySpan = Math.max(1e-9, yMax - yMin)

  const sx = (x: number) => padL + ((x - xMin) / xSpan) * (W - padL - padR)
  const sy = (y: number) => H - padB - ((y - yMin) / ySpan) * (H - padT - padB)

  let bandXml = ''
  if (report.bounds.minimum !== null || report.bounds.maximum !== null) {
    const bLo = report.bounds.minimum !== null ? Math.max(yMin, report.bounds.minimum) : yMin
    const bHi = report.bounds.maximum !== null ? Math.min(yMax, report.bounds.maximum) : yMax
    if (bHi > bLo) {
      const yTop = sy(bHi)
      const yBot = sy(bLo)
      bandXml = `<rect x="${padL}" y="${yTop.toFixed(2)}" width="${W - padL - padR}" height="${(yBot - yTop).toFixed(2)}" fill="${dark ? 'rgba(56,189,248,0.12)' : 'rgba(37,99,235,0.09)'}"/>`
    }
  }

  // Connect only contiguous valid points (scientific honesty: break on null/OUT_OF_MODEL)
  const segments: string[] = []
  let curPts: string[] = []
  for (const s of report.samples) {
    if (s.value !== null && Number.isFinite(s.value)) {
      curPts.push(`${sx(s.x).toFixed(2)},${sy(s.value).toFixed(2)}`)
    } else if (curPts.length > 0) {
      if (curPts.length >= 2) segments.push(`<polyline points="${curPts.join(' ')}" fill="none" stroke="${lineCol}" stroke-width="2"/>`)
      curPts = []
    }
  }
  if (curPts.length >= 2) segments.push(`<polyline points="${curPts.join(' ')}" fill="none" stroke="${lineCol}" stroke-width="2"/>`)

  const markersXml = report.samples.map(s => {
    if (s.value === null || !Number.isFinite(s.value)) {
      return `<line x1="${(sx(s.x) - 4).toFixed(2)}" y1="${H - padB - 6}" x2="${(sx(s.x) + 4).toFixed(2)}" y2="${H - padB + 2}" stroke="${failCol}" stroke-width="1.6"/>`
    }
    const isBest = report.bestSample && s.sampleIndex === report.bestSample.sampleIndex
    const col = s.outcome === 'PASS' ? passCol : s.outcome === 'FAIL' ? failCol : lineCol
    return `<circle cx="${sx(s.x).toFixed(2)}" cy="${sy(s.value).toFixed(2)}" r="${isBest ? 5.2 : 3.5}" fill="${col}" stroke="${isBest ? '#f59e0b' : bg}" stroke-width="${isBest ? 2 : 1}"><title>${escapeXml(`${ax.name}=${s.x} ${ax.unit} -> ${s.value.toPrecision(5)} (${s.outcome})`)}</title></circle>`
  }).join('')

  const header = `${report.metricLabel} · 1D Parameter Sweep (plotted ${report.evaluatedSamples} of ${report.requestedSamples} values)`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="${bg}"/><g font-family="Inter,'Segoe UI',system-ui,sans-serif"><text x="20" y="25" fill="${text}" font-size="13" font-weight="650">${escapeXml(header)}</text><text x="20" y="42" fill="${muted}" font-size="10.5">PASS ${report.counts.pass}/${report.requestedSamples}${report.bestSample && report.bestSample.value !== null ? ` · Best = ${Number(report.bestSample.value.toPrecision(4))} at ${ax.name} = ${report.bestSample.x} ${ax.unit}` : ''}</text>${bandXml}<path d="M${padL} ${padT}V${H - padB}H${W - padR}" fill="none" stroke="${axis}" stroke-width="1.2"/>${segments.join('')}${markersXml}<text x="${padL - 8}" y="${padT + 8}" text-anchor="end" fill="${muted}" font-size="10">${Number(yMax.toPrecision(3))}</text><text x="${padL - 8}" y="${H - padB}" text-anchor="end" fill="${muted}" font-size="10">${Number(yMin.toPrecision(3))}</text><text x="${padL}" y="${H - padB + 18}" text-anchor="middle" fill="${muted}" font-size="10">${Number(xMin.toPrecision(4))}</text><text x="${(padL + W - padR) / 2}" y="${H - padB + 18}" text-anchor="middle" fill="${muted}" font-size="10">${Number(((xMin + xMax) / 2).toPrecision(4))}</text><text x="${W - padR}" y="${H - padB + 18}" text-anchor="middle" fill="${muted}" font-size="10">${Number(xMax.toPrecision(4))}</text><text x="${(padL + W - padR) / 2}" y="${H - 12}" text-anchor="middle" fill="${text}" font-size="11" font-weight="600">${escapeXml(`${ax.label} (${ax.unit})`)}</text></g></svg>`
}
