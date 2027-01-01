// Parsers, shape validators, and publication SVG renderers for Diffraction Imaging, Ray Aberration Fans, and Ghost Reflections.
// Strictly preserves upstream quantity qualification: quantities with state !== 'KNOWN' are never plotted as valid measurements.

export interface DiffractionFieldSeries {
  pathId: string
  wavelengthNm: number | null
  imageSpaceNa: number | null
  strehlRatio: number | null
  spotRmsUm: number | null
  opdRmsWaves: number | null
  opdPvWaves: number | null
  encircledR50Um: number | null
  encircledR80Um: number | null
  diffLimitedR80Um: number | null
  frequenciesCycPerMm: number[]
  mtfTangential: number[] | null
  mtfSagittal: number[] | null
  diffLimitedMtfTangential: number[] | null
  diffLimitedMtfSagittal: number[] | null
  geomMtfTangential: number[] | null
  geomMtfSagittal: number[] | null
  omittedQualifications: { id: string; state: string; reason: string | null }[]
  encircledEnergy: {
    radiusUm: number[]
    fraction: number[]
    diffLimitedFraction: number[] | null
  } | null
  psf: {
    halfWidthUm: number
    windowLightShare: number | null
    nativeSamples: number
    gridSize: number
    kernel: number[][]
    maxVal: number
  } | null
}

export interface ParsedGhostRow {
  ghostPathId: string
  sourcePathId: string
  wavelengthNm: number | null
  bounceOrder: number
  bounceSurfaces: string[]
  direction: string
  reachesImagePlane: boolean
  relativePower: number | null
  powerRelativeToLine: number | null
  focusOffsetMm: number | null
  spotRmsRadiusUm: number | null
  irradianceRatio: number | null
}

export interface ParsedGhostAnalysis {
  executionOutcome: string
  complete: boolean
  primaryPowerShare: number | null
  primarySpotRmsUm: number | null
  ghosts: ParsedGhostRow[]
  notFollowed: string[]
}

export interface FanSamplePoint {
  rho: number
  sampled: boolean
  transverseUm: number | null
  longitudinalMm: number | null
  opdWaves: number | null
}

