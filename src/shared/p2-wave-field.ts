// Validators, parsers, and publication SVG exporters for Phase P2/P3 analyses:
// Field Curvature & Distortion (os-optics-kit field), Through-Focus Diffraction Imaging,
// High-NA Vector Focal Field, 2D PSF Image Convolution Simulation, External Beam Handoff, and 3D GLB Scene Envelope.

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const esc = (v: unknown) =>
  String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!))

export interface ParsedFieldAberrationRow {
  pathId: string
  sourceId: string
  wavelengthNm: number
  fieldAngleDeg: number
  imageHeightMm: number
  tangentialFocusMm: number | null
  tangentialReason: string | null
  sagittalFocusMm: number | null
  sagittalReason: string | null
  astigmatismMm: number | null
  distortionPct: number | null
  distortionReason: string | null
  chiefStatus: string
}

export interface ParsedFieldAberrations {
  monitor: string
  basis: string
  rows: ParsedFieldAberrationRow[]
  wavelengthsNm: number[]
  unreachedCount: number
}

export function validFieldAberrationsResult(v: unknown): boolean {
  return (
    isObj(v) &&
    v.schema === 'os-optics-kit.field-aberrations' &&
    Array.isArray(v.fields)
  )
}

export function parseFieldAberrations(data: any): ParsedFieldAberrations {
  if (!validFieldAberrationsResult(data)) {
    return { monitor: '', basis: '', rows: [], wavelengthsNm: [], unreachedCount: 0 }
  }
  const rows: ParsedFieldAberrationRow[] = (data.fields as any[])
    .filter(isObj)
    .map(r => ({
      pathId: String(r.path_id ?? ''),
      sourceId: String(r.source_id ?? ''),
      wavelengthNm: fin(r.wavelength_nm) ? r.wavelength_nm : 550,
      fieldAngleDeg: fin(r.field_angle_deg) ? r.field_angle_deg : 0,
      imageHeightMm: fin(r.image_height_mm) ? r.image_height_mm : 0,
      tangentialFocusMm: fin(r.tangential_focus_mm) ? r.tangential_focus_mm : null,
      tangentialReason: typeof r.tangential_focus_reason === 'string' ? r.tangential_focus_reason : null,
      sagittalFocusMm: fin(r.sagittal_focus_mm) ? r.sagittal_focus_mm : null,
      sagittalReason: typeof r.sagittal_focus_reason === 'string' ? r.sagittal_focus_reason : null,
      astigmatismMm: fin(r.astigmatism_mm) ? r.astigmatism_mm : null,
      distortionPct: fin(r.distortion_pct) ? r.distortion_pct : null,
      distortionReason: typeof r.distortion_reason === 'string' ? r.distortion_reason : null,
      chiefStatus: String(r.chief_ray?.status ?? 'UNKNOWN'),
    }))
    .sort((a, b) => a.fieldAngleDeg - b.fieldAngleDeg || a.wavelengthNm - b.wavelengthNm)

  const wavelengthsNm = [...new Set(rows.map(r => r.wavelengthNm))].sort((a, b) => a - b)
  const unreachedCount = Array.isArray(data.unreached_fields) ? data.unreached_fields.length : 0
  return {
    monitor: String(data.monitor ?? ''),
    basis: String(data.basis ?? ''),
    rows,
    wavelengthsNm,
    unreachedCount,
  }
}

export interface ThroughFocusCurvePoint {
  focusOffsetMm: number
  status: string
  strehlRatio: number | null
  opdRmsWaves: number | null
  mtfTangential: number | null
  mtfSagittal: number | null
}

export interface ParsedThroughFocusPath {
  pathId: string
  wavelengthNm: number | null
  frequencyCycPerMm: number
  availableFrequencyRangeCycPerMm: [number, number] | null
  points: ThroughFocusCurvePoint[]
  bestFocusOffsetMm: number | null
  peakMtf: number | null
}

export function validThroughFocusResult(v: unknown): boolean {
  return (
    isObj(v) &&
    v.schema === 'os-optics.through-focus-imaging' &&
    Array.isArray(v.positions)
  )
}

