export type PrototypeMaterialCategory = 'crown' | 'flint' | 'polymer' | 'cover' | 'mirror' | 'moving'

export interface PrototypeLensPolygon {
  id: string
  componentId: string
  memberId: string | null
  label: string
  materialId: string
  category: PrototypeMaterialCategory
  /** Closed [z_mm, t_mm] polygon vertices in meridional section coordinates */
  points: [number, number][]
  centerThicknessMm: number
  edgeThicknessMm: number
  minThicknessMm: number
  refractiveIndexNd: number | null
  abbeVd: number | null
  steepSurface: boolean
  aspheric: boolean
  cementedWithPrev: boolean
  cementedWithNext: boolean
  offAxis: boolean
}

export interface PrototypeSurfaceProfile {
  id: string
  componentId: string
  surfaceId: string
  clearPoints: [number, number][]
  upperRim: [[number, number], [number, number]] | null
  lowerRim: [[number, number], [number, number]] | null
  ticks: [[number, number], [number, number]][]
  aspheric: boolean
  reflective: boolean
}

export interface PrototypeStopBaffle {
  id: string
  componentId: string
  label: string
  zMm: number
  centerTMm: number
  openingRadiusMm: number
  outerRadiusMm: number
  tiltRad: number
  upperInner: [number, number]
  upperOuter: [number, number]
  lowerInner: [number, number]
  lowerOuter: [number, number]
}

export interface PrototypeObservationBar {
  id: string
  label: string
  zMm: number
  centerTMm: number
  tMinMm: number
  tMaxMm: number
  halfHeightMm: number
}

export interface PrototypeRayPolyline {
  id: string
  fieldIndex: number
  fieldLabel: string
  angleDeg: number
  role: 'chief' | 'pupil'
  wavelengthNm: number
  points: [number, number][]
}

export interface PrototypeCallout {
  id: string
  componentId: string
  shortLabel: string
  fullLabel: string
  anchorZMm: number
  anchorTMm: number
}

export interface PrototypeOffAxisNotice {
  id: string
  lateralMm: number
  tiltDeg: number
  folded: boolean
}

export interface PrototypeSolidsSummary {
  status: string
  valid: boolean
  minCentreThicknessMm: number | null
  minEdgeThicknessMm: number | null
  minClearThicknessMm: number | null
  issueCount: number
  issues: { code: string; message: string; elementId?: string }[]
}

export interface PrototypeLayoutModel {
  available: boolean
  configurationId: string | null
  basis: {
    originMm: [number, number, number]
    zAxis: [number, number, number]
    tAxis: [number, number, number]
    planeLabel: string
  }
  polygons: PrototypeLensPolygon[]
  surfaces: PrototypeSurfaceProfile[]
  stops: PrototypeStopBaffle[]
  observations: PrototypeObservationBar[]
  rays: PrototypeRayPolyline[]
  fieldLegend: { fieldIndex: number; label: string; angleDeg: number }[]
  rayBasis: 'engine' | 'snell-preview' | 'none'
  primaryWavelengthNm: number
  callouts: PrototypeCallout[]
  firstVertexZMm: number | null
  lastVertexZMm: number | null
  sensorZMm: number | null
  ttlMm: number | null
  bflMm: number | null
  bounds: { zMin: number; zMax: number; tMin: number; tMax: number }
  scaleBarMm: number
  offAxisElements: PrototypeOffAxisNotice[]
  solidsSummary: PrototypeSolidsSummary | null
}

export interface MultiConfigLayoutStack {
  available: boolean
  configurations: { configurationId: string; layout: PrototypeLayoutModel }[]
  movingComponentIds: string[]
  sharedBounds: { zMin: number; zMax: number; tMin: number; tMax: number }
  alignedToSensor: boolean
  scaleBarMm: number
}

type Vec3 = [number, number, number]
type Quat = [number, number, number, number]

function parseNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function parseVec3(v: unknown): Vec3 | null {
  if (!Array.isArray(v) || v.length !== 3) return null
  const a = parseNum(v[0]), b = parseNum(v[1]), c = parseNum(v[2])
  return a !== null && b !== null && c !== null ? [a, b, c] : null
}

function parseQuat(v: unknown): Quat | null {
  if (!Array.isArray(v) || v.length !== 4) return null
  const w = parseNum(v[0]), x = parseNum(v[1]), y = parseNum(v[2]), z = parseNum(v[3])
  if (w === null || x === null || y === null || z === null) return null
  const norm = Math.hypot(w, x, y, z)
  if (norm < 1e-12) return [1, 0, 0, 0]
  return [w / norm, x / norm, y / norm, z / norm]
}

function addVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function subVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function dotVec(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function crossVec(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function scaleVec(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

function normVec(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2])
  return len > 1e-12 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 0, 1]
}

function rotateVec(q: Quat, v: Vec3): Vec3 {
  const [w, x, y, z] = q
  const [a, b, c] = v
  return [
    (1 - 2 * (y * y + z * z)) * a + 2 * (x * y - z * w) * b + 2 * (x * z + y * w) * c,
    2 * (x * y + z * w) * a + (1 - 2 * (x * x + z * z)) * b + 2 * (y * z - x * w) * c,
    2 * (x * z - y * w) * a + 2 * (y * z + x * w) * b + (1 - 2 * (x * x + y * y)) * c,
  ]
}

function conjugateQuat(q: Quat): Quat {
  return [q[0], -q[1], -q[2], -q[3]]
}

function mulQuat(a: Quat, b: Quat): Quat {
  const [aw, ax, ay, az] = a
  const [bw, bx, by, bz] = b
  const raw: Quat = [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ]
  const n = Math.hypot(raw[0], raw[1], raw[2], raw[3]) || 1
  return [raw[0] / n, raw[1] / n, raw[2] / n, raw[3] / n]
}

function composePose(pPos: Vec3, pQuat: Quat, cPos: Vec3, cQuat: Quat): { pos: Vec3; quat: Quat } {
  return {
    pos: addVec(pPos, rotateVec(pQuat, cPos)),
    quat: mulQuat(pQuat, cQuat),
  }
}

export function evalSurfaceSagMm(
  rAbs: number,
  radiusMm: number | null,
  conic: number,
  aspheres: readonly number[],
): number {
  const r2 = rAbs * rAbs
  let base = 0
  if (radiusMm !== null && Math.abs(radiusMm) > 1e-9) {
    const c = 1 / radiusMm
    const disc = 1 - (1 + conic) * c * c * r2
    base = (c * r2) / (1 + Math.sqrt(Math.max(0, disc)))
  }
  let asph = 0
  let rPow = r2 * r2
  for (let j = 0; j < aspheres.length; j++) {
    asph += aspheres[j]! * rPow
    rPow *= r2
  }
  return base + asph
}

export function evalSurfaceSlopeDr(
  rAbs: number,
  radiusMm: number | null,
  conic: number,
  aspheres: readonly number[],
): number {
  let slope = 0
  if (radiusMm !== null && Math.abs(radiusMm) > 1e-9) {
    const c = 1 / radiusMm
    const disc = 1 - (1 + conic) * c * c * rAbs * rAbs
    slope = (c * rAbs) / Math.sqrt(Math.max(1e-12, disc))
  }
  if (aspheres.length > 0 && rAbs > 0) {
    let rPow = rAbs * rAbs * rAbs
    for (let j = 0; j < aspheres.length; j++) {
      slope += (2 * j + 4) * aspheres[j]! * rPow
      rPow *= rAbs * rAbs
    }
  }
  return slope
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

export function resolveConfigurationDoc(doc: any, configurationId?: string | null): any {
  if (!doc || typeof doc !== 'object') return doc
  const configs = Array.isArray(doc.configurations) ? doc.configurations : []
  if (configs.length === 0) return doc
  const targetId = configurationId && configs.some((c: any) => c?.configuration_id === configurationId)
    ? configurationId
    : configs[0]?.configuration_id
  const cfg = configs.find((c: any) => c?.configuration_id === targetId)
  if (!cfg) return doc
  const clone = structuredClone(doc)
  for (const ov of cfg.component_poses ?? []) {
    const comp = clone.components?.find((c: any) => c?.instance_id === ov?.instance_id)
    if (comp && ov?.nominal_pose) comp.nominal_pose = structuredClone(ov.nominal_pose)
  }
  for (const ov of cfg.observation_poses ?? []) {
    const obs = clone.observations?.find((o: any) => o?.observation_id === ov?.observation_id)
    if (obs && ov?.pose) obs.pose = structuredClone(ov.pose)
  }
  for (const ov of cfg.source_models ?? []) {
    const comp = clone.components?.find((c: any) => c?.instance_id === ov?.instance_id)
    if (comp && ov?.source_model) comp.source_model = structuredClone(ov.source_model)
  }
  if (cfg.system_aperture) clone.system_aperture = structuredClone(cfg.system_aperture)
  return clone
}

export function hasPrototypeGeometry(docOrText: unknown): boolean {
  const doc = parseDoc(docOrText)
  if (!doc || doc.schema !== 'opensci.project') return false
  if (Array.isArray(doc.optical_models) && doc.optical_models.some((m: any) =>
    ['SURFACE_SEQUENCE', 'APERTURE_STOP', 'COMPOUND'].includes(String(m?.model?.model_kind ?? '')),
  )) {
    return true
  }
  if (Array.isArray(doc.components) && doc.components.some((c: any) => c?.product?.optical_sku || c?.optical_role === 'lens' || c?.optical_role === 'mirror')) {
    return true
  }
  return false
}

function isAirMedium(medium: unknown): boolean {
  if (typeof medium !== 'string') return true
  const low = medium.trim().toLowerCase()
  return low === '' || low === 'air' || low === 'vacuum' || low === 'none'
}

function evalMaterialIndex(matEntry: any, wavelengthNm: number): number | null {
  if (!matEntry || typeof matEntry !== 'object') return null
  const disp = matEntry.dispersion
  if (!disp || typeof disp !== 'object') return null
  const kind = String(disp.kind ?? '').toUpperCase()
  const wlUm = wavelengthNm / 1000
  const wl2 = wlUm * wlUm
  if (kind === 'SELLMEIER' && Array.isArray(disp.b) && Array.isArray(disp.c_um2)) {
    let sum = 1
    const len = Math.min(disp.b.length, disp.c_um2.length)
    for (let i = 0; i < len; i++) {
      const b = parseNum(disp.b[i]) ?? 0
      const c = parseNum(disp.c_um2[i]) ?? 0
      const denom = wl2 - c
      if (Math.abs(denom) > 1e-12) sum += (b * wl2) / denom
    }
    return sum > 1 ? Math.sqrt(sum) : null
  }
  if (kind === 'CONSTANT' || kind === 'FIXED') {
    const n = parseNum(disp.n ?? disp.index ?? disp.nd)
    return n !== null && n >= 1 ? n : null
  }
  if (kind === 'CAUCHY' && Array.isArray(disp.coefficients ?? disp.a)) {
    const coeffs = (disp.coefficients ?? disp.a) as unknown[]
    let n = parseNum(coeffs[0]) ?? 1.5
    let inv = 1 / wl2
    for (let i = 1; i < coeffs.length; i++) {
      n += (parseNum(coeffs[i]) ?? 0) * inv
      inv /= wl2
    }
    return n >= 1 ? n : null
  }
  if (kind === 'ABBE' || kind === 'MODEL_GLASS' || disp.nd !== undefined) {
    const nd = parseNum(disp.nd ?? disp.n_d)
    const vd = parseNum(disp.vd ?? disp.v_d)
    if (nd !== null && nd > 1) {
      if (vd !== null && vd > 1) {
        const slope = (nd - 1) / (vd * (1 / (0.48613 ** 2) - 1 / (0.65627 ** 2)))
        return nd + slope * (1 / wl2 - 1 / (0.58756 ** 2))
      }
      return nd
    }
  }
  return null
}

function classifyMaterial(
  materialId: string,
  matMap: Map<string, any>,
  isFlatThinPlate: boolean,
  isReflective: boolean,
  isMoving: boolean,
): { category: PrototypeMaterialCategory; nd: number | null; vd: number | null } {
  const mat = matMap.get(materialId)
  const nd = evalMaterialIndex(mat, 587.56)
  const nF = evalMaterialIndex(mat, 486.13)
  const nC = evalMaterialIndex(mat, 656.27)
  const vd = nd !== null && nF !== null && nC !== null && nF - nC > 1e-7 ? (nd - 1) / (nF - nC) : null

  if (isMoving) return { category: 'moving', nd, vd }
  if (isReflective) return { category: 'mirror', nd, vd }
  const hay = `${materialId} ${mat?.display_name ?? ''} ${mat?.basis ?? ''}`.toUpperCase()
  if (/\b(POLYMER|PMMA|PC|POLYCARBONATE|COP|COC|ZEONEX|APEL|APL|OKP|EP\d|E48R|RESIN|PLASTIC|ACRYLIC)\b/.test(hay)) {
    return { category: 'polymer', nd, vd }
  }
  if (isFlatThinPlate) {
    return { category: 'cover', nd, vd }
  }
  if (/\b(FLINT|SF\d|N-SF|H-ZF|ZF\d|FD\d|TIH|LASF|N-LASF|H-ZLAF|TAFD|PBH|F\d)\b/.test(hay) || (vd !== null && vd < 45) || (nd !== null && nd > 1.68)) {
    return { category: 'flint', nd, vd }
  }
  return { category: 'crown', nd, vd }
}

export const PROTOTYPE_CHORD_TOLERANCE_MM = 0.002

export function pointToSegmentDistanceMm(
  p: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  if (len2 <= 1e-18) return Math.hypot(p[0] - a[0], p[1] - a[1])
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2))
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))
}