export interface ParsedRayFanPath {
  pathId: string
  sourceId: string
  wavelengthNm: number | null
  spotRmsUm: number | null
  opdRmsWaves: number | null
  pupilRaysArrived: number
  vignettedRays: number
  rhoMax: number
  tangential: FanSamplePoint[]
  sagittal: FanSamplePoint[]
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function validDiffractionImagingResult(v: unknown): boolean {
  return (
    isObj(v) &&
    v.schema === 'opensci.analysis_result' &&
    v.analysis === 'IMAGING' &&
    Array.isArray(v.quantities) &&
    isObj(v.arrays)
  )
}

export function validGhostPathsResult(v: unknown): boolean {
  return (
    isObj(v) &&
    v.schema === 'opensci.analysis_result' &&
    v.analysis === 'GHOST_PATHS' &&
    Array.isArray(v.quantities) &&
    isObj(v.arrays)
  )
}

export function validRayFansResult(v: unknown): boolean {
  return (
    isObj(v) &&
    v.schema === 'os-optics-kit.ray-fans' &&
    Array.isArray(v.paths)
  )
}

export function parseDiffractionImaging(data: any): DiffractionFieldSeries[] {
  if (!validDiffractionImagingResult(data)) return []
  const quantities: any[] = data.quantities
  const arrays: Record<string, any> = data.arrays

  // Group quantities by path prefix (before first '.')
  const pathPrefixes = new Set<string>()
  const qMap = new Map<string, any>()
  for (const q of quantities) {
    const qid = typeof q?.quantity_id === 'string' ? q.quantity_id : ''
    if (!qid) continue
    qMap.set(qid, q)
    const dot = qid.indexOf('.')
    if (dot > 0) pathPrefixes.add(qid.slice(0, dot))
  }

  const out: DiffractionFieldSeries[] = []
  for (const prefix of pathPrefixes) {
    const getScalar = (suffix: string): number | null => {
      const q = qMap.get(`${prefix}.${suffix}`)
      return q && q.state === 'KNOWN' && fin(q.value) ? q.value : null
    }
    const getQualifiedArray = (suffix: string, expectedLen: number, omitted: { id: string; state: string; reason: string | null }[]): number[] | null => {
      const q = qMap.get(`${prefix}.${suffix}`)
      if (!q) return null
      if (q.state !== 'KNOWN') {
        omitted.push({
          id: suffix,
          state: String(q.state ?? 'UNAVAILABLE'),
          reason: typeof q.reason === 'string' ? q.reason : (typeof q.message === 'string' && q.message ? q.message : null),
        })
        return null
      }
      const refKey = typeof q.values_ref === 'string' ? q.values_ref : `${prefix}.${suffix}`
      const arr = arrays[refKey]
      if (!Array.isArray(arr) || arr.length !== expectedLen || !arr.every(fin)) return null
      return arr
    }

    const sampleQ = quantities.find(q => typeof q?.quantity_id === 'string' && q.quantity_id.startsWith(`${prefix}.`))
    const wl = fin(sampleQ?.scope?.wavelength_nm) ? sampleQ.scope.wavelength_nm : null
    const rawFreqs = arrays[`${prefix}.frequencies_cyc_per_mm`]
    const freqs: number[] = Array.isArray(rawFreqs) && rawFreqs.every(fin) ? rawFreqs : []
    const omitted: { id: string; state: string; reason: string | null }[] = []

    const mtfT = freqs.length ? getQualifiedArray('mtf_tangential', freqs.length, omitted) : null
    const mtfS = freqs.length ? getQualifiedArray('mtf_sagittal', freqs.length, omitted) : null
    const dlT = freqs.length ? getQualifiedArray('diffraction_limited_mtf_tangential', freqs.length, omitted) : null
    const dlS = freqs.length ? getQualifiedArray('diffraction_limited_mtf_sagittal', freqs.length, omitted) : null
    const gmT = freqs.length ? getQualifiedArray('geometric_mtf_tangential', freqs.length, omitted) : null
    const gmS = freqs.length ? getQualifiedArray('geometric_mtf_sagittal', freqs.length, omitted) : null

    const rawEe = arrays[`${prefix}.encircled_energy`]
    let encircledEnergy: DiffractionFieldSeries['encircledEnergy'] = null
    if (isObj(rawEe) && Array.isArray(rawEe.radius_um) && Array.isArray(rawEe.fraction) && rawEe.radius_um.length === rawEe.fraction.length && rawEe.radius_um.every(fin) && rawEe.fraction.every(fin)) {
      encircledEnergy = {
        radiusUm: rawEe.radius_um,
        fraction: rawEe.fraction,
        diffLimitedFraction: Array.isArray(rawEe.diffraction_limited_fraction) && rawEe.diffraction_limited_fraction.length === rawEe.radius_um.length && rawEe.diffraction_limited_fraction.every(fin)
          ? rawEe.diffraction_limited_fraction
          : null,
      }
    }

    const rawPsf = arrays[`${prefix}.psf`]
    let psf: DiffractionFieldSeries['psf'] = null
    if (isObj(rawPsf) && fin(rawPsf.half_width_um)) {
      const kGrid: unknown = rawPsf.kernel_display ?? rawPsf.kernel
      if (Array.isArray(kGrid) && kGrid.length >= 4 && Array.isArray(kGrid[0])) {
        const valid2d = kGrid.every((row: any) => Array.isArray(row) && row.length === kGrid.length && row.every(fin))
        if (valid2d) {
          const typedGrid = kGrid as number[][]
          let maxVal = 0
          for (const row of typedGrid) for (const c of row) if (c > maxVal) maxVal = c
          psf = {
            halfWidthUm: rawPsf.half_width_um,
            windowLightShare: fin(rawPsf.window_light_share) ? rawPsf.window_light_share : null,
            nativeSamples: fin(rawPsf.native_samples) ? rawPsf.native_samples : (fin(rawPsf.samples) ? rawPsf.samples : typedGrid.length),
            gridSize: typedGrid.length,
            kernel: typedGrid,
            maxVal,
          }
        }
      }
    }

    out.push({
      pathId: prefix,
      wavelengthNm: wl,
      imageSpaceNa: getScalar('image_space_na'),
      strehlRatio: getScalar('strehl_ratio'),
      spotRmsUm: getScalar('geometric_spot_rms_radius'),
      opdRmsWaves: getScalar('opd_rms_waves'),
      opdPvWaves: getScalar('opd_pv_waves'),
      encircledR50Um: getScalar('encircled_radius_50'),
      encircledR80Um: getScalar('encircled_radius_80'),
      diffLimitedR80Um: getScalar('diffraction_limited_encircled_radius_80'),
      frequenciesCycPerMm: freqs,
      mtfTangential: mtfT,
      mtfSagittal: mtfS,
      diffLimitedMtfTangential: dlT,
      diffLimitedMtfSagittal: dlS,
      geomMtfTangential: gmT,
      geomMtfSagittal: gmS,
      omittedQualifications: omitted,
      encircledEnergy,
      psf,
    })
  }
  return out
}

export function parseGhostPaths(data: any): ParsedGhostAnalysis {
  if (!validGhostPathsResult(data)) {
    return {
      executionOutcome: 'UNAVAILABLE',
      complete: false,
      primaryPowerShare: null,
      primarySpotRmsUm: null,
      ghosts: [],
      notFollowed: [],
    }
  }
  const qMap = new Map<string, any>()
  const wlBySourcePath = new Map<string, number>()
  let primaryPowerShare: number | null = null
  let primarySpotRmsUm: number | null = null

  for (const q of data.quantities as any[]) {
    const qid = typeof q?.quantity_id === 'string' ? q.quantity_id : ''
    if (!qid) continue
    qMap.set(qid, q)
    const dot = qid.indexOf('.')
    const prefix = dot > 0 ? qid.slice(0, dot) : ''
    if (prefix && fin(q?.scope?.wavelength_nm)) wlBySourcePath.set(prefix, q.scope.wavelength_nm)
    if (qid.endsWith('.primary_power_relative_to_line') && q.state === 'KNOWN' && fin(q.value) && primaryPowerShare === null) {
      primaryPowerShare = q.value
    }
    if (qid.endsWith('.primary_spot_rms_radius_um') && q.state === 'KNOWN' && fin(q.value) && primarySpotRmsUm === null) {
      primarySpotRmsUm = q.value
    }
  }

  const ghosts: ParsedGhostRow[] = []
  for (const [arrKey, arrVal] of Object.entries(data.arrays as Record<string, any>)) {
    if (!arrKey.endsWith('.ghosts') || !Array.isArray(arrVal)) continue
    const sourcePathId = arrKey.slice(0, -'.ghosts'.length)
    for (const g of arrVal) {
      if (!isObj(g)) continue
      const gid = String(g.path_id ?? '')
      const lookup = (suffix: string): number | null => {
        const q = qMap.get(`${sourcePathId}.${gid}.${suffix}`) ?? qMap.get(`${gid}.${suffix}`)
        return q && q.state === 'KNOWN' && fin(q.value) ? q.value : null
      }
      ghosts.push({
        ghostPathId: gid,
        sourcePathId,
        wavelengthNm: wlBySourcePath.get(sourcePathId) ?? null,
        bounceOrder: fin(g.bounce_order) ? g.bounce_order : 2,
        bounceSurfaces: Array.isArray(g.bounce_surfaces) ? g.bounce_surfaces.map(String) : [],
        direction: String(g.direction ?? 'FORWARD'),
        reachesImagePlane: Boolean(g.reaches_image_plane),
        relativePower: lookup('relative_power'),
        powerRelativeToLine: lookup('power_relative_to_line'),
        focusOffsetMm: lookup('focus_offset_mm'),
        spotRmsRadiusUm: lookup('spot_rms_radius_um'),
        irradianceRatio: lookup('irradiance_ratio'),
      })
    }
  }

  // Sort highest irradiance ratio (worst in-focus ghost hazard) first, then highest relative power
  ghosts.sort((a, b) => {
    const ia = a.irradianceRatio ?? -1
    const ib = b.irradianceRatio ?? -1
    if (ib !== ia) return ib - ia
    return (b.relativePower ?? -1) - (a.relativePower ?? -1)
  })

  const rawNotFollowed = data.completeness?.not_followed
  const notFollowed: string[] = Array.isArray(rawNotFollowed)
    ? rawNotFollowed.map((x: any) => (typeof x === 'string' ? x : JSON.stringify(x))).slice(0, 12)
    : []

  return {
    executionOutcome: String(data.execution?.outcome ?? 'COMPLETED'),
    complete: typeof data.completeness?.complete === 'boolean' ? data.completeness.complete : Boolean(data.execution?.complete),
    primaryPowerShare,
    primarySpotRmsUm,
    ghosts,
    notFollowed,
  }
}

export function splitContiguousFanSegments<T>(
  pts: readonly T[],
  pick: (pt: T) => number | null,
): T[][] {
  const segments: T[][] = []
  let current: T[] = []
  for (const pt of pts) {
    const val = pick(pt)
    if (val !== null && Number.isFinite(val)) {
      current.push(pt)
    } else if (current.length > 0) {
      segments.push(current)
      current = []
    }
  }
  if (current.length > 0) segments.push(current)
  return segments
}

export function parseRayFans(data: any): ParsedRayFanPath[] {
  if (!validRayFansResult(data)) return []
  return (data.paths as any[]).map((p): ParsedRayFanPath => {
    const mapFan = (arr: unknown): FanSamplePoint[] => {
      if (!Array.isArray(arr)) return []
      return arr
        .filter((pt): pt is Record<string, any> => isObj(pt) && fin(pt.rho))
        .map(pt => ({
          rho: pt.rho,
          sampled: Boolean(pt.sampled),
          transverseUm: fin(pt.transverse_um) ? pt.transverse_um : null,
          longitudinalMm: fin(pt.longitudinal_mm) ? pt.longitudinal_mm : null,
          opdWaves: fin(pt.opd_waves) ? pt.opd_waves : null,
        }))
        .sort((a, b) => a.rho - b.rho)
    }
    return {
      pathId: String(p?.path_id ?? ''),
      sourceId: String(p?.source_id ?? ''),
      wavelengthNm: fin(p?.wavelength_nm) ? p.wavelength_nm : null,
      spotRmsUm: fin(p?.spot_rms_um) ? p.spot_rms_um : null,
      opdRmsWaves: fin(p?.opd_rms_waves) ? p.opd_rms_waves : null,
      pupilRaysArrived: fin(p?.pupil_rays_arrived) ? p.pupil_rays_arrived : 0,
      vignettedRays: fin(p?.vignetted_rays) ? p.vignetted_rays : 0,
      rhoMax: fin(p?.rho_max) && p.rho_max > 0 ? p.rho_max : 1,
      tangential: mapFan(p?.fans?.tangential),
      sagittal: mapFan(p?.fans?.sagittal),
    }
  })
}

const escapeXml = (v: unknown) =>
  String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!))