function interpAtFreq(freqs: number[], vals: number[], targetFreq: number): number | null {
  if (!freqs.length || freqs.length !== vals.length || !fin(targetFreq)) return null
  const minFreq = freqs[0]!
  const maxFreq = freqs[freqs.length - 1]!
  if (targetFreq < minFreq || targetFreq > maxFreq) return null
  if (freqs.length === 1) {
    return targetFreq === minFreq ? vals[0]! : null
  }
  if (targetFreq === minFreq) return vals[0]!
  if (targetFreq === maxFreq) return vals[vals.length - 1]!
  for (let i = 0; i < freqs.length - 1; i++) {
    const f0 = freqs[i]!, f1 = freqs[i + 1]!
    if (targetFreq >= f0 && targetFreq <= f1) {
      if (targetFreq === f0) return vals[i]!
      if (targetFreq === f1) return vals[i + 1]!
      const span = f1 - f0
      const t = span > 1e-12 ? (targetFreq - f0) / span : 0
      return vals[i]! + t * (vals[i + 1]! - vals[i]!)
    }
  }
  return null
}

export function getThroughFocusFrequencyRange(data: any): [number, number] | null {
  if (!validThroughFocusResult(data)) return null
  let minFreq = Infinity
  let maxFreq = -Infinity
  for (const pos of data.positions as any[]) {
    const arrs: Record<string, any> = isObj(pos?.analysis?.arrays) ? pos.analysis.arrays : {}
    for (const [key, val] of Object.entries(arrs)) {
      if (!key.endsWith('.frequencies_cyc_per_mm')) continue
      if (!Array.isArray(val) || val.length === 0 || !val.every(fin)) continue
      const lo = val[0] as number
      const hi = val[val.length - 1] as number
      if (lo < minFreq) minFreq = lo
      if (hi > maxFreq) maxFreq = hi
    }
  }
  return Number.isFinite(minFreq) && Number.isFinite(maxFreq) ? [minFreq, maxFreq] : null
}

export function parseThroughFocusImaging(data: any, targetFrequencyCycPerMm = 30): ParsedThroughFocusPath[] {
  if (!validThroughFocusResult(data)) return []
  const positions: any[] = data.positions
  const pathIds = new Set<string>()
  const wlByPath = new Map<string, number>()

  for (const pos of positions) {
    const qs: any[] = Array.isArray(pos?.analysis?.quantities) ? pos.analysis.quantities : []
    for (const q of qs) {
      const qid = typeof q?.quantity_id === 'string' ? q.quantity_id : ''
      const dot = qid.indexOf('.')
      if (dot > 0) {
        const pid = qid.slice(0, dot)
        pathIds.add(pid)
        if (fin(q?.scope?.wavelength_nm)) wlByPath.set(pid, q.scope.wavelength_nm)
      }
    }
  }

  const out: ParsedThroughFocusPath[] = []
  for (const pid of pathIds) {
    const points: ThroughFocusCurvePoint[] = []
    let pathMinFreq = Infinity
    let pathMaxFreq = -Infinity
    let hasFrequencyAxis = false
    for (const pos of positions) {
      if (!isObj(pos) || !fin(pos.focus_offset_mm)) continue
      const ans = pos.analysis
      const qs: any[] = Array.isArray(ans?.quantities) ? ans.quantities : []
      const arrs: Record<string, any> = isObj(ans?.arrays) ? ans.arrays : {}
      const qMap = new Map<string, any>()
      for (const q of qs) {
        if (typeof q?.quantity_id === 'string') qMap.set(q.quantity_id, q)
      }
      const getKnownScalar = (suffix: string): number | null => {
        const q = qMap.get(`${pid}.${suffix}`)
        return q && q.state === 'KNOWN' && fin(q.value) ? q.value : null
      }
      const freqs: number[] = Array.isArray(arrs[`${pid}.frequencies_cyc_per_mm`]) && arrs[`${pid}.frequencies_cyc_per_mm`].every(fin)
        ? arrs[`${pid}.frequencies_cyc_per_mm`]
        : []
      if (freqs.length > 0) {
        hasFrequencyAxis = true
        if (freqs[0]! < pathMinFreq) pathMinFreq = freqs[0]!
        if (freqs[freqs.length - 1]! > pathMaxFreq) pathMaxFreq = freqs[freqs.length - 1]!
      }
      const getKnownMtfAtFreq = (suffix: string): number | null => {
        const q = qMap.get(`${pid}.${suffix}`)
        if (!q || q.state !== 'KNOWN' || !freqs.length) return null
        const ref = typeof q.values_ref === 'string' ? q.values_ref : `${pid}.${suffix}`
        const ys = arrs[ref]
        if (!Array.isArray(ys) || ys.length !== freqs.length || !ys.every(fin)) return null
        return interpAtFreq(freqs, ys, targetFrequencyCycPerMm)
      }
      points.push({
        focusOffsetMm: pos.focus_offset_mm,
        status: String(pos.status ?? 'COMPLETED'),
        strehlRatio: getKnownScalar('strehl_ratio'),
        opdRmsWaves: getKnownScalar('opd_rms_waves'),
        mtfTangential: getKnownMtfAtFreq('mtf_tangential'),
        mtfSagittal: getKnownMtfAtFreq('mtf_sagittal'),
      })
    }
    points.sort((a, b) => a.focusOffsetMm - b.focusOffsetMm)
    let bestFocusOffsetMm: number | null = null
    let peakMtf: number | null = null
    for (const pt of points) {
      const m = pt.mtfTangential !== null && pt.mtfSagittal !== null
        ? Math.min(pt.mtfTangential, pt.mtfSagittal)
        : (pt.mtfTangential ?? pt.mtfSagittal ?? (hasFrequencyAxis ? null : pt.strehlRatio))
      if (m !== null && (peakMtf === null || m > peakMtf)) {
        peakMtf = m
        bestFocusOffsetMm = pt.focusOffsetMm
      }
    }
    out.push({
      pathId: pid,
      wavelengthNm: wlByPath.get(pid) ?? null,
      frequencyCycPerMm: targetFrequencyCycPerMm,
      availableFrequencyRangeCycPerMm:
        hasFrequencyAxis && Number.isFinite(pathMinFreq) && Number.isFinite(pathMaxFreq)
          ? [pathMinFreq, pathMaxFreq]
          : null,
      points,
      bestFocusOffsetMm,
      peakMtf,
    })
  }
  return out
}