export function sampleAdaptiveSurfaceProfile(
  minTau: number,
  maxTau: number,
  evalAtTau: (tau: number) => [number, number],
  chordTolMm = PROTOTYPE_CHORD_TOLERANCE_MM,
): [number, number][] {
  if (!(maxTau > minTau + 1e-12)) return [evalAtTau(minTau)]
  const coarseSegments = 32
  const out: [number, number][] = []
  const maxDepth = 12

  const subdivide = (
    t0: number,
    p0: [number, number],
    t1: number,
    p1: [number, number],
    depth: number,
  ) => {
    const tm = 0.5 * (t0 + t1)
    const pm = evalAtTau(tm)
    const pq1 = evalAtTau(0.75 * t0 + 0.25 * t1)
    const pq3 = evalAtTau(0.25 * t0 + 0.75 * t1)
    const err = Math.max(
      pointToSegmentDistanceMm(pm, p0, p1),
      pointToSegmentDistanceMm(pq1, p0, p1),
      pointToSegmentDistanceMm(pq3, p0, p1),
    )
    if (depth < maxDepth && err > chordTolMm) {
      subdivide(t0, p0, tm, pm, depth + 1)
      subdivide(tm, pm, t1, p1, depth + 1)
    } else {
      out.push(p1)
    }
  }

  let prevTau = minTau
  let prevPt = evalAtTau(minTau)
  out.push(prevPt)
  for (let k = 1; k <= coarseSegments; k++) {
    const nextTau = minTau + ((maxTau - minTau) * k) / coarseSegments
    const nextPt = evalAtTau(nextTau)
    subdivide(prevTau, prevPt, nextTau, nextPt, 0)
    prevTau = nextTau
    prevPt = nextPt
  }
  return out
}

export function pickScaleBarForPixelsPerMm(
  pxPerMm: number,
  targetPx = 96,
  minPx = 32,
  maxPx = 180,
): { scaleMm: number; barPx: number } {
  if (!Number.isFinite(pxPerMm) || pxPerMm <= 0) {
    return { scaleMm: 1, barPx: targetPx }
  }
  const idealMm = targetPx / pxPerMm
  const baseExp = Math.floor(Math.log10(Math.max(1e-12, idealMm)))
  const candidates: number[] = []
  for (let exp = baseExp - 3; exp <= baseExp + 3; exp++) {
    const decade = 10 ** exp
    for (const mult of [1, 2, 5]) {
      const val = Number((mult * decade).toPrecision(6))
      if (val > 0 && Number.isFinite(val)) candidates.push(val)
    }
  }
  const inBounds = candidates.filter(c => {
    const px = c * pxPerMm
    return px >= minPx && px <= maxPx
  })
  const pool = inBounds.length > 0 ? inBounds : candidates
  let best = pool[0] ?? 1
  let bestDiff = Infinity
  for (const c of pool) {
    const diff = Math.abs(Math.log((c * pxPerMm) / targetPx))
    if (diff < bestDiff) {
      bestDiff = diff
      best = c
    }
  }
  return { scaleMm: best, barPx: best * pxPerMm }
}

export function formatScaleBarLabel(scaleMm: number): string {
  if (!Number.isFinite(scaleMm) || scaleMm <= 0) return '1 mm'
  if (scaleMm < 1) {
    const um = Number((scaleMm * 1000).toPrecision(4))
    return `${um} µm`
  }
  if (scaleMm >= 1e6) {
    const km = Number((scaleMm / 1e6).toPrecision(4))
    return `${km} km`
  }
  if (scaleMm >= 1e4) {
    const m = Number((scaleMm / 1e3).toPrecision(4))
    return `${m} m`
  }
  return `${Number(scaleMm.toPrecision(4))} mm`
}

function clipSegmentToBox2D(
  p0: [number, number],
  p1: [number, number],
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
): [[number, number], [number, number]] | null {
  const dx = p1[0] - p0[0]
  const dy = p1[1] - p0[1]
  let t0 = 0
  let t1 = 1
  const checks: [number, number][] = [
    [-dx, p0[0] - xMin],
    [dx, xMax - p0[0]],
    [-dy, p0[1] - yMin],
    [dy, yMax - p0[1]],
  ]
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null
    } else {
      const r = q / p
      if (p < 0) {
        if (r > t1) return null
        if (r > t0) t0 = r
      } else {
        if (r < t0) return null
        if (r < t1) t1 = r
      }
    }
  }
  if (t0 > t1) return null
  return [
    [p0[0] + t0 * dx, p0[1] + t0 * dy],
    [p0[0] + t1 * dx, p0[1] + t1 * dy],
  ]
}

export function clipPolylineToBox2D(
  pts: readonly [number, number][],
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
): [number, number][][] {
  if (pts.length < 2) return []
  const segments: [number, number][][] = []
  let current: [number, number][] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = clipSegmentToBox2D(pts[i]!, pts[i + 1]!, xMin, xMax, yMin, yMax)
    if (!seg) {
      if (current.length >= 2) segments.push(current)
      current = []
      continue
    }
    const [a, b] = seg
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-6) {
      continue
    }
    const last = current.at(-1)
    if (!last) {
      current = [a, b]
    } else if (Math.hypot(last[0] - a[0], last[1] - a[1]) <= 1e-6) {
      current.push(b)
    } else {
      if (current.length >= 2) segments.push(current)
      current = [a, b]
    }
  }
  if (current.length >= 2) segments.push(current)
  return segments
}

function pickNiceScaleBarMm(spanMm: number): number {
  const approxPxPerMm = 760 / Math.max(1e-6, spanMm)
  return pickScaleBarForPixelsPerMm(approxPxPerMm).scaleMm
}

function detectMeridionalBasis(
  doc: any,
  engineSection?: any,
): { originMm: Vec3; zAxis: Vec3; tAxis: Vec3; planeLabel: string } {
  const secBasis = engineSection?.section?.basis
  const eOrigin = parseVec3(secBasis?.origin_mm)
  const eZ = parseVec3(secBasis?.z_axis)
  const eT = parseVec3(secBasis?.t_axis)
  if (eOrigin && eZ && eT && Math.hypot(...eZ) > 0.5 && Math.hypot(...eT) > 0.5) {
    const zAxis = normVec(eZ)
    const rawT = subVec(eT, scaleVec(zAxis, dotVec(eT, zAxis)))
    const tAxis = normVec(Math.hypot(...rawT) > 1e-6 ? rawT : [0, 1, 0])
    return {
      originMm: eOrigin,
      zAxis,
      tAxis,
      planeLabel: formatBasisPlaneLabel(zAxis, tAxis),
    }
  }

  let zAxis: Vec3 = [0, 0, 1]
  const opticalComps = (doc?.components ?? []).filter(
    (c: any) => c?.optical_model_id || c?.product?.optical_sku || ['lens', 'mirror', 'stop'].includes(String(c?.optical_role ?? '')),
  )
  const firstComp = opticalComps[0] ?? doc?.components?.[0]
  const firstQuat = parseQuat(firstComp?.nominal_pose?.quaternion_wxyz)
  if (firstQuat) {
    zAxis = normVec(rotateVec(firstQuat, [0, 0, 1]))
  }
  // Do not let a single tilted front stop/window hijack a straight optical bench axis shared by downstream elements
  const benchItems = [...opticalComps, ...(doc?.observations ?? [])]
  if (benchItems.length >= 2) {
    const pFirst = parseVec3(benchItems[0]?.nominal_pose?.position_mm ?? benchItems[0]?.pose?.position_mm)
    const pLast = parseVec3(benchItems[benchItems.length - 1]?.nominal_pose?.position_mm ?? benchItems[benchItems.length - 1]?.pose?.position_mm)
    if (pFirst && pLast) {
      const span = subVec(pLast, pFirst)
      const spanLen = Math.hypot(...span)
      if (spanLen > 1) {
        const benchDir = scaleVec(span, 1 / spanLen)
        if (dotVec(benchDir, zAxis) > 0.85) {
          let benchAligned = 0
          let firstAligned = 0
          for (const item of benchItems) {
            const q = parseQuat(item?.nominal_pose?.quaternion_wxyz ?? item?.pose?.quaternion_wxyz)
            if (!q) continue
            const iz = normVec(rotateVec(q, [0, 0, 1]))
            if (Math.abs(dotVec(iz, benchDir)) > 0.9999) benchAligned++
            if (Math.abs(dotVec(iz, zAxis)) > 0.9999) firstAligned++
          }
          if (benchAligned > firstAligned) zAxis = benchDir
        }
      }
    }
  }

  // Check if any component or observation has off-axis displacement or tilt perpendicular to zAxis so tAxis captures it!
  let bestOffAxis: Vec3 | null = null
  let bestOffMag = 1e-5
  const refOrigin: Vec3 = [0, 0, 0]
  for (const c of [...(doc?.components ?? []), ...(doc?.observations ?? [])]) {
    const pos = parseVec3(c?.nominal_pose?.position_mm ?? c?.pose?.position_mm)
    if (pos) {
      const rel = subVec(pos, refOrigin)
      const perp = subVec(rel, scaleVec(zAxis, dotVec(rel, zAxis)))
      const mag = Math.hypot(...perp)
      if (mag > bestOffMag) {
        bestOffMag = mag
        bestOffAxis = normVec(perp)
      }
    }
    const q = parseQuat(c?.nominal_pose?.quaternion_wxyz ?? c?.pose?.quaternion_wxyz)
    if (q && bestOffAxis === null) {
      const compZ = rotateVec(q, [0, 0, 1])
      const perpTilt = subVec(compZ, scaleVec(zAxis, dotVec(compZ, zAxis)))
      if (Math.hypot(...perpTilt) > 1e-4) {
        bestOffAxis = normVec(perpTilt)
      }
    }
  }

  let tAxis: Vec3
  if (bestOffAxis) {
    tAxis = bestOffAxis
  } else if (firstQuat) {
    const cand1 = rotateVec(firstQuat, [1, 0, 0])
    const perp1 = subVec(cand1, scaleVec(zAxis, dotVec(cand1, zAxis)))
    if (Math.hypot(...perp1) > 0.2) tAxis = normVec(perp1)
    else {
      const cand2 = rotateVec(firstQuat, [0, 1, 0])
      tAxis = normVec(subVec(cand2, scaleVec(zAxis, dotVec(cand2, zAxis))))
    }
  } else {
    tAxis = Math.abs(zAxis[0]) < 0.9 ? normVec(subVec([1, 0, 0], scaleVec(zAxis, zAxis[0]))) : [0, 1, 0]
  }

  return {
    originMm: [0, 0, 0],
    zAxis,
    tAxis,
    planeLabel: formatBasisPlaneLabel(zAxis, tAxis),
  }
}

function formatBasisPlaneLabel(zAxis: Vec3, tAxis: Vec3): string {
  const axisName = (v: Vec3) => {
    const abs = v.map(Math.abs)
    const idx = abs[0]! >= abs[1]! && abs[0]! >= abs[2]! ? 0 : abs[1]! >= abs[2]! ? 1 : 2
    if (abs[idx]! > 0.96) return `${v[idx]! < 0 ? '-' : '+'}${['X', 'Y', 'Z'][idx]}`
    return 'Axis'
  }
  return `${axisName(zAxis)} / ${axisName(tAxis)}`
}

interface ResolvedMemberInstance {
  componentId: string
  memberId: string | null
  shortLabel: string
  fullLabel: string
  modelId: string
  model: any
  worldPos: Vec3
  worldQuat: Quat
}

