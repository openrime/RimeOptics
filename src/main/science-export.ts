import { assertPlotShape } from '../shared/science-shapes'
import { chromaticSeries, mtfPaths } from '../shared/sensor'
import {
  buildMultiConfigStack,
  buildPrototypeLayout,
  renderMultiConfigStackSvg,
  renderPrototypeLayoutSvg,
} from '../shared/prototype-layout'
import {
  renderSensitivityTornadoSvg,
  renderToleranceHistogramSvg,
  type ToleranceNormalizedReport,
} from '../shared/tolerance'
import { renderParameterSweepSvg, type SweepNormalizedReport } from '../shared/engineering-ledger'
import {
  renderDiffractionImagingSvg,
  renderGhostPathsSvg,
  renderRayFansSvg,
} from '../shared/wave-aberration'
import {
  renderFieldAberrationsSvg,
  renderFocalFieldSvg,
  renderThroughFocusSvg,
} from '../shared/p2-wave-field'

export function prototypeLayoutSvg(options: {
  projectText: string
  projectName?: string
  inputSha256: string
  runReport?: any
  configuration?: string
  multiConfig?: boolean
  theme?: 'light' | 'dark'
  showDimensions?: boolean
  showCallouts?: boolean
  showRays?: boolean
}): string {
  const theme = options.theme ?? 'light'
  if (options.multiConfig) {
    const stack = buildMultiConfigStack(options.projectText, {
      configurationScience: options.runReport?.configurationScience,
    })
    return renderMultiConfigStackSvg(stack, {
      theme,
      title: options.projectName,
      inputSha256: options.inputSha256,
    })
  }
  const cfg = options.configuration || options.runReport?.activeConfiguration || undefined
  const activeScience = (cfg && options.runReport?.configurationScience?.[cfg]) || options.runReport?.science
  const model = buildPrototypeLayout(options.projectText, {
    configurationId: cfg ?? null,
    engineSection: activeScience?.['prototype_section.json'],
    scene: activeScience?.['optical_scene.json'],
  })
  return renderPrototypeLayoutSvg(model, {
    theme,
    title: options.projectName,
    inputSha256: options.inputSha256,
    showDimensions: options.showDimensions,
    showCallouts: options.showCallouts,
    showRays: options.showRays,
  })
}

export function toleranceStudySvg(
  report: ToleranceNormalizedReport,
  options?: { theme?: 'light' | 'dark'; showCompensated?: boolean },
): string {
  if (report.kind === 'sensitivity') {
    return renderSensitivityTornadoSvg(report, { theme: options?.theme ?? 'light' })
  }
  return renderToleranceHistogramSvg(report, {
    theme: options?.theme ?? 'light',
    showCompensated: options?.showCompensated !== false,
  })
}
export function sweepStudySvg(
  report: SweepNormalizedReport,
  options?: { theme?: 'light' | 'dark' },
): string {
  return renderParameterSweepSvg(report, { theme: options?.theme ?? 'light' })
}
const escape = (v: unknown) => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!))