export interface ParsedFocalField {
  strehlRatio: number | null
  peakIrradiance: number | null
  fwhmXUm: number | null
  fwhmYUm: number | null
  fwhmZUm: number | null
  encircledR50Um: number | null
  encircledR80Um: number | null
  longitudinalFraction: number | null
  energyResidual: number | null
  transmittedPowerW: number | null
  xyGrid: { grid: number[][]; maxVal: number; spanXUm: [number, number]; spanYUm: [number, number] } | null
  xzGrid: { grid: number[][]; maxVal: number; spanXUm: [number, number]; spanZUm: [number, number] } | null
  encircled: { radiusUm: number[]; fraction: number[] } | null
}

export function validFocalFieldResult(v: unknown): boolean {
  return (
    isObj(v) &&
    v.schema === 'opensci.analysis_result' &&
    v.analysis === 'FOCAL_FIELD' &&
    Array.isArray(v.quantities) &&
    isObj(v.arrays)
  )
}

function extract2dMatrix(raw: unknown): { grid: number[][]; maxVal: number } | null {
  if (!Array.isArray(raw) || raw.length < 3 || !Array.isArray(raw[0])) return null
  if (!raw.every((row: any) => Array.isArray(row) && row.length === raw[0].length && row.every(fin))) return null
  const grid = raw as number[][]
  let maxVal = 0
  for (const r of grid) for (const v of r) if (v > maxVal) maxVal = v
  return { grid, maxVal }
}