function collectResolvedInstances(doc: any, scene?: any): {
  instances: ResolvedMemberInstance[]
  catalogPlaceholders: {
    componentId: string
    label: string
    worldPos: Vec3
    worldQuat: Quat
    radiusMm: number
    zMinMm: number
    zMaxMm: number
    reflective: boolean
  }[]
} {
  const modelMap = new Map<string, any>()
  for (const m of doc?.optical_models ?? []) {
    if (typeof m?.model_id === 'string' && m.model) modelMap.set(m.model_id, m)
  }
  const sceneElements = new Map<string, any>()
  if (Array.isArray(scene?.elements)) {
    for (const el of scene.elements) {
      if (typeof el?.element_id === 'string') sceneElements.set(el.element_id, el)
    }
  }

  const instances: ResolvedMemberInstance[] = []
  const catalogPlaceholders: {
    componentId: string
    label: string
    worldPos: Vec3
    worldQuat: Quat
    radiusMm: number
    zMinMm: number
    zMaxMm: number
    reflective: boolean
  }[] = []

  const multiOpticalComps = (doc?.components ?? []).filter((c: any) => c?.optical_model_id || c?.product?.optical_sku).length > 1

  for (const comp of doc?.components ?? []) {
    if (!comp || typeof comp.instance_id !== 'string') continue
    if (comp.optical_role === 'source' && !comp.optical_model_id && !comp.product?.optical_sku) continue
    const cPos = parseVec3(comp.nominal_pose?.position_mm)
    const cQuat = parseQuat(comp.nominal_pose?.quaternion_wxyz)
    if (!cPos || !cQuat) continue

    if (typeof comp.optical_model_id === 'string' && modelMap.has(comp.optical_model_id)) {
      const topEntry = modelMap.get(comp.optical_model_id)!
      const topModel = topEntry.model
      if (topModel.model_kind === 'COMPOUND' && Array.isArray(topModel.members)) {
        for (const mem of topModel.members) {
          const childEntry = typeof mem?.model_id === 'string' ? modelMap.get(mem.model_id) : undefined
          if (!childEntry?.model) continue
          const mPos = parseVec3(mem.pose?.position_mm) ?? [0, 0, 0]
          const mQuat = parseQuat(mem.pose?.quaternion_wxyz) ?? [1, 0, 0, 0]
          const composed = composePose(cPos, cQuat, mPos, mQuat)
          const memId = typeof mem.member_id === 'string' ? mem.member_id : null
          const shortLabel = multiOpticalComps && memId
            ? `${comp.instance_id}/${memId}`
            : (memId ?? comp.instance_id)
          instances.push({
            componentId: comp.instance_id,
            memberId: memId,
            shortLabel,
            fullLabel: `${comp.instance_id}${memId ? ` / ${memId}` : ''}${childEntry.display_name ? ` · ${childEntry.display_name}` : ''}`,
            modelId: childEntry.model_id,
            model: childEntry.model,
            worldPos: composed.pos,
            worldQuat: composed.quat,
          })
        }
      } else {
        instances.push({
          componentId: comp.instance_id,
          memberId: null,
          shortLabel: comp.instance_id,
          fullLabel: `${comp.instance_id}${topEntry.display_name ? ` · ${topEntry.display_name}` : ''}`,
          modelId: topEntry.model_id,
          model: topModel,
          worldPos: cPos,
          worldQuat: cQuat,
        })
      }
    } else if (comp.product?.optical_sku || sceneElements.has(comp.instance_id)) {
      const sEl = sceneElements.get(comp.instance_id)
      const g = sEl?.geometry
      let radiusMm = 12.7
      let zMinMm = 0
      let zMaxMm = 4
      if (g && typeof g === 'object') {
        if (typeof g.edge_radius_mm === 'number' && g.edge_radius_mm > 0) radiusMm = g.edge_radius_mm
        else if (typeof g.diameter_mm === 'number' && g.diameter_mm > 0) radiusMm = g.diameter_mm / 2
        else if (Array.isArray(g.half_extents_mm) && typeof g.half_extents_mm[0] === 'number') radiusMm = Math.max(g.half_extents_mm[0], g.half_extents_mm[1] ?? 0)
        if (typeof g.z_min_mm === 'number' && typeof g.z_max_mm === 'number' && g.z_max_mm >= g.z_min_mm) {
          zMinMm = g.z_min_mm
          zMaxMm = g.z_max_mm
        } else if (Array.isArray(g.half_extents_mm) && typeof g.half_extents_mm[2] === 'number') {
          const cz = Array.isArray(g.center_mm) && typeof g.center_mm[2] === 'number' ? g.center_mm[2] : 0
          zMinMm = cz - g.half_extents_mm[2]
          zMaxMm = cz + g.half_extents_mm[2]
        }
      }
      const sku = String(comp.product?.optical_sku ?? '')
      const reflective = comp.optical_role === 'mirror' || /mirror|reflect/i.test(sku)
      catalogPlaceholders.push({
        componentId: comp.instance_id,
        label: sku ? `${comp.instance_id} (${sku})` : comp.instance_id,
        worldPos: cPos,
        worldQuat: cQuat,
        radiusMm,
        zMinMm,
        zMaxMm: Math.max(zMinMm + 0.8, zMaxMm),
        reflective,
      })
    }
  }
  return { instances, catalogPlaceholders }
}

interface CoaxialTraceItem {
  kind: 'surface' | 'stop'
  zVertexMm: number
  centerTMm: number
  worldPos: Vec3
  worldQuat: Quat
  invQuat: Quat
  localZMm: number
  radiusMm: number | null
  conic: number
  aspheres: number[]
  clearRadiusMm: number
  nAfter: number
  reflective: boolean
}

function traceSnellPreviewRays(
  traceItems: readonly CoaxialTraceItem[],
  basis: { originMm: Vec3; zAxis: Vec3; tAxis: Vec3 },
  sensorPlane: { zMm: number; worldPos: Vec3; worldNormal: Vec3 } | null,
  sensorHalfHeightMm: number,
  wavelengthNm: number,
  zShiftMm: number,
): { rays: PrototypeRayPolyline[]; legend: { fieldIndex: number; label: string; angleDeg: number }[] } {
  if (traceItems.length === 0) return { rays: [], legend: [] }
  const sorted = [...traceItems].sort((a, b) => a.zVertexMm - b.zVertexMm)
  const firstZ = sorted[0]!.zVertexMm
  const lastZ = sorted[sorted.length - 1]!.zVertexMm
  const sensorZMm = sensorPlane?.zMm ?? null
  const targetZ = sensorZMm !== null && sensorZMm > lastZ + 0.05 ? sensorZMm : lastZ + Math.max(5, (lastZ - firstZ) * 0.25)

  const stopItem = sorted.find(it => it.kind === 'stop') ?? sorted[0]!
  const stopZ = stopItem.zVertexMm
  const firstClear = sorted[0]!.clearRadiusMm
  const pupilRadius = Math.min(stopItem.clearRadiusMm, firstClear) * 0.88
  if (!(pupilRadius > 1e-4)) return { rays: [], legend: [] }

  const projectWorld = (w: Vec3): [number, number] => {
    const rel = subVec(w, basis.originMm)
    return [dotVec(rel, basis.zAxis), dotVec(rel, basis.tAxis)]
  }

  // Estimate reasonable maximum half-field angle from sensor half-height and approximate track
  const approxSpan = Math.max(6, targetZ - stopZ)
  const estMaxDeg = sensorHalfHeightMm > 0
    ? Math.min(34, Math.max(4, (Math.atan(sensorHalfHeightMm / approxSpan) * 180) / Math.PI))
    : 8
  const candidateFractions = [0, 0.45, 0.75, 1.0]

  const traceSingleRay = (yAtStop: number, angleRad: number): [number, number][] | null => {
    const span = Math.max(8, targetZ - firstZ)
    const zLaunch = firstZ - Math.max(3.5, span * 0.14)
    const tLaunch = stopItem.centerTMm + yAtStop + (zLaunch - stopZ) * Math.tan(angleRad)
    let rayPos: Vec3 = addVec(
      basis.originMm,
      addVec(scaleVec(basis.zAxis, zLaunch), scaleVec(basis.tAxis, tLaunch)),
    )
    let rayDir: Vec3 = normVec(
      addVec(
        scaleVec(basis.zAxis, Math.cos(angleRad)),
        scaleVec(basis.tAxis, Math.sin(angleRad)),
      ),
    )
    let curN = 1.0
    const [z0Proj, t0Proj] = projectWorld(rayPos)
    const pts: [number, number][] = [[z0Proj + zShiftMm, t0Proj]]

    for (const item of sorted) {
      const pLoc = rotateVec(item.invQuat, subVec(rayPos, item.worldPos))
      const dLoc = rotateVec(item.invQuat, rayDir)

      if (item.kind === 'stop') {
        if (Math.abs(dLoc[2]) < 1e-9) return null
        const s = (item.localZMm - pLoc[2]) / dLoc[2]
        if (s < -1e-5) return null
        const hitLoc: Vec3 = [pLoc[0] + s * dLoc[0], pLoc[1] + s * dLoc[1], item.localZMm]
        if (Math.hypot(hitLoc[0], hitLoc[1]) > item.clearRadiusMm + 1e-5) return null
        rayPos = addVec(item.worldPos, rotateVec(item.worldQuat, hitLoc))
        const [pz, pt] = projectWorld(rayPos)
        pts.push([pz + zShiftMm, pt])
        continue
      }

      // 3D Newton-Raphson intersection in the element's exact rotated local frame
      let s = Math.abs(dLoc[2]) > 1e-9 ? (item.localZMm - pLoc[2]) / dLoc[2] : 0
      let converged = false
      for (let iter = 0; iter < 18; iter++) {
        const x = pLoc[0] + s * dLoc[0]
        const y = pLoc[1] + s * dLoc[1]
        const z = pLoc[2] + s * dLoc[2]
        const rLocal = Math.hypot(x, y)
        if (item.radiusMm !== null && Math.abs(item.radiusMm) > 1e-9) {
          const c = 1 / item.radiusMm
          if (1 - (1 + item.conic) * c * c * rLocal * rLocal < 1e-7) break
        }
        const sag = evalSurfaceSagMm(rLocal, item.radiusMm, item.conic, item.aspheres)
        const f = z - (item.localZMm + sag)
        if (Math.abs(f) < 1e-10) {
          converged = true
          break
        }
        const dSagDr = evalSurfaceSlopeDr(rLocal, item.radiusMm, item.conic, item.aspheres)
        const drDs = rLocal > 1e-12 ? (x * dLoc[0] + y * dLoc[1]) / rLocal : 0
        const dfDs = dLoc[2] - dSagDr * drDs
        if (Math.abs(dfDs) < 1e-9) break
        s -= f / dfDs
      }
      if (!converged || s < -1e-4) return null
      const hitLoc: Vec3 = [
        pLoc[0] + s * dLoc[0],
        pLoc[1] + s * dLoc[1],
        pLoc[2] + s * dLoc[2],
      ]
      const rHit = Math.hypot(hitLoc[0], hitLoc[1])
      if (rHit > item.clearRadiusMm + 1e-4) return null

      const slope = evalSurfaceSlopeDr(rHit, item.radiusMm, item.conic, item.aspheres)
      const gx = rHit > 1e-12 ? -slope * (hitLoc[0] / rHit) : 0
      const gy = rHit > 1e-12 ? -slope * (hitLoc[1] / rHit) : 0
      let nLoc = normVec([gx, gy, 1])
      let cosI = -dotVec(nLoc, dLoc)
      if (cosI < 0) {
        nLoc = scaleVec(nLoc, -1)
        cosI = -cosI
      }

      let dLocNext: Vec3
      if (item.reflective) {
        dLocNext = normVec(addVec(dLoc, scaleVec(nLoc, 2 * cosI)))
      } else {
        const nextN = item.nAfter
        const eta = curN / nextN
        const sin2T = eta * eta * Math.max(0, 1 - cosI * cosI)
        if (sin2T > 1) return null // TIR
        const cosT = Math.sqrt(Math.max(0, 1 - sin2T))
        dLocNext = normVec(addVec(scaleVec(dLoc, eta), scaleVec(nLoc, eta * cosI - cosT)))
        curN = nextN
      }

      rayPos = addVec(item.worldPos, rotateVec(item.worldQuat, hitLoc))
      rayDir = normVec(rotateVec(item.worldQuat, dLocNext))
      const [pz, pt] = projectWorld(rayPos)
      pts.push([pz + zShiftMm, pt])
    }

    let terminatedOnSensor = false
    const maxPreviewRayTravel = Math.max(500, Math.abs(lastZ - firstZ) * 20, Math.abs(targetZ - firstZ) * 10)
    if (sensorPlane) {
      const denom = dotVec(rayDir, sensorPlane.worldNormal)
      if (Math.abs(denom) > 1e-3) {
        const sEnd = dotVec(subVec(sensorPlane.worldPos, rayPos), sensorPlane.worldNormal) / denom
        if (sEnd > 1e-4 && sEnd <= maxPreviewRayTravel) {
          const endWorld = addVec(rayPos, scaleVec(rayDir, sEnd))
          const [ez, et] = projectWorld(endWorld)
          pts.push([ez + zShiftMm, et])
          terminatedOnSensor = true
        }
      }
    }
    if (!terminatedOnSensor) {
      const [curZProj] = projectWorld(rayPos)
      const dzProj = dotVec(rayDir, basis.zAxis)
      const fallbackAdvance = Math.max(5, (lastZ - firstZ) * 0.25, Math.min(maxPreviewRayTravel * 0.25, Math.abs(curZProj - zLaunch)))
      let sEnd = 0
      if (dzProj > 1e-3) {
        const forwardZ = Math.max(targetZ, curZProj + fallbackAdvance)
        sEnd = Math.min(maxPreviewRayTravel, (forwardZ - curZProj) / dzProj)
      } else if (dzProj < -1e-3) {
        const backwardZ = Math.min(zLaunch, curZProj - fallbackAdvance)
        sEnd = Math.min(maxPreviewRayTravel, (backwardZ - curZProj) / dzProj)
      } else {
        sEnd = Math.min(maxPreviewRayTravel, fallbackAdvance)
      }
      if (sEnd > 1e-6) {
        const endWorld = addVec(rayPos, scaleVec(rayDir, sEnd))
        const [ez, et] = projectWorld(endWorld)
        pts.push([ez + zShiftMm, et])
      }
    }
    return pts.length >= 2 ? pts : null
  }

  // Find max unvignetted chief-ray angle up to estMaxDeg
  let maxValidDeg = estMaxDeg
  while (maxValidDeg > 0.5 && !traceSingleRay(0, (maxValidDeg * Math.PI) / 180)) {
    maxValidDeg *= 0.78
  }

  const rays: PrototypeRayPolyline[] = []
  const legend: { fieldIndex: number; label: string; angleDeg: number }[] = []
  const pupilOffsets = [-1, -0.5, 0, 0.5, 1]

  for (let fIdx = 0; fIdx < candidateFractions.length; fIdx++) {
    const frac = candidateFractions[fIdx]!
    const angleDeg = Number((frac * maxValidDeg).toFixed(1))
    if (fIdx > 0 && angleDeg <= (legend.at(-1)?.angleDeg ?? 0) + 0.15) continue
    const angleRad = (angleDeg * Math.PI) / 180
    let fieldCount = 0
    for (let rIdx = 0; rIdx < pupilOffsets.length; rIdx++) {
      const pFrac = pupilOffsets[rIdx]!
      let pts = traceSingleRay(pFrac * pupilRadius, angleRad)
      // Gentle vignetting backoff for marginal off-axis rays so partially vignetted oblique bundles still trace cleanly
      if (!pts && pFrac !== 0) {
        for (const shrink of [0.75, 0.5, 0.3]) {
          pts = traceSingleRay(pFrac * pupilRadius * shrink, angleRad)
          if (pts) break
        }
      }
      if (!pts) continue
      fieldCount++
      rays.push({
        id: `preview-f${fIdx}-r${rIdx}`,
        fieldIndex: fIdx,
        fieldLabel: `${frac.toFixed(1)}F · ${angleDeg.toFixed(1)}°`,
        angleDeg,
        role: pFrac === 0 ? 'chief' : 'pupil',
        wavelengthNm,
        points: pts,
      })
    }
    if (fieldCount > 0) {
      legend.push({
        fieldIndex: fIdx,
        label: `${frac.toFixed(1)}F (${angleDeg.toFixed(1)}°)`,
        angleDeg,
      })
    }
  }

  return { rays, legend }
}