export function renderDiffractionImagingSvg(answer: any): string {
  const fields = parseDiffractionImaging(answer?.data)
  if (!fields.length) throw new Error('No valid diffraction imaging fields available for SVG export.')
  const f = fields[0]!
  const W = 820
  const H = 360
  // Left panel: Diffraction vs Diffraction-Limited MTF; Right panel: Encircled Energy curve
  const mtfX0 = 56, mtfX1 = 386, plotY0 = 54, plotY1 = 286
  const eeX0 = 456, eeX1 = 786

  const maxFreq = Math.max(1, ...(f.frequenciesCycPerMm.length ? f.frequenciesCycPerMm : [100]))
  const mx = (freq: number) => mtfX0 + (freq / maxFreq) * (mtfX1 - mtfX0)
  const my = (val: number) => plotY1 - Math.max(0, Math.min(1.02, val)) * (plotY1 - plotY0)

  const poly = (xs: number[], ys: number[] | null, col: string, dash = '') => {
    if (!ys || ys.length !== xs.length) return ''
    const pts = xs.map((x, i) => `${mx(x).toFixed(2)},${my(ys[i]!).toFixed(2)}`).join(' ')
    return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.8" ${dash}/>`
  }

  let eeXml = ''
  if (f.encircledEnergy && f.encircledEnergy.radiusUm.length >= 2) {
    const maxR = Math.max(1e-3, ...f.encircledEnergy.radiusUm)
    const ex = (r: number) => eeX0 + (r / maxR) * (eeX1 - eeX0)
    const ey = (frac: number) => plotY1 - Math.max(0, Math.min(1.02, frac)) * (plotY1 - plotY0)
    const eePts = f.encircledEnergy.radiusUm.map((r, i) => `${ex(r).toFixed(2)},${ey(f.encircledEnergy!.fraction[i]!).toFixed(2)}`).join(' ')
    const dlPts = f.encircledEnergy.diffLimitedFraction
      ? f.encircledEnergy.radiusUm.map((r, i) => `${ex(r).toFixed(2)},${ey(f.encircledEnergy!.diffLimitedFraction![i]!).toFixed(2)}`).join(' ')
      : ''
    eeXml = `<polyline points="${eePts}" fill="none" stroke="#1d4ed8" stroke-width="1.9"/>${dlPts ? `<polyline points="${dlPts}" fill="none" stroke="#64748b" stroke-width="1.4" stroke-dasharray="5 3"/>` : ''}<text x="${(eeX0 + eeX1) / 2}" y="${plotY1 + 30}" text-anchor="middle" font-size="11">Radius (µm, 0–${maxR.toFixed(1)} µm)${f.encircledR80Um !== null ? ` · D80 = ${(2 * f.encircledR80Um).toFixed(2)} µm` : ''}</text>`
  }

  const header = `Diffraction Imaging (${f.pathId}${f.wavelengthNm ? ` · ${f.wavelengthNm} nm` : ''}) · Strehl ${f.strehlRatio !== null ? f.strehlRatio.toFixed(4) : '—'} · NA ${f.imageSpaceNa !== null ? f.imageSpaceNa.toFixed(4) : '—'} · OPD RMS ${f.opdRmsWaves !== null ? `${f.opdRmsWaves.toFixed(3)} λ` : '—'}`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#ffffff"/><g font-family="sans-serif" fill="#1e293b" font-size="11"><text x="20" y="24" font-size="12.5" font-weight="600">${escapeXml(header)}</text><path d="M${mtfX0} ${plotY0}V${plotY1}H${mtfX1}" fill="none" stroke="#334155"/><text x="${(mtfX0 + mtfX1) / 2}" y="46" text-anchor="middle" font-weight="600">Diffraction MTF vs Diffraction Limit</text>${poly(f.frequenciesCycPerMm, f.mtfTangential, '#2563eb')}${poly(f.frequenciesCycPerMm, f.mtfSagittal, '#059669', 'stroke-dasharray="5 3"')}${poly(f.frequenciesCycPerMm, f.diffLimitedMtfTangential, '#94a3b8', 'stroke-dasharray="2 3"')}<text x="${(mtfX0 + mtfX1) / 2}" y="${plotY1 + 30}" text-anchor="middle">Spatial frequency (0–${maxFreq.toFixed(0)} cycles/mm)</text><path d="M${eeX0} ${plotY0}V${plotY1}H${eeX1}" fill="none" stroke="#334155"/><text x="${(eeX0 + eeX1) / 2}" y="46" text-anchor="middle" font-weight="600">Encircled Energy Fraction</text>${eeXml}<text x="20" y="${H - 10}" fill="#64748b" font-size="10">${escapeXml(answer?.analysisId ?? '')} · input ${escapeXml(answer?.inputSha256 ?? '')}</text></g></svg>`
}