export function parseFocalField(data: any): ParsedFocalField {
  if (!validFocalFieldResult(data)) {
    return {
      strehlRatio: null,
      peakIrradiance: null,
      fwhmXUm: null,
      fwhmYUm: null,
      fwhmZUm: null,
      encircledR50Um: null,
      encircledR80Um: null,
      longitudinalFraction: null,
      energyResidual: null,
      transmittedPowerW: null,
      xyGrid: null,
      xzGrid: null,
      encircled: null,
    }
  }
  const qMap = new Map<string, any>()
  for (const q of data.quantities as any[]) {
    if (typeof q?.quantity_id === 'string') qMap.set(q.quantity_id, q)
  }
  const getScalar = (id: string, toUm = false): number | null => {
    const q = qMap.get(id)
    if (!q || q.state !== 'KNOWN' || !fin(q.value)) return null
    if (toUm && q.unit === 'm') return q.value * 1e6
    if (toUm && q.unit === 'mm') return q.value * 1e3
    if (toUm && q.unit === 'nm') return q.value * 1e-3
    return q.value
  }

  const maps = isObj(data.arrays?.maps) ? data.arrays.maps : null
  const xs: number[] = Array.isArray(maps?.x_um) && maps!.x_um.every(fin) ? maps!.x_um : [-2, 2]
  const ys: number[] = Array.isArray(maps?.y_um) && maps!.y_um.every(fin) ? maps!.y_um : [-2, 2]
  const zs: number[] = Array.isArray(maps?.z_um) && maps!.z_um.every(fin) ? maps!.z_um : [-4, 4]

  let xyGrid: ParsedFocalField['xyGrid'] = null
  if (Array.isArray(maps?.planes) && maps!.planes.length > 0) {
    const midPlane = maps!.planes[Math.floor(maps!.planes.length / 2)]
    const rawXy = midPlane?.electric_irradiance_W_per_um2 ?? midPlane?.irradiance ?? midPlane?.grid
    const parsedXy = extract2dMatrix(rawXy)
    if (parsedXy) {
      xyGrid = {
        ...parsedXy,
        spanXUm: [xs[0] ?? -2, xs[xs.length - 1] ?? 2],
        spanYUm: [ys[0] ?? -2, ys[ys.length - 1] ?? 2],
      }
    }
  }

  let xzGrid: ParsedFocalField['xzGrid'] = null
  const parsedXz = extract2dMatrix(maps?.section_xz_electric_irradiance_W_per_um2)
  if (parsedXz) {
    xzGrid = {
      ...parsedXz,
      spanXUm: [xs[0] ?? -2, xs[xs.length - 1] ?? 2],
      spanZUm: [zs[0] ?? -4, zs[zs.length - 1] ?? 4],
    }
  }

  const rawEe = data.arrays?.encircled_energy
  const encircled =
    isObj(rawEe) &&
    Array.isArray(rawEe.radius_um) &&
    Array.isArray(rawEe.fraction_of_transmitted) &&
    rawEe.radius_um.length === rawEe.fraction_of_transmitted.length &&
    rawEe.radius_um.every(fin) &&
    rawEe.fraction_of_transmitted.every(fin)
      ? { radiusUm: rawEe.radius_um as number[], fraction: rawEe.fraction_of_transmitted as number[] }
      : null

  return {
    strehlRatio: getScalar('strehl_ratio'),
    peakIrradiance: getScalar('peak_electric_irradiance'),
    fwhmXUm: getScalar('fwhm_x', true),
    fwhmYUm: getScalar('fwhm_y', true),
    fwhmZUm: getScalar('fwhm_z', true),
    encircledR50Um: getScalar('encircled_radius_50', true),
    encircledR80Um: getScalar('encircled_radius_80', true),
    longitudinalFraction: getScalar('longitudinal_energy_fraction'),
    energyResidual: getScalar('energy_relative_residual'),
    transmittedPowerW: getScalar('transmitted_power_W'),
    xyGrid,
    xzGrid,
    encircled,
  }
}

export function validImageSimulateResult(v: unknown): boolean {
  return (
    isObj(v) &&
    v.schema === 'rimeoptics.image_simulation' &&
    v.schema_version === '1.0' &&
    typeof v.inputPngDataUrl === 'string' &&
    v.inputPngDataUrl.startsWith('data:image/png;base64,') &&
    typeof v.previewPngDataUrl === 'string' &&
    v.previewPngDataUrl.startsWith('data:image/png;base64,') &&
    isObj(v.manifest)
  )
}

export function validHandoffResult(v: unknown): boolean {
  return (
    isObj(v) &&
    typeof v.schema === 'string' &&
    (v.schema.includes('handoff') || v.schema.includes('opensci'))
  )
}

export function validGlbSceneResult(v: unknown): boolean {
  return (
    isObj(v) &&
    v.schema === 'rimeoptics.glb_scene' &&
    v.schema_version === '1.0' &&
    fin(v.byteLength) &&
    v.byteLength > 20 &&
    typeof v.sha256 === 'string' &&
    typeof v.glbBase64 === 'string' &&
    v.glbBase64.length > 16
  )
}

export interface CurvePoint {
  x: number
  y: number
}

/**
 * Splits a sampled curve into maximal contiguous runs of valid points so
 * missing / non-KNOWN samples produce explicit visual breaks rather than
 * bridging across invalid regions with a single polyline.
 */
export function splitValidPolylineSegments<T>(
  items: readonly T[],
  toPoint: (item: T) => CurvePoint | null,
): CurvePoint[][] {
  const segments: CurvePoint[][] = []
  let current: CurvePoint[] = []
  for (const item of items) {
    const pt = toPoint(item)
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      current.push(pt)
    } else if (current.length > 0) {
      segments.push(current)
      current = []
    }
  }
  if (current.length > 0) segments.push(current)
  return segments
}