export function buildPrototypeLayout(
  docOrText: unknown,
  options?: {
    configurationId?: string | null
    engineSection?: any
    scene?: any
    movingComponentIds?: ReadonlySet<string>
    alignToSensor?: boolean
    tracePreviewRays?: boolean
  },
): PrototypeLayoutModel {
  const rawDoc = parseDoc(docOrText)
  const emptyBasis = {
    originMm: [0, 0, 0] as Vec3,
    zAxis: [0, 0, 1] as Vec3,
    tAxis: [1, 0, 0] as Vec3,
    planeLabel: '+Z / +X',
  }
  if (!rawDoc || rawDoc.schema !== 'opensci.project') {
    return {
      available: false,
      configurationId: options?.configurationId ?? null,
      basis: emptyBasis,
      polygons: [],
      surfaces: [],
      stops: [],
      observations: [],
      rays: [],
      fieldLegend: [],
      rayBasis: 'none',
      primaryWavelengthNm: 587.56,
      callouts: [],
      firstVertexZMm: null,
      lastVertexZMm: null,
      sensorZMm: null,
      ttlMm: null,
      bflMm: null,
      bounds: { zMin: 0, zMax: 10, tMin: -5, tMax: 5 },
      scaleBarMm: 2,
      offAxisElements: [],
      solidsSummary: null,
    }
  }

  const configs = Array.isArray(rawDoc.configurations) ? rawDoc.configurations : []
  const resolvedConfigId = configs.length > 0
    ? (options?.configurationId && configs.some((c: any) => c?.configuration_id === options.configurationId)
        ? options.configurationId
        : String(configs[0]?.configuration_id ?? ''))
    : null

  const doc = resolveConfigurationDoc(rawDoc, resolvedConfigId)
  const basis = detectMeridionalBasis(doc, options?.engineSection)
  const matMap = new Map<string, any>()
  for (const m of doc.model_materials ?? []) {
    if (typeof m?.material_id === 'string') matMap.set(m.material_id, m)
  }

  let primaryWavelengthNm = 587.56
  for (const c of doc.components ?? []) {
    const wl = parseNum(c?.source_model?.wavelength_nm)
    if (wl !== null && wl >= 100 && wl <= 20000) {
      primaryWavelengthNm = wl
      break
    }
  }

  const projectWorld = (w: Vec3): [number, number] => {
    const rel = subVec(w, basis.originMm)
    return [dotVec(rel, basis.zAxis), dotVec(rel, basis.tAxis)]
  }

  const { instances, catalogPlaceholders } = collectResolvedInstances(doc, options?.scene)
  const movingSet = options?.movingComponentIds ?? new Set<string>()

  // Index optional Engine solids report by (instance_id, member_id, gap_index)
  const solidsReport = options?.engineSection?.solids
  const solidsGapMap = new Map<string, any>()
  let solidsSummary: PrototypeSolidsSummary | null = null
  if (solidsReport && solidsReport.schema === 'opensci.optical_solids_report') {
    let minCentre: number | null = null
    let minEdge: number | null = null
    let minClear: number | null = null
    for (const el of solidsReport.elements ?? []) {
      const keyPrefix = `${el.instance_id ?? ''}::${el.member_id ?? ''}`
      for (const [gIdx, gap] of (el.gaps ?? []).entries()) {
        solidsGapMap.set(`${keyPrefix}::${gIdx}`, gap)
        if (!isAirMedium(gap.medium)) {
          if (typeof gap.centre_thickness_mm === 'number') minCentre = minCentre === null ? gap.centre_thickness_mm : Math.min(minCentre, gap.centre_thickness_mm)
          if (typeof gap.edge_thickness_mm === 'number') minEdge = minEdge === null ? gap.edge_thickness_mm : Math.min(minEdge, gap.edge_thickness_mm)
          if (typeof gap.clear_aperture_min_thickness_mm === 'number') minClear = minClear === null ? gap.clear_aperture_min_thickness_mm : Math.min(minClear, gap.clear_aperture_min_thickness_mm)
        }
      }
    }
    const rawIssues = Array.isArray(solidsReport.issues) ? solidsReport.issues : []
    solidsSummary = {
      status: String(solidsReport.status ?? 'UNKNOWN'),
      valid: solidsReport.status === 'VALID' && rawIssues.length === 0,
      minCentreThicknessMm: minCentre,
      minEdgeThicknessMm: minEdge,
      minClearThicknessMm: minClear,
      issueCount: rawIssues.length,
      issues: rawIssues.slice(0, 16).map((iss: any) => ({
        code: String(iss?.code ?? 'ISSUE'),
        message: String(iss?.message ?? JSON.stringify(iss)),
        ...(typeof iss?.instance_id === 'string' ? { elementId: iss.instance_id } : {}),
      })),
    }
  }

  const polygons: PrototypeLensPolygon[] = []
  const surfaces: PrototypeSurfaceProfile[] = []
  const stops: PrototypeStopBaffle[] = []
  const observations: PrototypeObservationBar[] = []
  const callouts: PrototypeCallout[] = []
  const offAxisElements: PrototypeOffAxisNotice[] = []
  const coaxialTraceItems: CoaxialTraceItem[] = []
  let canTracePreview = catalogPlaceholders.length === 0
  const bAxis = normVec(crossVec(basis.zAxis, basis.tAxis))

  // Index optional Engine opensci.optical_section 1.0 elements by (unit_id/element_id, member_id)
  const engineSectionElements = new Map<string, any>()
  if (
    options?.engineSection?.section?.schema === 'opensci.optical_section' &&
    Array.isArray(options.engineSection.section.elements)
  ) {
    for (const el of options.engineSection.section.elements) {
      if (typeof el?.element_id === 'string') {
        engineSectionElements.set(el.element_id, el)
      }
      if (typeof el?.unit_id === 'string' && typeof el?.member_id === 'string') {
        engineSectionElements.set(`${el.unit_id}/${el.member_id}`, el)
      }
    }
  }

  let firstVertexZ: number | null = null
  let lastVertexZ: number | null = null

  for (const inst of instances) {
    const invQuat = conjugateQuat(inst.worldQuat)
    const localZWorld = rotateVec(inst.worldQuat, [0, 0, 1])
    const cosTilt = dotVec(localZWorld, basis.zAxis)
    const tiltRad = Math.acos(Math.max(-1, Math.min(1, Math.abs(cosTilt))))
    const tiltDeg = (tiltRad * 180) / Math.PI
    const folded = Math.abs(cosTilt) < Math.cos((15 * Math.PI) / 180)
    const relWorld = subVec(inst.worldPos, basis.originMm)
    const [, centerT] = projectWorld(inst.worldPos)
    const outOfPlaneMm = Math.abs(dotVec(relWorld, bAxis))
    const outOfPlaneTiltSin = Math.abs(dotVec(localZWorld, bAxis))
    const isOffAxis = Math.abs(centerT) > 1e-3 || outOfPlaneMm > 1e-3 || tiltDeg > 0.02
    if (isOffAxis) {
      offAxisElements.push({
        id: inst.memberId ? `${inst.componentId}/${inst.memberId}` : inst.componentId,
        lateralMm: Number(centerT.toFixed(4)),
        tiltDeg: Number(tiltDeg.toFixed(3)),
        folded,
      })
    }
    // 3D local-frame Snell preview accurately traces in-plane tilts/decenters up to 15°; disable only when folded or out of the meridional plane
    if (folded || Math.abs(centerT) > 2.5 || outOfPlaneMm > 1e-3 || outOfPlaneTiltSin > 1e-4) {
      canTracePreview = false
    }

    // Local transverse unit vector aligned with global basis.tAxis
    const tInLocal = rotateVec(invQuat, basis.tAxis)
    const perpLen = Math.hypot(tInLocal[0], tInLocal[1])
    const localTransverse: Vec3 = perpLen > 1e-6 ? [tInLocal[0] / perpLen, tInLocal[1] / perpLen, 0] : [1, 0, 0]

    const localToMeridional = (tau: number, zLocal: number): [number, number] => {
      const localPt: Vec3 = [localTransverse[0] * tau, localTransverse[1] * tau, zLocal]
      const worldPt = addVec(inst.worldPos, rotateVec(inst.worldQuat, localPt))
      return projectWorld(worldPt)
    }

    const instSectionKey = inst.memberId ? `${inst.componentId}/${inst.memberId}` : inst.componentId
    const engElement = engineSectionElements.get(instSectionKey)

    const kind = String(inst.model?.model_kind ?? '')
    if (kind === 'APERTURE_STOP') {
      const openR = parseNum(inst.model.opening_radius_mm) ?? 2
      const rawEdge = parseNum(inst.model.edge_radius_mm)
      const edgeR = rawEdge !== null && rawEdge > openR ? rawEdge : openR * 1.2
      const planeZ = parseNum(inst.model.plane_z_mm) ?? 0
      const [zMm, tMm] = localToMeridional(0, planeZ)
      const upperInner = localToMeridional(openR, planeZ)
      const upperOuter = localToMeridional(edgeR, planeZ)
      const lowerInner = localToMeridional(-openR, planeZ)
      const lowerOuter = localToMeridional(-edgeR, planeZ)
      const signedTilt = Math.atan2(
        dotVec(localZWorld, basis.tAxis),
        dotVec(localZWorld, basis.zAxis),
      )
      stops.push({
        id: `${inst.componentId}/${inst.memberId ?? 'STOP'}`,
        componentId: inst.componentId,
        label: inst.shortLabel,
        zMm,
        centerTMm: tMm,
        openingRadiusMm: openR,
        outerRadiusMm: edgeR,
        tiltRad: signedTilt,
        upperInner,
        upperOuter,
        lowerInner,
        lowerOuter,
      })
      callouts.push({
        id: `callout-${inst.componentId}-${inst.memberId ?? 'STOP'}`,
        componentId: inst.componentId,
        shortLabel: inst.shortLabel,
        fullLabel: inst.fullLabel,
        anchorZMm: upperOuter[0],
        anchorTMm: Math.max(upperOuter[1], lowerOuter[1]),
      })
      coaxialTraceItems.push({
        kind: 'stop',
        zVertexMm: zMm,
        centerTMm: tMm,
        worldPos: inst.worldPos,
        worldQuat: inst.worldQuat,
        invQuat,
        localZMm: planeZ,
        radiusMm: null,
        conic: 0,
        aspheres: [],
        clearRadiusMm: openR,
        nAfter: 1.0,
        reflective: false,
      })
      continue
    }

    if (kind !== 'SURFACE_SEQUENCE' || !Array.isArray(inst.model.surfaces) || inst.model.surfaces.length === 0) {
      continue
    }

    const rawSurfaces: any[] = inst.model.surfaces
    const media: string[] = Array.isArray(inst.model.media) ? inst.model.media.map(String) : []
    const maxClear = Math.max(
      0.5,
      ...rawSurfaces.map(s => parseNum(s?.clear_radius_mm) ?? 0),
    )
    const modelEdgeR = Math.max(maxClear, parseNum(inst.model.edge_radius_mm) ?? maxClear)
    const engSurfacesList: any[] = Array.isArray(engElement?.surfaces) ? engElement.surfaces : []

    interface EvaluatedSurface {
      surfaceId: string
      vertexZLocal: number
      vertexZWorld: number
      vertexTWorld: number
      radiusMm: number | null
      conic: number
      aspheres: number[]
      clearR: number
      edgeR: number
      clearPoints: [number, number][]
      fullProfilePoints: [number, number][]
      upperRimEnd: [number, number]
      lowerRimEnd: [number, number]
      reflective: boolean
      steep: boolean
    }

    const pushDedupPt = (arr: [number, number][], pt: [number, number]) => {
      const prev = arr.at(-1)
      if (!prev || Math.hypot(prev[0] - pt[0], prev[1] - pt[1]) > 1e-7) {
        arr.push(pt)
      }
    }

    const evalSurfs: EvaluatedSurface[] = []
    for (let sIdx = 0; sIdx < rawSurfaces.length; sIdx++) {
      const s = rawSurfaces[sIdx]!
      const surfaceId = String(s.surface_id ?? `S${sIdx + 1}`)
      const vertexZLocal = parseNum(s.vertex_z_mm) ?? 0
      const rawRadius = parseNum(s.radius_mm)
      const radiusMm = rawRadius !== null && Math.abs(rawRadius) > 1e-9 ? rawRadius : null
      const conic = parseNum(s.conic) ?? 0
      const aspheres: number[] = Array.isArray(s.aspheric_coefficients)
        ? s.aspheric_coefficients.map((v: unknown) => parseNum(v) ?? 0)
        : []
      const clearR = Math.max(0.1, parseNum(s.clear_radius_mm) ?? maxClear)
      const reflective = String(s.traced ?? '').toUpperCase() === 'REFLECTED'

      let safeClearR = clearR
      let steep = false
      if (radiusMm !== null) {
        const c = 1 / radiusMm
        if (Math.abs(clearR * c) > 0.9) steep = true
        if (1 + conic > 0) {
          const maxDomain = 0.9999 / Math.sqrt((1 + conic) * c * c)
          if (safeClearR > maxDomain) {
            safeClearR = maxDomain
            steep = true
          }
        }
      }

      const edgeSag = evalSurfaceSagMm(safeClearR, radiusMm, conic, aspheres)
      const edgeR = Math.max(safeClearR, modelEdgeR)

      // 1) Prefer authoritative Engine opensci.optical_section 1.0 CLEAR_APERTURE & RIM segments when present
      const matchedEngSurf =
        engSurfacesList.find(es => String(es?.surface_id ?? '') === surfaceId) ??
        (engSurfacesList.length === rawSurfaces.length ? engSurfacesList[sIdx] : undefined)

      let clearPoints: [number, number][] = []
      let fullProfilePoints: [number, number][] = []
      let lowerRimSeg: [[number, number], [number, number]] | null = null
      let upperRimSeg: [[number, number], [number, number]] | null = null

      if (matchedEngSurf && Array.isArray(matchedEngSurf.segments)) {
        const engClear: [number, number][] = []
        const engLowerRim: [number, number][] = []
        const engUpperRim: [number, number][] = []
        const engFull: [number, number][] = []
        for (const seg of matchedEngSurf.segments) {
          const zone = String(seg?.zone ?? '').toUpperCase()
          const rawPts = Array.isArray(seg?.points) ? seg.points : []
          const validPts: [number, number][] = []
          for (const rp of rawPts) {
            if (Array.isArray(rp) && rp.length === 2 && Number.isFinite(rp[0]) && Number.isFinite(rp[1])) {
              // Engine optical_section points are [t_mm, z_mm] -> convert to [z_mm, t_mm]
              validPts.push([Number(rp[1]), Number(rp[0])])
            }
          }
          if (validPts.length === 0) continue
          for (const vp of validPts) pushDedupPt(engFull, vp)
          if (zone === 'CLEAR_APERTURE' || zone === 'CLEAR') {
            for (const vp of validPts) pushDedupPt(engClear, vp)
          } else if (zone === 'RIM') {
            const avgT = validPts.reduce((acc, vp) => acc + vp[1], 0) / validPts.length
            const targetRim = avgT <= 0 ? engLowerRim : engUpperRim
            for (const vp of validPts) pushDedupPt(targetRim, vp)
          }
        }
        if (engClear.length >= 2 && engFull.length >= 2) {
          if (engClear[0]![1] > engClear[engClear.length - 1]![1]) engClear.reverse()
          if (engFull[0]![1] > engFull[engFull.length - 1]![1]) engFull.reverse()
          clearPoints = engClear
          fullProfilePoints = engFull
          if (engLowerRim.length >= 2) {
            lowerRimSeg = [engLowerRim[engLowerRim.length - 1]!, engLowerRim[0]!]
          }
          if (engUpperRim.length >= 2) {
            upperRimSeg = [engUpperRim[0]!, engUpperRim[engUpperRim.length - 1]!]
          }
        }
      }

      // 2) Fallback / pre-run preview: adaptive chord-error subdivision strictly <= 0.002 mm
      if (clearPoints.length < 2) {
        clearPoints = sampleAdaptiveSurfaceProfile(
          -safeClearR,
          safeClearR,
          tau => localToMeridional(tau, vertexZLocal + evalSurfaceSagMm(Math.abs(tau), radiusMm, conic, aspheres)),
          PROTOTYPE_CHORD_TOLERANCE_MM,
        )
        const upperClearPt = clearPoints[clearPoints.length - 1]!
        const lowerClearPt = clearPoints[0]!
        const upperRimPt = localToMeridional(edgeR, vertexZLocal + edgeSag)
        const lowerRimPt = localToMeridional(-edgeR, vertexZLocal + edgeSag)
        if (edgeR > safeClearR + 1e-4) {
          lowerRimSeg = [lowerClearPt, lowerRimPt]
          upperRimSeg = [upperClearPt, upperRimPt]
          fullProfilePoints = [lowerRimPt, ...clearPoints, upperRimPt]
        } else {
          fullProfilePoints = [...clearPoints]
        }
      }

      const upperClearPt = clearPoints[clearPoints.length - 1]!
      const lowerClearPt = clearPoints[0]!
      const upperRimEnd = fullProfilePoints[fullProfilePoints.length - 1]!
      const lowerRimEnd = fullProfilePoints[0]!
      const [vZ, vT] = localToMeridional(0, vertexZLocal)

      if (!folded) {
        firstVertexZ = firstVertexZ === null ? vZ : Math.min(firstVertexZ, vZ)
        lastVertexZ = lastVertexZ === null ? vZ : Math.max(lastVertexZ, vZ)
      }

      const tickLen = Math.max(0.15, edgeR * 0.045)
      const upperTickIn = localToMeridional(safeClearR, vertexZLocal + edgeSag + tickLen * 0.25)
      const lowerTickIn = localToMeridional(-safeClearR, vertexZLocal + edgeSag + tickLen * 0.25)

      surfaces.push({
        id: `${inst.componentId}/${inst.memberId ?? 'M'}/${surfaceId}`,
        componentId: inst.componentId,
        surfaceId,
        clearPoints,
        upperRim: upperRimSeg,
        lowerRim: lowerRimSeg,
        ticks: [
          [upperClearPt, upperTickIn],
          [lowerClearPt, lowerTickIn],
        ],
        aspheric: aspheres.some(a => Math.abs(a) > 0) || Math.abs(conic) > 0,
        reflective,
      })

      const mediumAfter = sIdx < media.length ? media[sIdx]! : 'air'
      let nAfter = 1.0
      if (!isAirMedium(mediumAfter)) {
        const solvedN = evalMaterialIndex(matMap.get(mediumAfter), primaryWavelengthNm)
        if (solvedN === null) canTracePreview = false
        else nAfter = solvedN
      }

      coaxialTraceItems.push({
        kind: 'surface',
        zVertexMm: vZ,
        centerTMm: vT,
        worldPos: inst.worldPos,
        worldQuat: inst.worldQuat,
        invQuat,
        localZMm: vertexZLocal,
        radiusMm,
        conic,
        aspheres,
        clearRadiusMm: safeClearR,
        nAfter,
        reflective,
      })

      evalSurfs.push({
        surfaceId,
        vertexZLocal,
        vertexZWorld: vZ,
        vertexTWorld: vT,
        radiusMm,
        conic,
        aspheres,
        clearR: safeClearR,
        edgeR,
        clearPoints,
        fullProfilePoints,
        upperRimEnd,
        lowerRimEnd,
        reflective,
        steep,
      })
    }

    // Build closed 2D lens cross-section polygons for every non-air medium gap
    let anchorZSum = 0
    let anchorCount = 0
    let maxTopT = -Infinity

    for (let gIdx = 0; gIdx < evalSurfs.length - 1; gIdx++) {
      const med = media[gIdx] ?? 'air'
      if (isAirMedium(med)) continue
      const front = evalSurfs[gIdx]!
      const back = evalSurfs[gIdx + 1]!
      const pairEdgeR = Math.max(front.edgeR, back.edgeR)

      const frontEdgeSag = evalSurfaceSagMm(front.clearR, front.radiusMm, front.conic, front.aspheres)
      const backEdgeSag = evalSurfaceSagMm(back.clearR, back.radiusMm, back.conic, back.aspheres)

      // Preserve complete Engine / chord-adaptive profile points (including curved or flat RIM segments)
      const polyPts: [number, number][] = []
      if (pairEdgeR > front.edgeR + 1e-4) {
        pushDedupPt(polyPts, localToMeridional(-pairEdgeR, front.vertexZLocal + frontEdgeSag))
      }
      for (const pt of front.fullProfilePoints) pushDedupPt(polyPts, pt)
      if (pairEdgeR > front.edgeR + 1e-4) {
        pushDedupPt(polyPts, localToMeridional(pairEdgeR, front.vertexZLocal + frontEdgeSag))
      }
      if (pairEdgeR > back.edgeR + 1e-4) {
        pushDedupPt(polyPts, localToMeridional(pairEdgeR, back.vertexZLocal + backEdgeSag))
      }
      for (let k = back.fullProfilePoints.length - 1; k >= 0; k--) {
        pushDedupPt(polyPts, back.fullProfilePoints[k]!)
      }
      if (pairEdgeR > back.edgeR + 1e-4) {
        pushDedupPt(polyPts, localToMeridional(-pairEdgeR, back.vertexZLocal + backEdgeSag))
      }

      const ct = Math.abs(back.vertexZLocal - front.vertexZLocal)
      const et = Math.abs((back.vertexZLocal + backEdgeSag) - (front.vertexZLocal + frontEdgeSag))
      const solidGap = solidsGapMap.get(`${inst.componentId}::${inst.memberId ?? ''}::${gIdx}`)
      const isFlatThinPlate =
        front.radiusMm === null &&
        back.radiusMm === null &&
        !front.aspheres.some(Boolean) &&
        !back.aspheres.some(Boolean) &&
        ct <= 4.0
      const isMoving = movingSet.has(inst.componentId)
      const { category, nd, vd } = classifyMaterial(
        med,
        matMap,
        isFlatThinPlate,
        front.reflective || back.reflective,
        isMoving,
      )

      const cementedWithPrev = gIdx > 0 && !isAirMedium(media[gIdx - 1])
      const cementedWithNext = gIdx + 1 < media.length && !isAirMedium(media[gIdx + 1])

      polygons.push({
        id: `${inst.componentId}/${inst.memberId ?? 'L'}/G${gIdx + 1}`,
        componentId: inst.componentId,
        memberId: inst.memberId,
        label: `${inst.shortLabel} (${med})`,
        materialId: med,
        category,
        points: polyPts,
        centerThicknessMm: typeof solidGap?.centre_thickness_mm === 'number' ? solidGap.centre_thickness_mm : Number(ct.toFixed(4)),
        edgeThicknessMm: typeof solidGap?.edge_thickness_mm === 'number' ? solidGap.edge_thickness_mm : Number(et.toFixed(4)),
        minThicknessMm: typeof solidGap?.min_thickness_mm === 'number' ? solidGap.min_thickness_mm : Number(Math.min(ct, et).toFixed(4)),
        refractiveIndexNd: nd,
        abbeVd: vd,
        steepSurface: front.steep || back.steep,
        aspheric: front.aspheres.some(Boolean) || back.aspheres.some(Boolean) || Math.abs(front.conic) > 0 || Math.abs(back.conic) > 0,
        cementedWithPrev,
        cementedWithNext,
        offAxis: isOffAxis,
      })

      for (const [pz, pt] of polyPts) {
        if (pt > maxTopT) maxTopT = pt
        anchorZSum += pz
        anchorCount++
      }
    }

    // Reflective single-surface mirror support
    if (evalSurfs.length === 1 && evalSurfs[0]!.reflective) {
      const s0 = evalSurfs[0]!
      const backThickness = Math.max(1.2, s0.edgeR * 0.16)
      const backPts = [...s0.clearPoints].reverse().map(([pz, pt]) => [pz + backThickness, pt] as [number, number])
      const polyPts: [number, number][] = [...s0.clearPoints, ...backPts]
      polygons.push({
        id: `${inst.componentId}/${inst.memberId ?? 'M'}/MIRROR`,
        componentId: inst.componentId,
        memberId: inst.memberId,
        label: inst.shortLabel,
        materialId: 'MIRROR',
        category: movingSet.has(inst.componentId) ? 'moving' : 'mirror',
        points: polyPts,
        centerThicknessMm: backThickness,
        edgeThicknessMm: backThickness,
        minThicknessMm: backThickness,
        refractiveIndexNd: null,
        abbeVd: null,
        steepSurface: s0.steep,
        aspheric: s0.aspheres.some(Boolean) || Math.abs(s0.conic) > 0,
        cementedWithPrev: false,
        cementedWithNext: false,
        offAxis: isOffAxis,
      })
      for (const [pz, pt] of polyPts) {
        if (pt > maxTopT) maxTopT = pt
        anchorZSum += pz
        anchorCount++
      }
    }

    if (anchorCount > 0) {
      callouts.push({
        id: `callout-${inst.componentId}-${inst.memberId ?? 'root'}`,
        componentId: inst.componentId,
        shortLabel: inst.shortLabel,
        fullLabel: inst.fullLabel,
        anchorZMm: anchorZSum / anchorCount,
        anchorTMm: maxTopT,
      })
    }
  }

  // Catalog components (when no declared SURFACE_SEQUENCE exists yet)
  for (const cat of catalogPlaceholders) {
    const tInLocal = rotateVec(conjugateQuat(cat.worldQuat), basis.tAxis)
    const perpLen = Math.hypot(tInLocal[0], tInLocal[1])
    const localTransverse: Vec3 = perpLen > 1e-6 ? [tInLocal[0] / perpLen, tInLocal[1] / perpLen, 0] : [1, 0, 0]
    const toMerid = (tau: number, zLocal: number): [number, number] => {
      const localPt: Vec3 = [localTransverse[0] * tau, localTransverse[1] * tau, zLocal]
      return projectWorld(addVec(cat.worldPos, rotateVec(cat.worldQuat, localPt)))
    }
    const p1 = toMerid(-cat.radiusMm, cat.zMinMm)
    const p2 = toMerid(cat.radiusMm, cat.zMinMm)
    const p3 = toMerid(cat.radiusMm, cat.zMaxMm)
    const p4 = toMerid(-cat.radiusMm, cat.zMaxMm)
    const pts: [number, number][] = [p1, p2, p3, p4]
    const thick = Math.abs(cat.zMaxMm - cat.zMinMm)
    polygons.push({
      id: `${cat.componentId}/CATALOG`,
      componentId: cat.componentId,
      memberId: null,
      label: cat.label,
      materialId: 'CATALOG',
      category: movingSet.has(cat.componentId) ? 'moving' : cat.reflective ? 'mirror' : 'crown',
      points: pts,
      centerThicknessMm: thick,
      edgeThicknessMm: thick,
      minThicknessMm: thick,
      refractiveIndexNd: null,
      abbeVd: null,
      steepSurface: false,
      aspheric: false,
      cementedWithPrev: false,
      cementedWithNext: false,
      offAxis: false,
    })
    firstVertexZ = firstVertexZ === null ? Math.min(p1[0], p3[0]) : Math.min(firstVertexZ, p1[0], p3[0])
    lastVertexZ = lastVertexZ === null ? Math.max(p1[0], p3[0]) : Math.max(lastVertexZ, p1[0], p3[0])
    callouts.push({
      id: `callout-${cat.componentId}`,
      componentId: cat.componentId,
      shortLabel: cat.componentId,
      fullLabel: cat.label,
      anchorZMm: (p1[0] + p2[0] + p3[0] + p4[0]) / 4,
      anchorTMm: Math.max(p1[1], p2[1], p3[1], p4[1]),
    })
  }

  // Project observations (sensors / image planes)
  let primarySensorPlane: { zMm: number; worldPos: Vec3; worldNormal: Vec3 } | null = null
  for (const obs of doc.observations ?? []) {
    if (!obs || typeof obs.observation_id !== 'string') continue
    const oPos = parseVec3(obs.pose?.position_mm ?? obs.nominal_pose?.position_mm)
    const oQuat = parseQuat(obs.pose?.quaternion_wxyz ?? obs.nominal_pose?.quaternion_wxyz) ?? [1, 0, 0, 0]
    if (!oPos) continue
    const ap = obs.aperture ?? {}
    const shape = String(ap.shape ?? 'rectangle').toLowerCase()
    let halfH = 6
    if (shape === 'circle') {
      halfH = parseNum(ap.radius_mm) ?? 6
    } else {
      const hw = parseNum(ap.half_width_mm) ?? 6
      const hh = parseNum(ap.half_height_mm) ?? 6
      // Align sensor extent with global basis.tAxis projected onto observation local XY
      const tLocal = rotateVec(conjugateQuat(oQuat), basis.tAxis)
      const ux = Math.abs(tLocal[0]), uy = Math.abs(tLocal[1])
      halfH = ux + uy > 1e-6 ? (hw * ux + hh * uy) / Math.hypot(ux, uy) : Math.max(hw, hh)
    }
    const [zMm, cT] = projectWorld(oPos)
    if (!primarySensorPlane) {
      primarySensorPlane = {
        zMm,
        worldPos: oPos,
        worldNormal: normVec(rotateVec(oQuat, [0, 0, 1])),
      }
    }
    observations.push({
      id: obs.observation_id,
      label: obs.observation_id,
      zMm,
      centerTMm: cT,
      tMinMm: cT - halfH,
      tMaxMm: cT + halfH,
      halfHeightMm: halfH,
    })
    callouts.push({
      id: `callout-obs-${obs.observation_id}`,
      componentId: obs.observation_id,
      shortLabel: obs.observation_id,
      fullLabel: `Observation · ${obs.observation_id} (±${halfH.toFixed(2)} mm)`,
      anchorZMm: zMm,
      anchorTMm: cT + halfH,
    })
  }

  const primaryObs = observations[0] ?? null
  const rawSensorZ = primaryObs ? primaryObs.zMm : null
  const zShift = options?.alignToSensor && rawSensorZ !== null ? -rawSensorZ : 0

  if (zShift !== 0) {
    for (const poly of polygons) poly.points = poly.points.map(([z, t]) => [z + zShift, t])
    for (const surf of surfaces) {
      surf.clearPoints = surf.clearPoints.map(([z, t]) => [z + zShift, t])
      if (surf.upperRim) surf.upperRim = [[surf.upperRim[0][0] + zShift, surf.upperRim[0][1]], [surf.upperRim[1][0] + zShift, surf.upperRim[1][1]]]
      if (surf.lowerRim) surf.lowerRim = [[surf.lowerRim[0][0] + zShift, surf.lowerRim[0][1]], [surf.lowerRim[1][0] + zShift, surf.lowerRim[1][1]]]
      surf.ticks = surf.ticks.map(([a, b]) => [[a[0] + zShift, a[1]], [b[0] + zShift, b[1]]])
    }
    for (const st of stops) {
      st.zMm += zShift
      st.upperInner = [st.upperInner[0] + zShift, st.upperInner[1]]
      st.upperOuter = [st.upperOuter[0] + zShift, st.upperOuter[1]]
      st.lowerInner = [st.lowerInner[0] + zShift, st.lowerInner[1]]
      st.lowerOuter = [st.lowerOuter[0] + zShift, st.lowerOuter[1]]
    }
    for (const ob of observations) ob.zMm += zShift
    for (const ca of callouts) ca.anchorZMm += zShift
    if (firstVertexZ !== null) firstVertexZ += zShift
    if (lastVertexZ !== null) lastVertexZ += zShift
  }

  const sensorZMm = rawSensorZ !== null ? rawSensorZ + zShift : null
  const ttlMm = firstVertexZ !== null && sensorZMm !== null && sensorZMm > firstVertexZ + 0.05
    ? Number((sensorZMm - firstVertexZ).toFixed(4))
    : null
  const bflMm = lastVertexZ !== null && sensorZMm !== null && sensorZMm > lastVertexZ + 0.02
    ? Number((sensorZMm - lastVertexZ).toFixed(4))
    : null

  // Collect rays: 1) Engine multi-field rays, 2) Engine optical_section / scene beam_paths, 3) Exact Snell preview rays
  const rays: PrototypeRayPolyline[] = []
  let fieldLegend: { fieldIndex: number; label: string; angleDeg: number }[] = []
  let rayBasis: PrototypeLayoutModel['rayBasis'] = 'none'

  if (Array.isArray(options?.engineSection?.fieldRays) && options.engineSection.fieldRays.length > 0) {
    rayBasis = 'engine'
    const seenFields = new Map<number, { label: string; angleDeg: number }>()
    for (const fr of options.engineSection.fieldRays) {
      if (!Array.isArray(fr?.points) || fr.points.length < 2) continue
      const fIdx = typeof fr.fieldIndex === 'number' ? fr.fieldIndex : 0
      const angleDeg = typeof fr.angleDeg === 'number' ? fr.angleDeg : 0
      const label = typeof fr.fieldLabel === 'string' ? fr.fieldLabel : `${angleDeg.toFixed(1)}°`
      const pts: [number, number][] = []
      for (const p of fr.points) {
        if (Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) {
          const [pz, pt] = projectWorld(p as Vec3)
          pts.push([pz + zShift, pt])
        } else if (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) {
          pts.push([Number(p[0]) + zShift, Number(p[1])])
        }
      }
      if (pts.length >= 2) {
        rays.push({
          id: String(fr.id ?? `engine-ray-${rays.length}`),
          fieldIndex: fIdx,
          fieldLabel: label,
          angleDeg,
          role: fr.role === 'chief' ? 'chief' : 'pupil',
          wavelengthNm: typeof fr.wavelengthNm === 'number' ? fr.wavelengthNm : primaryWavelengthNm,
          points: pts,
        })
        if (!seenFields.has(fIdx)) seenFields.set(fIdx, { label, angleDeg })
      }
    }
    fieldLegend = [...seenFields.entries()].sort((a, b) => a[0] - b[0]).map(([fieldIndex, v]) => ({ fieldIndex, ...v }))
  } else if (Array.isArray(options?.scene?.beam_paths) && options.scene.beam_paths.length > 0) {
    rayBasis = 'engine'
    const paths = options.scene.beam_paths.slice(0, 16)
    for (let pIdx = 0; pIdx < paths.length; pIdx++) {
      const bp = paths[pIdx]
      const allRays = [
        ...(bp?.chief_ray?.points_mm ? [{ pts3: bp.chief_ray.points_mm, role: 'chief' as const }] : []),
        ...((bp?.pupil_rays ?? []).slice(0, 16).map((pr: any) => ({ pts3: pr?.points_mm, role: 'pupil' as const }))),
      ]
      let added = false
      for (const [rIdx, item] of allRays.entries()) {
        if (!Array.isArray(item.pts3) || item.pts3.length < 2) continue
        if (!item.pts3.every((pt: any) => Array.isArray(pt) && pt.length === 3 && pt.every(Number.isFinite))) continue
        const pts: [number, number][] = item.pts3.map((pt: Vec3) => {
          const [pz, pt2] = projectWorld(pt)
          return [pz + zShift, pt2]
        })
        rays.push({
          id: `${bp.path_id ?? pIdx}/${rIdx}`,
          fieldIndex: pIdx % 4,
          fieldLabel: String(bp.path_id ?? `Path ${pIdx + 1}`),
          angleDeg: 0,
          role: item.role,
          wavelengthNm: typeof bp.wavelength_nm === 'number' ? bp.wavelength_nm : primaryWavelengthNm,
          points: pts,
        })
        added = true
      }
      if (added) {
        fieldLegend.push({
          fieldIndex: pIdx % 4,
          label: String(bp.path_id ?? `Path ${pIdx + 1}`),
          angleDeg: 0,
        })
      }
    }
  } else if (Array.isArray(options?.engineSection?.section?.rays) && options.engineSection.section.rays.length > 0) {
    rayBasis = 'engine'
    for (const [rIdx, r] of options.engineSection.section.rays.entries()) {
      if (!Array.isArray(r?.points) || r.points.length < 2) continue
      // Note: Engine optical_section points are [t_mm, z_mm]!
      const pts: [number, number][] = r.points
        .filter((pt: any) => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite))
        .map((pt: [number, number]) => [pt[1] + zShift, pt[0]] as [number, number])
      if (pts.length >= 2) {
        rays.push({
          id: String(r.path_id ?? `sec-ray-${rIdx}`),
          fieldIndex: 0,
          fieldLabel: String(r.source_element_id ?? '0.0°'),
          angleDeg: 0,
          role: r.role === 'CHIEF' ? 'chief' : 'pupil',
          wavelengthNm: typeof r.wavelength_nm === 'number' ? r.wavelength_nm : primaryWavelengthNm,
          points: pts,
        })
      }
    }
    if (rays.length > 0) fieldLegend = [{ fieldIndex: 0, label: '0.0° (Engine)', angleDeg: 0 }]
  }

  // When no Engine rays exist yet (or only 1 axial laser source on a multi-field imaging lens), trace exact 3D local-frame Snell preview fans if requested
  if (rays.length === 0 && options?.tracePreviewRays !== false && canTracePreview && coaxialTraceItems.some(i => i.kind === 'surface')) {
    const preview = traceSnellPreviewRays(
      coaxialTraceItems,
      basis,
      primarySensorPlane,
      primaryObs?.halfHeightMm ?? 6,
      primaryWavelengthNm,
      zShift,
    )
    if (preview.rays.length > 0) {
      rayBasis = 'snell-preview'
      rays.push(...preview.rays)
      fieldLegend = preview.legend
    }
  }

  // Frame primarily around physical optical elements (lenses, stops, and in-range observations)
  // so distant infinite-object ray endpoints (e.g. z = ±1e9 mm) or grazing escaped rays never
  // explode the viewport bounds and scale bar to 100,000,000 mm.
  const lensStopPts: [number, number][] = [
    ...polygons.flatMap(p => p.points),
    ...stops.flatMap(s => [s.upperOuter, s.upperInner, s.lowerInner, s.lowerOuter]),
  ]
  let obsPtsForBounds: [number, number][] = observations.flatMap(
    o => [[o.zMm, o.tMinMm], [o.zMm, o.tMaxMm]] as [number, number][],
  )
  if (lensStopPts.length > 0 && observations.length > 0) {
    let lzMin = Infinity, lzMax = -Infinity, ltAbs = 1
    for (const [z, t] of lensStopPts) {
      if (z < lzMin) lzMin = z
      if (z > lzMax) lzMax = z
      if (Math.abs(t) > ltAbs) ltAbs = Math.abs(t)
    }
    const lensSpan = Math.max(10, lzMax - lzMin, ltAbs * 2)
    const lensMidZ = 0.5 * (lzMin + lzMax)
    const maxObsDistZ = Math.max(1000, lensSpan * 50)
    const maxObsHalfH = Math.max(500, lensSpan * 20)
    obsPtsForBounds = observations
      .filter(o => Math.abs(o.zMm - lensMidZ) <= maxObsDistZ && o.halfHeightMm <= maxObsHalfH)
      .flatMap(o => [[o.zMm, o.tMinMm], [o.zMm, o.tMaxMm]] as [number, number][])
  }

  const corePts: [number, number][] = [...lensStopPts, ...obsPtsForBounds]
  const allRayPts: [number, number][] = rays.flatMap(r => r.points)
  let framingPts: [number, number][] = corePts

  if (corePts.length > 0 && allRayPts.length > 0) {
    let czMin = Infinity, czMax = -Infinity, ctAbs = 1
    for (const [z, t] of corePts) {
      if (z < czMin) czMin = z
      if (z > czMax) czMax = z
      if (Math.abs(t) > ctAbs) ctAbs = Math.abs(t)
    }
    const coreExtent = Math.max(10, czMax - czMin, ctAbs * 2)
    const marginZ = coreExtent * 1.25
    const maxRayT = Math.max(ctAbs * 2.5, coreExtent * 1.5)
    const inRangeRayPts = allRayPts.filter(
      ([z, t]) => z >= czMin - marginZ && z <= czMax + marginZ && Math.abs(t) <= maxRayT,
    )
    framingPts = [...corePts, ...inRangeRayPts]
  } else if (corePts.length === 0) {
    framingPts = allRayPts
  }

  const available = polygons.length > 0 || stops.length > 0
  let zMin = 0, zMax = 10, tMin = -5, tMax = 5
  if (framingPts.length > 0) {
    zMin = Infinity
    zMax = -Infinity
    tMin = Infinity
    tMax = -Infinity
    for (const [z, t] of framingPts) {
      if (z < zMin) zMin = z
      if (z > zMax) zMax = z
      if (t < tMin) tMin = t
      if (t > tMax) tMax = t
    }
    const tAbs = Math.max(Math.abs(tMin), Math.abs(tMax), 1)
    tMin = Math.min(tMin, -tAbs)
    tMax = Math.max(tMax, tAbs)
  }

  // Clip extreme outlier ray segments cleanly to a generous box around the optical bounds
  // so distant infinite-object/escaped rays keep exact physical entry/exit slopes without SVG overflow.
  if (rays.length > 0 && corePts.length > 0) {
    const viewSpan = Math.max(10, zMax - zMin, tMax - tMin)
    const clipZMin = zMin - viewSpan * 1.5
    const clipZMax = zMax + viewSpan * 1.5
    const clipTMin = tMin - viewSpan * 1.5
    const clipTMax = tMax + viewSpan * 1.5
    for (let i = rays.length - 1; i >= 0; i--) {
      const r = rays[i]!
      const hasOutlier = r.points.some(
        ([z, t]) => z < clipZMin || z > clipZMax || t < clipTMin || t > clipTMax,
      )
      if (!hasOutlier) continue
      const clippedSegments = clipPolylineToBox2D(r.points, clipZMin, clipZMax, clipTMin, clipTMax)
      if (clippedSegments.length === 0) {
        rays.splice(i, 1)
      } else if (clippedSegments.length === 1) {
        r.points = clippedSegments[0]!
      } else {
        const replacement: PrototypeRayPolyline[] = clippedSegments.map((segPts, segIdx) => ({
          ...r,
          id: `${r.id}#seg${segIdx}`,
          points: segPts,
        }))
        rays.splice(i, 1, ...replacement)
      }
    }
  }

  callouts.sort((a, b) => a.anchorZMm - b.anchorZMm)

  return {
    available,
    configurationId: resolvedConfigId,
    basis,
    polygons,
    surfaces,
    stops,
    observations,
    rays,
    fieldLegend,
    rayBasis,
    primaryWavelengthNm,
    callouts,
    firstVertexZMm: firstVertexZ,
    lastVertexZMm: lastVertexZ,
    sensorZMm,
    ttlMm,
    bflMm,
    bounds: { zMin, zMax, tMin, tMax },
    scaleBarMm: pickNiceScaleBarMm(Math.max(1, zMax - zMin)),
    offAxisElements,
    solidsSummary,
  }
}

