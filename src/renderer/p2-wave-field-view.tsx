import { useEffect, useState } from 'react'
import { useI18n } from './i18n'
import { JsonFold } from './json-fold'
import {
  getThroughFocusFrequencyRange,
  parseFieldAberrations,
  parseFocalField,
  parseThroughFocusImaging,
  splitValidPolylineSegments,
  validFieldAberrationsResult,
  validFocalFieldResult,
  validHandoffResult,
  validImageSimulateResult,
  validThroughFocusResult,
  type CurvePoint,
} from '../shared/p2-wave-field'

export { splitValidPolylineSegments, type CurvePoint }

function renderSegmentedCurve(
  segments: readonly CurvePoint[][],
  keyPrefix: string,
  className: string,
  strokeDasharray?: string,
) {
  return segments.map((seg, si) =>
    seg.length >= 2 ? (
      <polyline
        key={`${keyPrefix}-seg-${si}`}
        points={seg.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}
        fill="none"
        className={className}
        {...(strokeDasharray ? { strokeDasharray } : {})}
      />
    ) : (
      <circle
        key={`${keyPrefix}-pt-${si}`}
        cx={Number(seg[0]!.x.toFixed(2))}
        cy={Number(seg[0]!.y.toFixed(2))}
        r={2.5}
        className={className}
        fill="currentColor"
      />
    ),
  )
}