function renderSegmentedSvgSeries(
  segments: readonly CurvePoint[][],
  stroke: string,
  strokeWidth: number,
  strokeDasharray?: string,
): string {
  const dashAttr = strokeDasharray ? ` stroke-dasharray="${strokeDasharray}"` : ''
  return segments
    .map(seg =>
      seg.length >= 2
        ? `<polyline points="${seg.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dashAttr}/>`
        : `<circle cx="${seg[0]!.x.toFixed(2)}" cy="${seg[0]!.y.toFixed(2)}" r="2.5" fill="${stroke}"/>`,
    )
    .join('')
}

export function renderFieldAberrationsSvg(answer: any): string {
  const parsed = parseFieldAberrations(answer?.data)
  if (!parsed.rows.length) throw new Error('No field aberration rows available for SVG export.')
  const W = 800, H = 340
  const maxAng = Math.max(1, ...parsed.rows.map(r => r.fieldAngleDeg))
  const fcVals = parsed.rows.flatMap(r => [r.tangentialFocusMm, r.sagittalFocusMm]).filter((v): v is number => v !== null)
  const maxFc = Math.max(0.05, ...fcVals.map(Math.abs)) * 1.15
  const distVals = parsed.rows.map(r => r.distortionPct).filter((v): v is number => v !== null)
  const maxDist = Math.max(0.2, ...distVals.map(Math.abs)) * 1.15

  const yOf = (deg: number) => 280 - (deg / maxAng) * 220
  const xFc = (mm: number) => 210 + (mm / maxFc) * 140
  const xDist = (pct: number) => 590 + (pct / maxDist) * 140

  const wl0 = parsed.wavelengthsNm[0]!
  const r0 = parsed.rows.filter(r => r.wavelengthNm === wl0)
  const tanSegs = splitValidPolylineSegments(r0, r =>
    r.tangentialFocusMm !== null ? { x: xFc(r.tangentialFocusMm), y: yOf(r.fieldAngleDeg) } : null,
  )
  const sagSegs = splitValidPolylineSegments(r0, r =>
    r.sagittalFocusMm !== null ? { x: xFc(r.sagittalFocusMm), y: yOf(r.fieldAngleDeg) } : null,
  )
  const distSegs = splitValidPolylineSegments(r0, r =>
    r.distortionPct !== null ? { x: xDist(r.distortionPct), y: yOf(r.fieldAngleDeg) } : null,
  )
  const tanXml = renderSegmentedSvgSeries(tanSegs, '#2563eb', 1.9)
  const sagXml = renderSegmentedSvgSeries(sagSegs, '#059669', 1.9, '5 3')
  const distXml = renderSegmentedSvgSeries(distSegs, '#d97706', 1.9)

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#ffffff"/><g font-family="sans-serif" fill="#1e293b" font-size="11"><text x="20" y="24" font-size="12.5" font-weight="600">${esc(`Field Curvature (T/S) & F-Tanθ Distortion · ${wl0} nm · Monitor ${parsed.monitor}`)}</text><path d="M70 60V280H350" fill="none" stroke="#334155"/><line x1="210" y1="60" x2="210" y2="280" stroke="#64748b" stroke-dasharray="3 3"/><text x="210" y="48" text-anchor="middle" font-weight="600">Field Curvature Δz (±${maxFc.toFixed(3)} mm)</text>${tanXml}${sagXml}<path d="M450 60V280H730" fill="none" stroke="#334155"/><line x1="590" y1="60" x2="590" y2="280" stroke="#64748b" stroke-dasharray="3 3"/><text x="590" y="48" text-anchor="middle" font-weight="600">Distortion (±${maxDist.toFixed(2)} %)</text>${distXml}<text x="20" y="${H - 12}" fill="#64748b" font-size="10">${esc(answer?.analysisId ?? '')} · input ${esc(answer?.inputSha256 ?? '')}</text></g></svg>`
}