export function buildMultiConfigStack(
  docOrText: unknown,
  options?: { configurationScience?: Record<string, Record<string, unknown>> },
): MultiConfigLayoutStack {
  const doc = parseDoc(docOrText)
  const rawConfigs = Array.isArray(doc?.configurations)
    ? doc.configurations.filter((c: any) => typeof c?.configuration_id === 'string' && c.configuration_id.length > 0)
    : []
  if (!doc || rawConfigs.length === 0) {
    return {
      available: false,
      configurations: [],
      movingComponentIds: [],
      sharedBounds: { zMin: -50, zMax: 2, tMin: -10, tMax: 10 },
      alignedToSensor: false,
      scaleBarMm: 10,
    }
  }

  // Detect moving components across configurations (positions differ by > 0.01 mm relative to observation or base)
  const movingSet = new Set<string>()
  const poseSignatures = new Map<string, string>()
  for (const cfg of rawConfigs) {
    const resolved = resolveConfigurationDoc(doc, cfg.configuration_id)
    const obsPos = parseVec3(resolved.observations?.[0]?.pose?.position_mm) ?? [0, 0, 0]
    for (const comp of resolved.components ?? []) {
      if (!comp || typeof comp.instance_id !== 'string' || comp.optical_role === 'source') continue
      const pos = parseVec3(comp.nominal_pose?.position_mm)
      if (!pos) continue
      const rel = subVec(pos, obsPos).map(v => v.toFixed(2)).join(',')
      const prev = poseSignatures.get(comp.instance_id)
      if (prev !== undefined && prev !== rel) movingSet.add(comp.instance_id)
      else if (prev === undefined) poseSignatures.set(comp.instance_id, rel)
    }
  }

  const alignToSensor = Array.isArray(doc.observations) && doc.observations.length > 0
  const configurations: { configurationId: string; layout: PrototypeLayoutModel }[] = []
  for (const cfg of rawConfigs.slice(0, 12)) {
    const cfgId = String(cfg.configuration_id)
    const cfgSci = options?.configurationScience?.[cfgId]
    const layout = buildPrototypeLayout(doc, {
      configurationId: cfgId,
      engineSection: cfgSci?.['prototype_section.json'],
      scene: cfgSci?.['optical_scene.json'],
      movingComponentIds: movingSet,
      alignToSensor,
    })
    if (layout.available) {
      configurations.push({ configurationId: cfgId, layout })
    }
  }

  if (configurations.length === 0) {
    return {
      available: false,
      configurations: [],
      movingComponentIds: [],
      sharedBounds: { zMin: -50, zMax: 2, tMin: -10, tMax: 10 },
      alignedToSensor: alignToSensor,
      scaleBarMm: 10,
    }
  }

  const zMin = Math.min(...configurations.map(c => c.layout.bounds.zMin))
  const zMax = Math.max(...configurations.map(c => c.layout.bounds.zMax))
  const tMin = Math.min(...configurations.map(c => c.layout.bounds.tMin))
  const tMax = Math.max(...configurations.map(c => c.layout.bounds.tMax))

  return {
    available: true,
    configurations,
    movingComponentIds: [...movingSet],
    sharedBounds: { zMin, zMax, tMin, tMax },
    alignedToSensor: alignToSensor,
    scaleBarMm: pickNiceScaleBarMm(Math.max(1, zMax - zMin)),
  }
}