function chromaticSvg(answer: any) {
  assertPlotShape('chromatic-aberration', answer.data)
  const parsed = chromaticSeries(answer.data)
  const colors = ['#5b449c', '#126b98', '#237544', '#a44618', '#b91c1c']
  const dashPatterns = ['', 'stroke-dasharray="6 3"', 'stroke-dasharray="3 3"', 'stroke-dasharray="8 3 2 3"', 'stroke-dasharray="4 2"']

  const validLong = parsed.longitudinalPoints.filter(p => p.shiftUm !== null && Number.isFinite(p.shiftUm))
  const wls = parsed.longitudinalPoints.map(p => p.wavelengthNm)
  const uniqueLatWls = [...new Set(parsed.lateralCurves.map(c => c.wavelengthNm))]
  const minWl = wls.length ? Math.min(...wls) : 450
  const maxWl = wls.length ? Math.max(...wls) : 660
  const wlSpan = Math.max(1, maxWl - minWl)
  const longMaxAbs = Math.max(1, ...validLong.map(p => Math.abs(p.shiftUm!))) * 1.15
  const lx = (wl: number) => (70 + ((wl - minWl) / wlSpan) * 610).toFixed(2)
  const ly = (um: number) => (130 - (um / longMaxAbs) * 80).toFixed(2)
  const longCoords = parsed.longitudinalPoints.map(p => p.shiftUm !== null ? [lx(p.wavelengthNm), ly(p.shiftUm)] as const : null)

  const allLat = parsed.lateralCurves.flatMap(c => c.points)
  const validLat = allLat.filter(p => p.radialShiftUm !== null && Number.isFinite(p.radialShiftUm))
  const xDegs = allLat.map(p => p.xDeg)
  const minDeg = xDegs.length ? Math.min(0, ...xDegs) : 0
  const maxDeg = xDegs.length ? Math.max(1, ...xDegs) : 10
  const degSpan = Math.max(1e-3, maxDeg - minDeg)
  const latMaxAbs = Math.max(0.5, ...validLat.map(p => Math.abs(p.radialShiftUm!))) * 1.15
  const tx = (deg: number) => (70 + ((deg - minDeg) / degSpan) * 610).toFixed(2)
  const ty = (um: number) => (370 - (um / latMaxAbs) * 80).toFixed(2)

  const longPaths = validLong.length > 0
    ? longCoords.map((pt, i) => {
      if (!pt) return ''
      const prev = i > 0 ? longCoords[i - 1] : null
      return `${prev ? `<path d="M${prev[0]},${prev[1]} L${pt[0]},${pt[1]}" stroke="#126b98" fill="none"/>` : ''}<circle cx="${pt[0]}" cy="${pt[1]}" r="3.5" fill="${colors[i % colors.length]}"/>`
    }).join('')
    : `<text x="380" y="134" text-anchor="middle" fill="#a44618">Longitudinal CA UNAVAILABLE: ${escape((parsed.longitudinalReason ?? parsed.longitudinalStatus).slice(0, 96))}</text>`

  const multiAzimuth = parsed.lateralCurves.some(c => c.azimuthDeg !== null)
  const curveColor = (c: { wavelengthNm: number }, cIdx: number) => {
    const wlIdx = uniqueLatWls.indexOf(c.wavelengthNm)
    return colors[(wlIdx >= 0 ? wlIdx : cIdx) % colors.length]
  }
  const curveDash = (c: { isReference: boolean; azimuthIndex: number }, cIdx: number) =>
    c.isReference
      ? 'stroke-dasharray="2 3"'
      : dashPatterns[(multiAzimuth ? c.azimuthIndex : cIdx % 2) % dashPatterns.length]

  const latPaths = parsed.lateralCurves.map((c, cIdx) => {
    const color = curveColor(c, cIdx)
    const dash = curveDash(c, cIdx)
    const coords = c.points.map(p => p.radialShiftUm !== null ? [tx(p.xDeg), ty(p.radialShiftUm)] as const : null)
    return coords.map((pt, j) => {
      if (!pt) return ''
      const prev = j > 0 ? coords[j - 1] : null
      return `${prev ? `<path d="M${prev[0]},${prev[1]} L${pt[0]},${pt[1]}" stroke="${color}" ${dash} fill="none"/>` : ''}<circle cx="${pt[0]}" cy="${pt[1]}" r="3" fill="${color}"/>`
    }).join('')
  }).join('')

  const approxQualifier = parsed.coaxialTolerance !== null || parsed.longitudinalStatus === 'APPROXIMATE_COAXIAL'
    ? ` · APPROXIMATE_COAXIAL (lateral &lt;= ${escape(parsed.coaxialTolerance?.lateral_mm ?? '?')} mm, tilt &lt;= ${escape(parsed.coaxialTolerance?.tilt_rad ?? '?')} rad)`
    : ''
  const legendHeight = parsed.lateralCurves.length * 18
  const legendItems = parsed.lateralCurves.map((c, i) => {
    const color = curveColor(c, i)
    const dash = curveDash(c, i)
    const exportLabel = c.azimuthDeg !== null
      ? `${c.wavelengthNm} nm · az ${c.azimuthDeg}°${c.isReference ? ' (reference)' : ''}`
      : `${c.wavelengthNm} nm${c.isReference ? ' (reference)' : ''}`
    const y = 500 + i * 18
    return `<line x1="20" y1="${y - 4}" x2="36" y2="${y - 4}" stroke="${color}" ${dash}/><text x="42" y="${y}" fill="${color}">${escape(exportLabel)}</text>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 ${520 + legendHeight}"><rect width="100%" height="100%" fill="white"/><g font-family="sans-serif" font-size="12" fill="#182534"><text x="20" y="24">Chromatic Aberration (CA) · ref ${escape(parsed.referenceWavelengthNm)} nm · Longitudinal &amp; Lateral (µm)${approxQualifier}</text><path d="M70 45V215H690" stroke="#182534" fill="none"/><line x1="70" y1="130" x2="690" y2="130" stroke="#182534" stroke-opacity="0.35" stroke-dasharray="4 3"/><text x="62" y="52" text-anchor="end">+${longMaxAbs.toFixed(1)}</text><text x="62" y="134" text-anchor="end">0</text><text x="62" y="215" text-anchor="end">-${longMaxAbs.toFixed(1)}</text><text x="380" y="236" text-anchor="middle">Longitudinal CA Δz (µm) vs Wavelength (${minWl.toFixed(1)}–${maxWl.toFixed(1)} nm) · ${escape(parsed.longitudinalStatus)}</text>${longPaths}<path d="M70 285V455H690" stroke="#182534" fill="none"/><line x1="70" y1="370" x2="690" y2="370" stroke="#182534" stroke-opacity="0.35" stroke-dasharray="4 3"/><text x="62" y="292" text-anchor="end">+${latMaxAbs.toFixed(1)}</text><text x="62" y="374" text-anchor="end">0</text><text x="62" y="455" text-anchor="end">-${latMaxAbs.toFixed(1)}</text><text x="380" y="476" text-anchor="middle">Lateral CA Δhr (µm) vs Field Angle (${minDeg.toFixed(1)}°–${maxDeg.toFixed(1)}°)</text>${latPaths}${legendItems}<text x="20" y="${510 + legendHeight}">${escape(answer.analysisId)} · input ${escape(answer.inputSha256)}</text><metadata>${escape(JSON.stringify({ request: answer.settings, environment: answer.environment, validity: answer.data }))}</metadata></g></svg>`
}

export function analysisSvg(answer: any) {
  if (answer.request?.kind === 'chromatic-aberration') return chromaticSvg(answer)
  if (answer.request?.kind === 'imaging') {
    assertPlotShape('imaging', answer.data)
    return renderDiffractionImagingSvg(answer)
  }
  if (answer.request?.kind === 'ray-fans') {
    assertPlotShape('ray-fans', answer.data)
    return renderRayFansSvg(answer)
  }
  if (answer.request?.kind === 'ghosts') {
    assertPlotShape('ghosts', answer.data)
    return renderGhostPathsSvg(answer)
  }
  if (answer.request?.kind === 'field-aberrations') {
    assertPlotShape('field-aberrations', answer.data)
    return renderFieldAberrationsSvg(answer)
  }
  if (answer.request?.kind === 'through-focus-imaging') {
    assertPlotShape('through-focus-imaging', answer.data)
    return renderThroughFocusSvg(answer)
  }
  if (answer.request?.kind === 'focal-field') {
    assertPlotShape('focal-field', answer.data)
    return renderFocalFieldSvg(answer)
  }
  if (answer.request?.kind !== 'sensor-imaging') throw new Error('SVG export requires sensor-imaging MTF, chromatic-aberration, imaging, ray-fans, ghosts, field-aberrations, through-focus-imaging, or focal-field.')
  assertPlotShape('sensor-imaging', answer.data)
  const series = mtfPaths(answer.data), maxFrequency = Math.max(1, ...series.flatMap(s => s.points.map(p => p.x))), colors = ['#126b98', '#a44618', '#5b449c', '#237544']
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 ${340 + series.length * 18}"><rect width="100%" height="100%" fill="white"/><g font-family="sans-serif" font-size="12" fill="#182534"><text x="20" y="22">MTF · certified native values only · cycles/mm</text><path d="M50 35V235H690" stroke="#182534" fill="none"/><text x="25" y="40">1</text><text x="25" y="235">0</text>${[0, .25, .5, .75, 1].map(t => `<text x="${50 + t * 620}" y="252" text-anchor="middle">${(t * maxFrequency).toFixed(1)}</text>`).join('')}${series.map((s, i) => s.path.map((p, j) => p ? `<circle cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="3" fill="${colors[i % 4]}"/>${j && s.path[j - 1] ? `<path d="M${s.path[j - 1]} L${p}" stroke="${colors[i % 4]}" ${i % 2 ? 'stroke-dasharray="5 3"' : ''} fill="none"/>` : ''}` : '').join('')).join('')}${series.map((s, i) => `<text x="20" y="${280 + i * 18}" fill="${colors[i % 4]}">${escape(s.label)}</text>`).join('')}<text x="20" y="${300 + series.length * 18}">${escape(answer.analysisId)} · input ${escape(answer.inputSha256)}</text><metadata>${escape(JSON.stringify({ request: answer.settings, environment: answer.environment, validity: answer.data }))}</metadata></g></svg>`
}