export function renderThroughFocusSvg(answer: any): string {
  const range = getThroughFocusFrequencyRange(answer?.data)
  const targetFreq = range
    ? (30 >= range[0] && 30 <= range[1] ? 30 : Number(((range[0] + range[1]) / 2).toFixed(3)))
    : 30
  const paths = parseThroughFocusImaging(answer?.data, targetFreq)
  if (!paths.length) throw new Error('No through-focus paths available for SVG export.')
  const W = 760, H = 330, padL = 64, padR = 36, padT = 52, padB = 52
  const allOffsets = paths.flatMap(p => p.points.map(pt => pt.focusOffsetMm))
  const minZ = Math.min(-0.1, ...allOffsets), maxZ = Math.max(0.1, ...allOffsets)
  const zSpan = Math.max(1e-6, maxZ - minZ)
  const sx = (z: number) => padL + ((z - minZ) / zSpan) * (W - padL - padR)
  const sy = (v: number) => H - padB - Math.max(0, Math.min(1.02, v)) * (H - padT - padB)
  const colors = ['#2563eb', '#059669', '#d97706', '#dc2626']

  const curves = paths.map((p, idx) => {
    const col = colors[idx % colors.length]!
    const tSegs = splitValidPolylineSegments(p.points, pt =>
      pt.mtfTangential !== null ? { x: sx(pt.focusOffsetMm), y: sy(pt.mtfTangential) } : null,
    )
    const sSegs = splitValidPolylineSegments(p.points, pt =>
      pt.mtfSagittal !== null ? { x: sx(pt.focusOffsetMm), y: sy(pt.mtfSagittal) } : null,
    )
    return `${renderSegmentedSvgSeries(tSegs, col, 1.9)}${renderSegmentedSvgSeries(sSegs, col, 1.7, '5 3')}`
  }).join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#ffffff"/><g font-family="sans-serif" fill="#1e293b" font-size="11"><text x="20" y="24" font-size="12.5" font-weight="600">${esc(`Through-Focus Diffraction MTF @ ${targetFreq} cycles/mm (Solid: T · Dashed: S)`)}</text><path d="M${padL} ${padT}V${H - padB}H${W - padR}" fill="none" stroke="#334155"/><line x1="${sx(0).toFixed(2)}" y1="${padT}" x2="${sx(0).toFixed(2)}" y2="${H - padB}" stroke="#94a3b8" stroke-dasharray="4 3"/>${curves}<text x="${(padL + W - padR) / 2}" y="${H - 18}" text-anchor="middle">Focus offset Δz (${minZ.toFixed(3)} .. ${maxZ.toFixed(3)} mm)</text><text x="20" y="${H - 4}" fill="#64748b" font-size="9.5">${esc(answer?.analysisId ?? '')} · input ${esc(answer?.inputSha256 ?? '')}</text></g></svg>`
}

export function renderFocalFieldSvg(answer: any): string {
  const pf = parseFocalField(answer?.data)
  const W = 760, H = 320
  const eeXml = pf.encircled && pf.encircled.radiusUm.length >= 2
    ? (() => {
        const maxR = Math.max(1e-3, ...pf.encircled.radiusUm)
        const pts = pf.encircled.radiusUm
          .map((r, i) => `${(430 + (r / maxR) * 290).toFixed(2)},${(264 - Math.max(0, Math.min(1, pf.encircled!.fraction[i]!)) * 194).toFixed(2)}`)
          .join(' ')
        return `<path d="M430 70V264H720" fill="none" stroke="#334155"/><polyline points="${pts}" fill="none" stroke="#2563eb" stroke-width="2"/><text x="575" y="288" text-anchor="middle">Encircled Energy Radius (0–${maxR.toFixed(2)} µm)</text>`
      })()
    : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#ffffff"/><g font-family="sans-serif" fill="#1e293b" font-size="11"><text x="20" y="25" font-size="12.5" font-weight="600">${esc(`Vector Diffraction Focal Field · Strehl ${pf.strehlRatio?.toFixed(4) ?? '—'} · FWHM (${pf.fwhmXUm?.toFixed(3) ?? '—'}, ${pf.fwhmYUm?.toFixed(3) ?? '—'}, ${pf.fwhmZUm?.toFixed(3) ?? '—'}) µm`)}</text><text x="20" y="45" fill="#475569">${esc(`Longitudinal |Ez|² share: ${pf.longitudinalFraction !== null ? `${(pf.longitudinalFraction * 100).toFixed(2)}%` : '—'} · Parseval residual: ${pf.energyResidual?.toExponential(2) ?? '—'}`)}</text>${eeXml}<text x="20" y="${H - 8}" fill="#64748b" font-size="9.5">${esc(answer?.analysisId ?? '')} · input ${esc(answer?.inputSha256 ?? '')}</text></g></svg>`
}