export function layoutCalloutPositions(
  callouts: readonly PrototypeCallout[],
  zToScreenX: (z: number) => number,
  minX: number,
  maxX: number,
): { callout: PrototypeCallout; anchorX: number; labelX: number; row: number }[] {
  if (callouts.length === 0) return []
  const items = callouts.map(c => ({
    callout: c,
    anchorX: zToScreenX(c.anchorZMm),
    labelX: zToScreenX(c.anchorZMm),
    halfWidth: Math.max(16, c.shortLabel.length * 3.4 + 6),
    row: 0,
  }))
  const useTwoRows = items.length > 7
  if (useTwoRows) {
    items.forEach((it, idx) => { it.row = idx % 2 })
  }
  for (const row of useTwoRows ? [0, 1] : [0]) {
    const rowItems = items.filter(it => it.row === row)
    for (let i = 0; i < rowItems.length; i++) {
      const it = rowItems[i]!
      it.labelX = Math.max(minX + it.halfWidth, Math.min(maxX - it.halfWidth, it.anchorX))
      if (i > 0) {
        const prev = rowItems[i - 1]!
        const minAllowed = prev.labelX + prev.halfWidth + it.halfWidth + 6
        if (it.labelX < minAllowed) it.labelX = minAllowed
      }
    }
    const last = rowItems.at(-1)
    if (last && last.labelX > maxX - last.halfWidth) {
      last.labelX = maxX - last.halfWidth
      for (let i = rowItems.length - 2; i >= 0; i--) {
        const cur = rowItems[i]!
        const next = rowItems[i + 1]!
        const maxAllowed = next.labelX - next.halfWidth - cur.halfWidth - 6
        if (cur.labelX > maxAllowed) cur.labelX = Math.max(minX + cur.halfWidth, maxAllowed)
      }
    }
  }
  return items.map(({ callout, anchorX, labelX, row }) => ({ callout, anchorX, labelX, row }))
}