export function renderRayFansSvg(answer: any): string {
  const paths = parseRayFans(answer?.data)
  if (!paths.length) throw new Error('No ray-fan paths available for SVG export.')
  const p = paths[0]!
  const W = 800
  const H = 330
  const tanX0 = 56, tanX1 = 376, sagX0 = 446, sagX1 = 766, yMid = 168, halfH = 100
  const rhoMax = Math.max(0.1, p.rhoMax)
  const allUm = [...p.tangential, ...p.sagittal].map(s => s.transverseUm).filter((v): v is number => v !== null)
  const maxUm = Math.max(0.5, ...allUm.map(Math.abs)) * 1.15

  const fanLine = (pts: FanSamplePoint[], x0: number, x1: number, col: string) => {
    const sx = (rho: number) => x0 + ((rho + rhoMax) / (2 * rhoMax)) * (x1 - x0)
    const sy = (um: number) => yMid - (um / maxUm) * halfH
    return splitContiguousFanSegments(pts, s => s.transverseUm)
      .filter(seg => seg.length >= 2)
      .map(seg => {
        const polyPts = seg.map(s => `${sx(s.rho).toFixed(2)},${sy(s.transverseUm!).toFixed(2)}`).join(' ')
        return `<polyline points="${polyPts}" fill="none" stroke="${col}" stroke-width="1.9"/>`
      })
      .join('')
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#ffffff"/><g font-family="sans-serif" fill="#1e293b" font-size="11"><text x="20" y="24" font-size="12.5" font-weight="600">${escapeXml(`Transverse Ray Aberration Fans (${p.pathId}${p.wavelengthNm ? ` · ${p.wavelengthNm} nm` : ''}) · ±${maxUm.toFixed(2)} µm · Spot RMS ${p.spotRmsUm?.toFixed(2) ?? '—'} µm`)}</text><line x1="${tanX0}" y1="${yMid}" x2="${tanX1}" y2="${yMid}" stroke="#64748b"/><line x1="${(tanX0 + tanX1) / 2}" y1="${yMid - halfH}" x2="${(tanX0 + tanX1) / 2}" y2="${yMid + halfH}" stroke="#64748b" stroke-dasharray="3 3"/><text x="${(tanX0 + tanX1) / 2}" y="52" text-anchor="middle" font-weight="600">Tangential ΔT (µm vs ρ)</text>${fanLine(p.tangential, tanX0, tanX1, '#2563eb')}<line x1="${sagX0}" y1="${yMid}" x2="${sagX1}" y2="${yMid}" stroke="#64748b"/><line x1="${(sagX0 + sagX1) / 2}" y1="${yMid - halfH}" x2="${(sagX0 + sagX1) / 2}" y2="${yMid + halfH}" stroke="#64748b" stroke-dasharray="3 3"/><text x="${(sagX0 + sagX1) / 2}" y="52" text-anchor="middle" font-weight="600">Sagittal ΔS (µm vs ρ)</text>${fanLine(p.sagittal, sagX0, sagX1, '#059669')}<text x="20" y="${H - 12}" fill="#64748b" font-size="10">${escapeXml(answer?.analysisId ?? '')} · input ${escapeXml(answer?.inputSha256 ?? '')}</text></g></svg>`
}

export function renderGhostPathsSvg(answer: any): string {
  const parsed = parseGhostPaths(answer?.data)
  const W = 780
  const H = 320
  const padL = 70, padR = 40, padT = 54, padB = 56
  const valid = parsed.ghosts.filter(g => g.focusOffsetMm !== null && (g.irradianceRatio !== null || g.relativePower !== null))
  const offsets = valid.map(g => g.focusOffsetMm!)
  const minZ = Math.min(-10, ...(offsets.length ? offsets : [-20]))
  const maxZ = Math.max(10, ...(offsets.length ? offsets : [20]))
  const zSpan = Math.max(1, maxZ - minZ)
  const sx = (z: number) => padL + ((z - minZ) / zSpan) * (W - padL - padR)
  const sy = (logVal: number) => {
    const clamped = Math.max(-12, Math.min(0, logVal))
    return padT + ((0 - clamped) / 12) * (H - padT - padB)
  }
  const sensorX = sx(0)
  const dots = valid.map(g => {
    const metric = Math.max(1e-12, g.irradianceRatio ?? g.relativePower ?? 1e-12)
    const lv = Math.log10(metric)
    const nearFocus = Math.abs(g.focusOffsetMm!) < 5
    const col = nearFocus ? '#dc2626' : '#2563eb'
    return `<circle cx="${sx(g.focusOffsetMm!).toFixed(2)}" cy="${sy(lv).toFixed(2)}" r="${nearFocus ? 5.5 : 4}" fill="${col}"><title>${escapeXml(`${g.bounceSurfaces.join(' → ')} · Δz=${g.focusOffsetMm!.toFixed(2)} mm · ratio=${metric.toExponential(2)}`)}</title></circle>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#ffffff"/><g font-family="sans-serif" fill="#1e293b" font-size="11"><text x="20" y="25" font-size="12.5" font-weight="600">${escapeXml(`Double-Reflection Ghost Focus Hazard Map (${parsed.ghosts.length} ghost paths)`)}</text><path d="M${padL} ${padT}V${H - padB}H${W - padR}" fill="none" stroke="#334155"/><line x1="${sensorX.toFixed(2)}" y1="${padT}" x2="${sensorX.toFixed(2)}" y2="${H - padB}" stroke="#d97706" stroke-width="1.6" stroke-dasharray="4 3"/><text x="${sensorX.toFixed(2)}" y="${padT - 6}" text-anchor="middle" fill="#b45309" font-size="10">Sensor Z = 0 mm</text>${dots}<text x="${(padL + W - padR) / 2}" y="${H - 16}" text-anchor="middle">Ghost focus offset from image plane (mm)</text><text x="20" y="${H - 4}" fill="#64748b" font-size="9.5">${escapeXml(answer?.analysisId ?? '')} · input ${escapeXml(answer?.inputSha256 ?? '')}</text></g></svg>`
}