function heatColor(norm: number): string {
  const t = Math.max(0, Math.min(1, Math.sqrt(norm)))
  const stops: [number, number, number][] = [
    [12, 18, 34],
    [30, 64, 175],
    [14, 165, 233],
    [250, 204, 21],
    [255, 255, 255],
  ]
  const sc = t * (stops.length - 1)
  const idx = Math.min(stops.length - 2, Math.floor(sc))
  const f = sc - idx
  const a = stops[idx]!, b = stops[idx + 1]!
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * f)},${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)})`
}

export function FieldAberrationsResult({ data }: { data: unknown }) {
  const { t } = useI18n()
  const [wlIdx, setWlIdx] = useState(0)

  if (!validFieldAberrationsResult(data)) {
    return <p className="warning">{t('p2.badField')}</p>
  }
  const parsed = parseFieldAberrations(data)
  if (!parsed.rows.length) {
    return <p className="source-note">{t('p2.emptyField')}</p>
  }
  const wl = parsed.wavelengthsNm[Math.min(wlIdx, parsed.wavelengthsNm.length - 1)]!
  const rows = parsed.rows.filter(r => r.wavelengthNm === wl)
  const maxAng = Math.max(1, ...rows.map(r => r.fieldAngleDeg))
  const fcVals = rows.flatMap(r => [r.tangentialFocusMm, r.sagittalFocusMm]).filter((v): v is number => v !== null)
  const maxFc = Math.max(0.05, ...fcVals.map(Math.abs)) * 1.15
  const distVals = rows.map(r => r.distortionPct).filter((v): v is number => v !== null)
  const maxDist = Math.max(0.2, ...distVals.map(Math.abs)) * 1.15

  const W = 350, H = 230, pad = 40, xMid = W / 2
  const sy = (deg: number) => H - pad - (deg / maxAng) * (H - 2 * pad)
  const sxFc = (mm: number) => xMid + (mm / maxFc) * ((W - 2 * pad) / 2)
  const sxDist = (pct: number) => xMid + (pct / maxDist) * ((W - 2 * pad) / 2)

  const tanSegs = splitValidPolylineSegments(rows, r =>
    r.tangentialFocusMm !== null ? { x: sxFc(r.tangentialFocusMm), y: sy(r.fieldAngleDeg) } : null,
  )
  const sagSegs = splitValidPolylineSegments(rows, r =>
    r.sagittalFocusMm !== null ? { x: sxFc(r.sagittalFocusMm), y: sy(r.fieldAngleDeg) } : null,
  )
  const distSegs = splitValidPolylineSegments(rows, r =>
    r.distortionPct !== null ? { x: sxDist(r.distortionPct), y: sy(r.fieldAngleDeg) } : null,
  )

  return (
    <div className="field-aberrations-view">
      {parsed.wavelengthsNm.length > 1 && (
        <div className="plot-controls">
          <label>
            {t('sensor.wavelength')}{' '}
            <select value={wlIdx} onChange={e => setWlIdx(Number(e.target.value))}>
              {parsed.wavelengthsNm.map((w, idx) => (
                <option key={w} value={idx}>{`${w} nm`}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      <div className="wave-charts-grid">
        <div className="wave-chart-card">
          <h4>{t('p2.fieldCurvatureTitle')}</h4>
          <svg className="optics-chart-svg field-curvature-svg" viewBox={`0 0 ${W} ${H}`} aria-label={t('p2.fieldCurvatureTitle')}>
            <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} stroke="currentColor" strokeOpacity={0.45} />
            <line x1={xMid} y1={pad} x2={xMid} y2={H - pad} stroke="currentColor" strokeOpacity={0.4} strokeDasharray="3 3" />
            {renderSegmentedCurve(tanSegs, 'fc-tan', 'wave-curve-tan')}
            {renderSegmentedCurve(sagSegs, 'fc-sag', 'wave-curve-sag', '5 3')}
            <text x={W / 2} y={H - 10} textAnchor="middle" fontSize={9.5} fill="currentColor">
              {`Δz ∈ [-${maxFc.toFixed(3)}, +${maxFc.toFixed(3)}] mm (Solid: T · Dashed: S)`}
            </text>
          </svg>
        </div>
        <div className="wave-chart-card">
          <h4>{t('p2.fieldDistortionTitle')}</h4>
          <svg className="optics-chart-svg field-distortion-svg" viewBox={`0 0 ${W} ${H}`} aria-label={t('p2.fieldDistortionTitle')}>
            <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} stroke="currentColor" strokeOpacity={0.45} />
            <line x1={xMid} y1={pad} x2={xMid} y2={H - pad} stroke="currentColor" strokeOpacity={0.4} strokeDasharray="3 3" />
            {renderSegmentedCurve(distSegs, 'fc-dist', 'wave-curve-geom')}
            <text x={W / 2} y={H - 10} textAnchor="middle" fontSize={9.5} fill="currentColor">
              {`Distortion ∈ [-${maxDist.toFixed(2)}%, +${maxDist.toFixed(2)}%]`}
            </text>
          </svg>
        </div>
      </div>
      <table className="science-table">
        <thead>
          <tr>
            <th>{t('ca.colField')}</th>
            <th>{t('p2.colAngleHeight')}</th>
            <th>ZT (mm)</th>
            <th>ZS (mm)</th>
            <th>ΔZ Astig (mm)</th>
            <th>Distortion (%)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.pathId}>
              <td><code>{r.pathId}</code></td>
              <td>{`${r.fieldAngleDeg.toFixed(2)}° / ${r.imageHeightMm.toFixed(3)} mm`}</td>
              <td>{r.tangentialFocusMm !== null ? r.tangentialFocusMm.toFixed(4) : (r.tangentialReason ?? '—')}</td>
              <td>{r.sagittalFocusMm !== null ? r.sagittalFocusMm.toFixed(4) : (r.sagittalReason ?? '—')}</td>
              <td>{r.astigmatismMm !== null ? r.astigmatismMm.toFixed(4) : '—'}</td>
              <td>{r.distortionPct !== null ? `${r.distortionPct.toFixed(3)}%` : (r.distortionReason ?? '—')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ThroughFocusResult({ data }: { data: unknown }) {
  const { t } = useI18n()
  const freqRange = validThroughFocusResult(data) ? getThroughFocusFrequencyRange(data) : null
  const minFreq = freqRange ? freqRange[0] : 0
  const maxFreq = freqRange ? freqRange[1] : 500
  const [freq, setFreq] = useState(() => {
    if (!freqRange) return 30
    return 30 >= freqRange[0] && 30 <= freqRange[1] ? 30 : freqRange[1]
  })

  useEffect(() => {
    if (!freqRange) return
    setFreq(prev => (prev >= freqRange[0] && prev <= freqRange[1] ? prev : (30 >= freqRange[0] && 30 <= freqRange[1] ? 30 : freqRange[1])))
  }, [freqRange?.[0], freqRange?.[1]])

  if (!validThroughFocusResult(data)) {
    return <p className="warning">{t('p2.badThroughFocus')}</p>
  }
  const paths = parseThroughFocusImaging(data, freq)
  if (!paths.length) {
    return <p className="source-note">{t('p2.emptyThroughFocus')}</p>
  }
  const isOutOfRange = freqRange !== null && (freq < freqRange[0] || freq > freqRange[1])

  const allZ = paths.flatMap(p => p.points.map(pt => pt.focusOffsetMm))
  const minZ = Math.min(-0.1, ...allZ), maxZ = Math.max(0.1, ...allZ)
  const zSpan = Math.max(1e-6, maxZ - minZ)
  const W = 720, H = 240, padL = 52, padR = 24, padT = 24, padB = 40
  const sx = (z: number) => padL + ((z - minZ) / zSpan) * (W - padL - padR)
  const sy = (v: number) => H - padB - Math.max(0, Math.min(1.02, v)) * (H - padT - padB)
  const strokeClasses = ['wave-curve-tan', 'wave-curve-sag', 'wave-curve-geom', 'wave-curve-difflimit']

  return (
    <div className="through-focus-view">
      <div className="plot-controls">
        <label>
          {t('tolerance.mtfFreq')}{' '}
          <input
            type="number"
            min={minFreq}
            max={maxFreq}
            step={5}
            value={freq}
            onChange={e => {
              const next = Number(e.target.value)
              if (Number.isFinite(next)) setFreq(Math.max(minFreq, Math.min(maxFreq, next)))
            }}
          />
        </label>
        {freqRange && (
          <span className="source-note">
            {`[${freqRange[0]}..${freqRange[1]} cycles/mm]`}
          </span>
        )}
        {isOutOfRange && (
          <span className="warning" role="alert">
            {`Frequency ${freq} cycles/mm is outside computed range [${freqRange[0]}..${freqRange[1]} cycles/mm].`}
          </span>
        )}
        {!isOutOfRange && paths[0]?.bestFocusOffsetMm !== null && paths[0]?.bestFocusOffsetMm !== undefined && (
          <span className="spec-pill">
            {`Best focus Δz = ${paths[0].bestFocusOffsetMm.toFixed(4)} mm (peak ${(paths[0].peakMtf ?? 0).toFixed(3)})`}
          </span>
        )}
      </div>

      <svg className="optics-chart-svg through-focus-svg" viewBox={`0 0 ${W} ${H}`} aria-label={t('p2.throughFocusTitle')}>
        <path d={`M${padL} ${padT}V${H - padB}H${W - padR}`} fill="none" stroke="currentColor" strokeOpacity={0.45} />
        <line x1={sx(0)} y1={padT} x2={sx(0)} y2={H - padB} className="prototype-datum-line" />
        {paths.map((p, idx) => {
          const cls = strokeClasses[idx % strokeClasses.length]!
          const tSegs = splitValidPolylineSegments(p.points, pt =>
            pt.mtfTangential !== null ? { x: sx(pt.focusOffsetMm), y: sy(pt.mtfTangential) } : null,
          )
          const sSegs = splitValidPolylineSegments(p.points, pt =>
            pt.mtfSagittal !== null ? { x: sx(pt.focusOffsetMm), y: sy(pt.mtfSagittal) } : null,
          )
          return (
            <g key={p.pathId}>
              {renderSegmentedCurve(tSegs, `${p.pathId}-t`, cls)}
              {renderSegmentedCurve(sSegs, `${p.pathId}-s`, cls, '5 3')}
            </g>
          )
        })}
        <text x={padL - 6} y={padT + 8} textAnchor="end" fontSize={9.5} fill="currentColor">1.0</text>
        <text x={padL - 6} y={H - padB} textAnchor="end" fontSize={9.5} fill="currentColor">0</text>
        <text x={(padL + W - padR) / 2} y={H - 10} textAnchor="middle" fontSize={10} fill="currentColor">
          {`Focus Offset Δz (${minZ.toFixed(3)} .. ${maxZ.toFixed(3)} mm) @ ${freq} cycles/mm`}
        </text>
      </svg>
    </div>
  )
}

export function FocalFieldResult({ data }: { data: unknown }) {
  const { t } = useI18n()
  if (!validFocalFieldResult(data)) {
    return <p className="warning">{t('p2.badFocalField')}</p>
  }
  const pf = parseFocalField(data)

  const renderGridCard = (title: string, g: { grid: number[][]; maxVal: number }, axisCaption: string) => {
    const ny = g.grid.length
    const nx = g.grid[0]?.length ?? 1
    const cellW = 192 / nx
    const cellH = 192 / ny
    return (
      <div className="wave-chart-card">
        <h4>{title}</h4>
        <svg className="optics-chart-svg focal-field-svg" viewBox="0 0 240 240" aria-label={title}>
          {g.grid.map((row, ri) =>
            row.map((val, ci) => (
              <rect
                key={`${ri}-${ci}`}
                x={24 + ci * cellW}
                y={16 + ri * cellH}
                width={cellW + 0.35}
                height={cellH + 0.35}
                fill={heatColor(g.maxVal > 0 ? val / g.maxVal : 0)}
              />
            )),
          )}
          <rect x={24} y={16} width={192} height={192} fill="none" stroke="currentColor" strokeOpacity={0.35} />
          <text x={120} y={226} textAnchor="middle" fontSize={9.5} fill="currentColor">{axisCaption}</text>
        </svg>
      </div>
    )
  }

  return (
    <div className="focal-field-view">
      <div className="tolerance-kpi-strip">
        <div className="tolerance-kpi-card">
          <span className="eyebrow">Vector Strehl &amp; Longitudinal Share</span>
          <strong>{pf.strehlRatio !== null ? pf.strehlRatio.toFixed(4) : '—'}</strong>
          <small>
            {pf.longitudinalFraction !== null
              ? `|Ez|² / |E|² = ${(pf.longitudinalFraction * 100).toFixed(2)}%`
              : '—'}
          </small>
        </div>
        <div className="tolerance-kpi-card">
          <span className="eyebrow">Focal FWHM (X / Y / Z)</span>
          <strong>
            {pf.fwhmXUm !== null && pf.fwhmYUm !== null
              ? `${pf.fwhmXUm.toFixed(3)} × ${pf.fwhmYUm.toFixed(3)} µm`
              : '—'}
          </strong>
          <small>{pf.fwhmZUm !== null ? `Axial FWHM Z = ${pf.fwhmZUm.toFixed(3)} µm` : '—'}</small>
        </div>
        <div className="tolerance-kpi-card">
          <span className="eyebrow">Energy Balance</span>
          <strong>{pf.encircledR80Um !== null ? `D80 ${(2 * pf.encircledR80Um).toFixed(3)} µm` : '—'}</strong>
          <small>{pf.energyResidual !== null ? `Parseval residual ${pf.energyResidual.toExponential(2)}` : '—'}</small>
        </div>
      </div>

      <div className="wave-charts-grid">
        {pf.xyGrid &&
          renderGridCard(
            t('p2.focalXyTitle'),
            pf.xyGrid,
            `X [${pf.xyGrid.spanXUm[0].toFixed(1)}, ${pf.xyGrid.spanXUm[1].toFixed(1)}] × Y [${pf.xyGrid.spanYUm[0].toFixed(1)}, ${pf.xyGrid.spanYUm[1].toFixed(1)}] µm`,
          )}
        {pf.xzGrid &&
          renderGridCard(
            t('p2.focalXzTitle'),
            pf.xzGrid,
            `X [${pf.xzGrid.spanXUm[0].toFixed(1)}, ${pf.xzGrid.spanXUm[1].toFixed(1)}] × Z [${pf.xzGrid.spanZUm[0].toFixed(1)}, ${pf.xzGrid.spanZUm[1].toFixed(1)}] µm`,
          )}
      </div>
    </div>
  )
}

export function ImageSimulateResult({ data }: { data: unknown }) {
  const { t } = useI18n()
  if (!validImageSimulateResult(data)) {
    return <p className="warning">{t('p2.badImageSim')}</p>
  }
  const d = data as any
  const geom = d.manifest?.geometry ?? {}
  return (
    <div className="image-simulate-view">
      <div className="wave-charts-grid">
        <div className="wave-chart-card">
          <h4>{t('p2.imageSimInputTitle')}</h4>
          <img
            src={d.inputPngDataUrl}
            alt={t('p2.imageSimInputTitle')}
            className="image-sim-preview-img"
          />
          <small className="source-note">
            {`Preset: ${String(d.preset ?? 'siemens_star')} · FOV ${(geom.field_extent_xy_deg ?? []).join('° × ')}°`}
          </small>
        </div>
        <div className="wave-chart-card">
          <h4>{t('p2.imageSimOutputTitle')}</h4>
          <img
            src={d.previewPngDataUrl}
            alt={t('p2.imageSimOutputTitle')}
            className="image-sim-preview-img"
          />
          <small className="source-note">
            {`Detector ${(geom.detector_shape_vu ?? []).join('×')} px · pitch ${geom.pixel_pitch_mm ?? '—'} mm · launch ${geom.launch_grid ?? '—'}×${geom.launch_grid ?? '—'}`}
          </small>
        </div>
      </div>
    </div>
  )
}

export function BeamHandoffResult({ data }: { data: unknown }) {
  const { t } = useI18n()
  if (!validHandoffResult(data)) {
    return <p className="warning">{t('p2.badHandoff')}</p>
  }
  return (
    <div className="beam-handoff-view">
      <p className="source-note">{t('p2.handoffHelp')}</p>
      <JsonFold label={t('p2.handoffJsonLabel')} value={data} />
    </div>
  )
}