export interface PrototypeThemePalette {
  bg: string
  grid: string
  axis: string
  text: string
  muted: string
  calloutLine: string
  stopStroke: string
  sensorStroke: string
  dimStroke: string
  fills: Record<PrototypeMaterialCategory, { fill: string; stroke: string }>
  fieldColors: readonly string[]
}

export function getPrototypePalette(theme: 'light' | 'dark'): PrototypeThemePalette {
  if (theme === 'dark') {
    return {
      bg: '#101826',
      grid: '#1e2c42',
      axis: '#64748b',
      text: '#e2e8f0',
      muted: '#94a3b8',
      calloutLine: '#64748b',
      stopStroke: '#f8fafc',
      sensorStroke: '#f59e0b',
      dimStroke: '#94a3b8',
      fills: {
        crown: { fill: 'rgba(56, 189, 248, 0.24)', stroke: '#7dd3fc' },
        flint: { fill: 'rgba(129, 140, 248, 0.26)', stroke: '#a5b4fc' },
        polymer: { fill: 'rgba(45, 212, 191, 0.24)', stroke: '#5eead4' },
        cover: { fill: 'rgba(148, 163, 184, 0.22)', stroke: '#cbd5e1' },
        mirror: { fill: 'rgba(251, 191, 36, 0.25)', stroke: '#fcd34d' },
        moving: { fill: 'rgba(249, 115, 22, 0.34)', stroke: '#fb923c' },
      },
      fieldColors: ['#7dd3fc', '#34d399', '#fbbf24', '#fb7185'],
    }
  }
  return {
    bg: '#ffffff',
    grid: '#eef2f7',
    axis: '#64748b',
    text: '#1e293b',
    muted: '#64748b',
    calloutLine: '#94a3b8',
    stopStroke: '#0f172a',
    sensorStroke: '#b45309',
    dimStroke: '#475569',
    fills: {
      crown: { fill: 'rgba(125, 180, 232, 0.34)', stroke: '#2c5282' },
      flint: { fill: 'rgba(139, 152, 216, 0.36)', stroke: '#3c366b' },
      polymer: { fill: 'rgba(94, 202, 188, 0.32)', stroke: '#1d6f67' },
      cover: { fill: 'rgba(163, 184, 174, 0.32)', stroke: '#475569' },
      mirror: { fill: 'rgba(217, 175, 112, 0.35)', stroke: '#78350f' },
      moving: { fill: 'rgba(249, 115, 22, 0.32)', stroke: '#c2410c' },
    },
    fieldColors: ['#234e70', '#1f8a5b', '#2563eb', '#b91c1c'],
  }
}

const escapeXml = (v: unknown) =>
  String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!))

export function renderPrototypeLayoutSvg(
  model: PrototypeLayoutModel,
  options?: {
    theme?: 'light' | 'dark'
    title?: string
    inputSha256?: string
    showDimensions?: boolean
    showCallouts?: boolean
    showRays?: boolean
  },
): string {
  if (!model.available) {
    throw new Error('No supported optical section geometry for Prototype Layout SVG export.')
  }
  const theme = options?.theme ?? 'light'
  const pal = getPrototypePalette(theme)
  const showDimensions = options?.showDimensions !== false
  const showCallouts = options?.showCallouts !== false
  const showRays = options?.showRays !== false

  const W = 900
  const H = 400
  const padLeft = 56
  const padRight = 56
  const padTop = showCallouts ? 72 : 36
  const padBot = showDimensions ? 84 : 52

  const zSpan = Math.max(1e-3, model.bounds.zMax - model.bounds.zMin)
  const tSpan = Math.max(1e-3, model.bounds.tMax - model.bounds.tMin)
  const scale = Math.min((W - padLeft - padRight) / zSpan, (H - padTop - padBot) / tSpan)
  const zMid = (model.bounds.zMin + model.bounds.zMax) / 2
  const tMid = (model.bounds.tMin + model.bounds.tMax) / 2
  const cx = padLeft + (W - padLeft - padRight) / 2
  const cy = padTop + (H - padTop - padBot) / 2

  const sx = (z: number) => cx + (z - zMid) * scale
  const sy = (t: number) => cy - (t - tMid) * scale

  const axisY = sy(0)
  const axisX0 = Math.max(24, sx(model.bounds.zMin) - 18)
  const axisX1 = Math.min(W - 24, sx(model.bounds.zMax) + 18)

  const raysXml = showRays
    ? model.rays.map(r => {
        const col = pal.fieldColors[r.fieldIndex % pal.fieldColors.length]!
        const pts = r.points.map(([z, t]) => `${sx(z).toFixed(2)},${sy(t).toFixed(2)}`).join(' ')
        const sw = r.role === 'chief' ? '1.35' : '0.85'
        const op = r.role === 'chief' ? '0.92' : '0.62'
        return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-opacity="${op}" stroke-linejoin="round"/>`
      }).join('')
    : ''

  const polysXml = model.polygons.map(p => {
    const st = pal.fills[p.category]
    const d = p.points.map(([z, t], idx) => `${idx === 0 ? 'M' : 'L'}${sx(z).toFixed(2)},${sy(t).toFixed(2)}`).join(' ') + ' Z'
    return `<path d="${d}" fill="${st.fill}" stroke="${st.stroke}" stroke-width="1.35" stroke-linejoin="round"><title>${escapeXml(p.label)} · CT ${p.centerThicknessMm.toFixed(2)} mm · ET ${p.edgeThicknessMm.toFixed(2)} mm</title></path>`
  }).join('')

  const stopsXml = model.stops.map(s => {
    const uIn: [number, number] = [sx(s.upperInner[0]), sy(s.upperInner[1])]
    const uOutBase: [number, number] = [sx(s.upperOuter[0]), sy(s.upperOuter[1])]
    const lIn: [number, number] = [sx(s.lowerInner[0]), sy(s.lowerInner[1])]
    const lOutBase: [number, number] = [sx(s.lowerOuter[0]), sy(s.lowerOuter[1])]
    const uVec = [uOutBase[0] - uIn[0], uOutBase[1] - uIn[1]]
    const uLen = Math.hypot(uVec[0], uVec[1]) || 1
    const ux = uVec[0] / uLen, uy = uVec[1] / uLen
    const uOut: [number, number] = [uOutBase[0] + ux * 4, uOutBase[1] + uy * 4]
    const lVec = [lOutBase[0] - lIn[0], lOutBase[1] - lIn[1]]
    const lLen = Math.hypot(lVec[0], lVec[1]) || 1
    const lx = lVec[0] / lLen, ly = lVec[1] / lLen
    const lOut: [number, number] = [lOutBase[0] + lx * 4, lOutBase[1] + ly * 4]
    // T-jaw inner end-cap perpendicular to the stop plane in screen coordinates
    const cap = 4.5
    const nx = -uy * cap, ny = ux * cap
    return `<g stroke="${pal.stopStroke}" stroke-width="2" stroke-linecap="round"><line x1="${uOut[0].toFixed(2)}" y1="${uOut[1].toFixed(2)}" x2="${uIn[0].toFixed(2)}" y2="${uIn[1].toFixed(2)}"/><line x1="${(uIn[0] - nx).toFixed(2)}" y1="${(uIn[1] - ny).toFixed(2)}" x2="${(uIn[0] + nx).toFixed(2)}" y2="${(uIn[1] + ny).toFixed(2)}"/><line x1="${lIn[0].toFixed(2)}" y1="${lIn[1].toFixed(2)}" x2="${lOut[0].toFixed(2)}" y2="${lOut[1].toFixed(2)}"/><line x1="${(lIn[0] - nx).toFixed(2)}" y1="${(lIn[1] - ny).toFixed(2)}" x2="${(lIn[0] + nx).toFixed(2)}" y2="${(lIn[1] + ny).toFixed(2)}"/></g>`
  }).join('')

  const obsXml = model.observations.map(o => {
    const x = sx(o.zMm)
    const y0 = sy(o.tMaxMm)
    const y1 = sy(o.tMinMm)
    return `<g stroke="${pal.sensorStroke}" stroke-width="2.4" stroke-linecap="round"><line x1="${x.toFixed(2)}" y1="${y0.toFixed(2)}" x2="${x.toFixed(2)}" y2="${y1.toFixed(2)}"/><line x1="${(x - 3.5).toFixed(2)}" y1="${y0.toFixed(2)}" x2="${(x + 3.5).toFixed(2)}" y2="${y0.toFixed(2)}"/><line x1="${(x - 3.5).toFixed(2)}" y1="${y1.toFixed(2)}" x2="${(x + 3.5).toFixed(2)}" y2="${y1.toFixed(2)}"/></g>`
  }).join('')

  let calloutsXml = ''
  if (showCallouts && model.callouts.length > 0) {
    const positioned = layoutCalloutPositions(model.callouts, sx, 30, W - 30)
    calloutsXml = positioned.map(({ callout, anchorX, labelX, row }) => {
      const anchorY = Math.max(padTop - 6, sy(callout.anchorTMm) - 3)
      const labelY = row === 0 ? 32 : 48
      const elbowY = labelY + 7
      return `<g><polyline points="${anchorX.toFixed(2)},${anchorY.toFixed(2)} ${anchorX.toFixed(2)},${elbowY.toFixed(2)} ${labelX.toFixed(2)},${(labelY + 3).toFixed(2)}" fill="none" stroke="${pal.calloutLine}" stroke-width="0.9"/><text x="${labelX.toFixed(2)}" y="${labelY}" text-anchor="middle" fill="${pal.text}" font-size="10.5" font-weight="600">${escapeXml(callout.shortLabel)}</text></g>`
    }).join('')
  }

  let dimsXml = ''
  if (showDimensions) {
    const yDimBase = H - 44
    if (model.ttlMm !== null && model.firstVertexZMm !== null && model.sensorZMm !== null) {
      const x0 = sx(model.firstVertexZMm)
      const x1 = sx(model.sensorZMm)
      const xm = (x0 + x1) / 2
      dimsXml += `<g stroke="${pal.dimStroke}" stroke-width="1"><line x1="${x0.toFixed(2)}" y1="${(yDimBase - 12).toFixed(2)}" x2="${x0.toFixed(2)}" y2="${(yDimBase + 4).toFixed(2)}" stroke-dasharray="2 2"/><line x1="${x1.toFixed(2)}" y1="${(yDimBase - 12).toFixed(2)}" x2="${x1.toFixed(2)}" y2="${(yDimBase + 4).toFixed(2)}" stroke-dasharray="2 2"/><line x1="${x0.toFixed(2)}" y1="${yDimBase}" x2="${x1.toFixed(2)}" y2="${yDimBase}"/><text x="${xm.toFixed(2)}" y="${yDimBase - 4}" text-anchor="middle" fill="${pal.text}" stroke="none" font-size="10.5" font-weight="600">TTL ${model.ttlMm.toFixed(2)} mm</text></g>`
    }
    if (model.bflMm !== null && model.lastVertexZMm !== null && model.sensorZMm !== null && sx(model.sensorZMm) - sx(model.lastVertexZMm) > 34) {
      const x0 = sx(model.lastVertexZMm)
      const x1 = sx(model.sensorZMm)
      const xm = (x0 + x1) / 2
      const yBfl = yDimBase - 17
      dimsXml += `<g stroke="${pal.dimStroke}" stroke-width="0.95"><line x1="${x0.toFixed(2)}" y1="${yBfl}" x2="${x1.toFixed(2)}" y2="${yBfl}"/><text x="${xm.toFixed(2)}" y="${yBfl - 3}" text-anchor="middle" fill="${pal.muted}" stroke="none" font-size="9.5">BFL ${model.bflMm.toFixed(2)} mm</text></g>`
    }
  }

  // Scale bar & footer metadata (strictly derived from actual px/mm without independent pixel clamping)
  const { scaleMm: exportScaleMm, barPx } = pickScaleBarForPixelsPerMm(scale)
  const barX0 = W - padRight - barPx
  const barX1 = W - padRight
  const barY = H - 18
  const scaleBarXml = `<g stroke="${pal.text}" stroke-width="1.5"><line x1="${barX0.toFixed(2)}" y1="${barY}" x2="${barX1.toFixed(2)}" y2="${barY}"/><line x1="${barX0.toFixed(2)}" y1="${barY - 4}" x2="${barX0.toFixed(2)}" y2="${barY + 4}"/><line x1="${barX1.toFixed(2)}" y1="${barY - 4}" x2="${barX1.toFixed(2)}" y2="${barY + 4}"/><text x="${((barX0 + barX1) / 2).toFixed(2)}" y="${barY - 6}" text-anchor="middle" fill="${pal.text}" stroke="none" font-size="10" font-weight="600">${exportScaleMm} mm</text></g>`

  const legendXml = showRays && model.fieldLegend.length > 0
    ? model.fieldLegend.map((f, i) => {
        const col = pal.fieldColors[f.fieldIndex % pal.fieldColors.length]!
        const lx = 24 + i * 116
        return `<line x1="${lx}" y1="${H - 21}" x2="${lx + 16}" y2="${H - 21}" stroke="${col}" stroke-width="1.8"/><text x="${lx + 21}" y="${H - 17}" fill="${pal.muted}" font-size="10">${escapeXml(f.label)}</text>`
      }).join('')
    : ''

  const rayNote = model.rayBasis === 'engine'
    ? 'Engine ray trace'
    : model.rayBasis === 'snell-preview'
      ? 'Meridional Snell preview'
      : 'Declared section geometry'
  const hashSuffix = options?.inputSha256 ? ` · SHA-256 ${options.inputSha256.slice(0, 12)}` : ''
  const titleText = options?.title ? `${options.title} · ` : ''
  const footerText = `${titleText}${model.primaryWavelengthNm} nm · ${rayNote} · Equal scale on both axes${hashSuffix}`

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="${pal.bg}"/><g font-family="Inter,'Segoe UI',system-ui,sans-serif"><line x1="${axisX0.toFixed(2)}" y1="${axisY.toFixed(2)}" x2="${axisX1.toFixed(2)}" y2="${axisY.toFixed(2)}" stroke="${pal.axis}" stroke-width="0.9" stroke-dasharray="6 4" stroke-opacity="0.7"/>${raysXml}${polysXml}${stopsXml}${obsXml}${calloutsXml}${dimsXml}${legendXml}${scaleBarXml}<text x="24" y="${H - 4}" fill="${pal.muted}" font-size="9.5">${escapeXml(footerText)}</text></g></svg>`
}

export function renderMultiConfigStackSvg(
  stack: MultiConfigLayoutStack,
  options?: { theme?: 'light' | 'dark'; title?: string; inputSha256?: string },
): string {
  if (!stack.available || stack.configurations.length === 0) {
    throw new Error('No multi-configuration optical sections available for SVG export.')
  }
  const theme = options?.theme ?? 'light'
  const pal = getPrototypePalette(theme)
  const W = 900
  const rowH = 155
  const headerH = 38
  const footerH = 44
  const H = headerH + stack.configurations.length * rowH + footerH
  const padLeft = 96
  const padRight = 54

  const zSpan = Math.max(1e-3, stack.sharedBounds.zMax - stack.sharedBounds.zMin)
  const tSpan = Math.max(1e-3, stack.sharedBounds.tMax - stack.sharedBounds.tMin)
  const scale = Math.min((W - padLeft - padRight) / zSpan, (rowH - 36) / tSpan)
  const zMid = (stack.sharedBounds.zMin + stack.sharedBounds.zMax) / 2
  const cx = padLeft + (W - padLeft - padRight) / 2
  const sx = (z: number) => cx + (z - zMid) * scale

  const rowsXml = stack.configurations.map((entry, idx) => {
    const cy = headerH + idx * rowH + rowH / 2
    const sy = (t: number) => cy - t * scale
    const m = entry.layout
    const polys = m.polygons.map(p => {
      const st = pal.fills[p.category]
      const d = p.points.map(([z, t], k) => `${k === 0 ? 'M' : 'L'}${sx(z).toFixed(2)},${sy(t).toFixed(2)}`).join(' ') + ' Z'
      return `<path d="${d}" fill="${st.fill}" stroke="${st.stroke}" stroke-width="1.25" stroke-linejoin="round"/>`
    }).join('')
    const rays = m.rays.map(r => {
      const col = pal.fieldColors[r.fieldIndex % pal.fieldColors.length]!
      const pts = r.points.map(([z, t]) => `${sx(z).toFixed(2)},${sy(t).toFixed(2)}`).join(' ')
      return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="${r.role === 'chief' ? '1.2' : '0.75'}" stroke-opacity="0.72"/>`
    }).join('')
    const stops = m.stops.map(s => {
      const x = sx(s.zMm)
      return `<line x1="${x.toFixed(2)}" y1="${sy(s.centerTMm + s.outerRadiusMm).toFixed(2)}" x2="${x.toFixed(2)}" y2="${sy(s.centerTMm + s.openingRadiusMm).toFixed(2)}" stroke="${pal.stopStroke}" stroke-width="1.8"/><line x1="${x.toFixed(2)}" y1="${sy(s.centerTMm - s.openingRadiusMm).toFixed(2)}" x2="${x.toFixed(2)}" y2="${sy(s.centerTMm - s.outerRadiusMm).toFixed(2)}" stroke="${pal.stopStroke}" stroke-width="1.8"/>`
    }).join('')
    const obs = m.observations.map(o => {
      const x = sx(o.zMm)
      return `<line x1="${x.toFixed(2)}" y1="${sy(o.tMaxMm).toFixed(2)}" x2="${x.toFixed(2)}" y2="${sy(o.tMinMm).toFixed(2)}" stroke="${pal.sensorStroke}" stroke-width="2.2"/>`
    }).join('')
    const ttlLabel = m.ttlMm !== null ? `TTL ${m.ttlMm.toFixed(1)} mm` : ''
    return `<g><line x1="${padLeft - 10}" y1="${cy.toFixed(2)}" x2="${W - padRight + 10}" y2="${cy.toFixed(2)}" stroke="${pal.axis}" stroke-width="0.8" stroke-dasharray="5 4" stroke-opacity="0.55"/><text x="18" y="${(cy - 4).toFixed(2)}" fill="${pal.text}" font-size="11" font-weight="650">${escapeXml(entry.configurationId)}</text><text x="18" y="${(cy + 12).toFixed(2)}" fill="${pal.muted}" font-size="9.5">${escapeXml(ttlLabel)}</text>${rays}${polys}${stops}${obs}</g>`
  }).join('')

  const { scaleMm: stackScaleMm, barPx } = pickScaleBarForPixelsPerMm(scale)
  const barX0 = W - padRight - barPx
  const barX1 = W - padRight
  const barY = H - 18
  const movingText = stack.movingComponentIds.length > 0 ? ` · Moving groups highlighted: ${stack.movingComponentIds.join(', ')}` : ''
  const axisCaption = stack.alignedToSensor ? 'Aligned on shared sensor Z = 0 datum (mm)' : 'Aligned in shared design meridional frame (mm)'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="${pal.bg}"/><g font-family="Inter,'Segoe UI',system-ui,sans-serif"><text x="18" y="24" fill="${pal.text}" font-size="12.5" font-weight="650">${escapeXml(options?.title ?? 'Multi-Configuration Prototype Layout Stack')} · ${escapeXml(axisCaption)}${escapeXml(movingText)}</text>${rowsXml}<g stroke="${pal.text}" stroke-width="1.5"><line x1="${barX0.toFixed(2)}" y1="${barY}" x2="${barX1.toFixed(2)}" y2="${barY}"/><line x1="${barX0.toFixed(2)}" y1="${barY - 4}" x2="${barX0.toFixed(2)}" y2="${barY + 4}"/><line x1="${barX1.toFixed(2)}" y1="${barY - 4}" x2="${barX1.toFixed(2)}" y2="${barY + 4}"/><text x="${((barX0 + barX1) / 2).toFixed(2)}" y="${barY - 6}" text-anchor="middle" fill="${pal.text}" stroke="none" font-size="10" font-weight="600">${stackScaleMm} mm</text></g></g></svg>`
}
