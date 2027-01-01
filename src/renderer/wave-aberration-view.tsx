import { useState } from 'react'
import { useI18n } from './i18n'
import {
  parseDiffractionImaging,
  parseGhostPaths,
  parseRayFans,
  splitContiguousFanSegments,
  validDiffractionImagingResult,
  validGhostPathsResult,
  validRayFansResult,
  type FanSamplePoint,
} from '../shared/wave-aberration'

function fmt(v: number | null | undefined, digits = 4): string {
  return typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)).toString() : '—'
}

function psfColor(norm: number): string {
  const t = Math.max(0, Math.min(1, Math.sqrt(norm))) // sqrt gamma boost reveals Airy diffraction rings cleanly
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

export function DiffractionImagingResult({ data }: { data: unknown }) {
  const { t } = useI18n()
  const [selectedIdx, setSelectedIdx] = useState(0)

  if (!validDiffractionImagingResult(data)) {
    return <p className="warning">{t('wave.badImaging')}</p>
  }
  const fields = parseDiffractionImaging(data)
  if (!fields.length) {
    return <p className="source-note">{t('wave.emptyImaging')}</p>
  }
  const f = fields[Math.min(selectedIdx, fields.length - 1)]!

  const maxFreq = Math.max(1, ...(f.frequenciesCycPerMm.length ? f.frequenciesCycPerMm : [100]))
  const mtfW = 360, mtfH = 220, padL = 44, padR = 16, padT = 22, padB = 34
  const mx = (freq: number) => padL + (freq / maxFreq) * (mtfW - padL - padR)
  const my = (v: number) => mtfH - padB - Math.max(0, Math.min(1.02, v)) * (mtfH - padT - padB)

  const renderCurve = (ys: number[] | null, cls: string, dash?: string) => {
    if (!ys || ys.length !== f.frequenciesCycPerMm.length) return null
    const pts = f.frequenciesCycPerMm.map((fr, i) => `${mx(fr).toFixed(2)},${my(ys[i]!).toFixed(2)}`).join(' ')
    return <polyline points={pts} fill="none" className={cls} strokeDasharray={dash} />
  }

  return (
    <div className="diffraction-imaging-view">
      {fields.length > 1 && (
        <div className="plot-controls">
          <label>
            {t('science.path')}{' '}
            <select value={selectedIdx} onChange={e => setSelectedIdx(Number(e.target.value))}>
              {fields.map((item, idx) => (
                <option key={item.pathId} value={idx}>
                  {`${item.pathId}${item.wavelengthNm ? ` (${item.wavelengthNm} nm)` : ''}`}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      <div className="tolerance-kpi-strip">
        <div className="tolerance-kpi-card">
          <span className="eyebrow">Strehl Ratio</span>
          <strong>{fmt(f.strehlRatio, 4)}</strong>
          <small>{f.imageSpaceNa !== null ? `Image NA ${fmt(f.imageSpaceNa, 4)}` : '—'}</small>
        </div>
        <div className="tolerance-kpi-card">
          <span className="eyebrow">{t('wave.kpiEncircled')}</span>
          <strong>{f.encircledR80Um !== null ? `D80 ${(2 * f.encircledR80Um).toFixed(2)} µm` : '—'}</strong>
          <small>{f.encircledR50Um !== null ? `R50 ${f.encircledR50Um.toFixed(2)} µm · Diff R80 ${fmt(f.diffLimitedR80Um, 2)} µm` : '—'}</small>
        </div>
        <div className="tolerance-kpi-card">
          <span className="eyebrow">{t('wave.kpiWavefront')}</span>
          <strong>{f.opdRmsWaves !== null ? `${f.opdRmsWaves.toFixed(3)} λ RMS` : '—'}</strong>
          <small>{f.opdPvWaves !== null ? `PV ${f.opdPvWaves.toFixed(3)} λ · Spot RMS ${fmt(f.spotRmsUm, 2)} µm` : '—'}</small>
        </div>
      </div>

      <div className="wave-charts-grid">
        {/* 1. 2D Diffraction PSF Heatmap */}
        {f.psf && (
          <div className="wave-chart-card">
            <h4>
              {t('wave.psfTitle')} (±{f.psf.halfWidthUm.toFixed(1)} µm)
            </h4>
            <svg className="optics-chart-svg psf-heatmap-svg" viewBox="0 0 240 240" aria-label={t('wave.psfTitle')}>
              {f.psf.kernel.map((row, ri) => {
                const n = f.psf!.gridSize
                const cell = 192 / n
                return row.map((val, ci) => (
                  <rect
                    key={`${ri}-${ci}`}
                    x={24 + ci * cell}
                    y={16 + ri * cell}
                    width={cell + 0.35}
                    height={cell + 0.35}
                    fill={psfColor(f.psf!.maxVal > 0 ? val / f.psf!.maxVal : 0)}
                  />
                ))
              })}
              <rect x={24} y={16} width={192} height={192} fill="none" stroke="currentColor" strokeOpacity={0.35} />
              <text x={120} y={226} textAnchor="middle" fontSize={10} fill="currentColor">
                {`${f.psf.nativeSamples}×${f.psf.nativeSamples} grid${f.psf.windowLightShare !== null ? ` · share ${(f.psf.windowLightShare * 100).toFixed(1)}%` : ''}`}
              </text>
            </svg>
          </div>
        )}

        {/* 2. Diffraction vs Diffraction-Limited MTF */}
        {f.frequenciesCycPerMm.length >= 2 && (
          <div className="wave-chart-card">
            <h4>{t('wave.diffMtfTitle')}</h4>
            <svg className="optics-chart-svg diff-mtf-svg" viewBox={`0 0 ${mtfW} ${mtfH}`} aria-label={t('wave.diffMtfTitle')}>
              <path d={`M${padL} ${padT}V${mtfH - padB}H${mtfW - padR}`} fill="none" stroke="currentColor" strokeOpacity={0.5} />
              {renderCurve(f.diffLimitedMtfTangential, 'wave-curve-difflimit', '3 3')}
              {renderCurve(f.mtfTangential, 'wave-curve-tan')}
              {renderCurve(f.mtfSagittal, 'wave-curve-sag', '5 3')}
              {renderCurve(f.geomMtfTangential, 'wave-curve-geom', '2 2')}
              <text x={padL - 6} y={padT + 8} textAnchor="end" fontSize={9.5} fill="currentColor">1.0</text>
              <text x={padL - 6} y={mtfH - padB} textAnchor="end" fontSize={9.5} fill="currentColor">0</text>
              <text x={(padL + mtfW - padR) / 2} y={mtfH - 8} textAnchor="middle" fontSize={10} fill="currentColor">
                {`0 – ${maxFreq.toFixed(0)} cycles/mm (Solid: T · Dashed: S · Dotted: Diff. Limit)`}
              </text>
            </svg>
          </div>
        )}

        {/* 3. Encircled Energy Fraction Curve */}
        {f.encircledEnergy && f.encircledEnergy.radiusUm.length >= 2 && (() => {
          const maxR = Math.max(1e-3, ...f.encircledEnergy.radiusUm)
          const ex = (r: number) => padL + (r / maxR) * (mtfW - padL - padR)
          const ey = (fr: number) => mtfH - padB - Math.max(0, Math.min(1.02, fr)) * (mtfH - padT - padB)
          const pts = f.encircledEnergy.radiusUm.map((r, i) => `${ex(r).toFixed(2)},${ey(f.encircledEnergy!.fraction[i]!).toFixed(2)}`).join(' ')
          const dlPts = f.encircledEnergy.diffLimitedFraction
            ? f.encircledEnergy.radiusUm.map((r, i) => `${ex(r).toFixed(2)},${ey(f.encircledEnergy!.diffLimitedFraction![i]!).toFixed(2)}`).join(' ')
            : null
          return (
            <div className="wave-chart-card">
              <h4>{t('wave.encircledTitle')}</h4>
              <svg className="optics-chart-svg encircled-energy-svg" viewBox={`0 0 ${mtfW} ${mtfH}`} aria-label={t('wave.encircledTitle')}>
                <path d={`M${padL} ${padT}V${mtfH - padB}H${mtfW - padR}`} fill="none" stroke="currentColor" strokeOpacity={0.5} />
                <line x1={padL} y1={ey(0.8)} x2={mtfW - padR} y2={ey(0.8)} stroke="currentColor" strokeOpacity={0.22} strokeDasharray="3 3" />
                {dlPts && <polyline points={dlPts} fill="none" className="wave-curve-difflimit" strokeDasharray="3 3" />}
                <polyline points={pts} fill="none" className="wave-curve-tan" />
                <text x={padL - 6} y={ey(0.8) + 3} textAnchor="end" fontSize={9} fill="currentColor">0.8</text>
                <text x={(padL + mtfW - padR) / 2} y={mtfH - 8} textAnchor="middle" fontSize={10} fill="currentColor">
                  {`Radius (0 – ${maxR.toFixed(1)} µm)`}
                </text>
              </svg>
            </div>
          )
        })()}
      </div>

      {f.omittedQualifications.length > 0 && (
        <p className="source-note">
          {t('wave.omittedNote', {
            items: f.omittedQualifications.map(o => `${o.id}: ${o.state}${o.reason ? ` (${o.reason})` : ''}`).join('; '),
          })}
        </p>
      )}
    </div>
  )
}

export function RayFansResult({ data }: { data: unknown }) {
  const { t } = useI18n()
  const [pathIdx, setPathIdx] = useState(0)
  const [metricMode, setMetricMode] = useState<'transverse' | 'opd'>('transverse')

  if (!validRayFansResult(data)) {
    return <p className="warning">{t('wave.badFans')}</p>
  }
  const paths = parseRayFans(data)
  if (!paths.length) {
    return <p className="source-note">{t('wave.emptyFans')}</p>
  }
  const p = paths[Math.min(pathIdx, paths.length - 1)]!
  const rhoMax = Math.max(0.1, p.rhoMax)

  const pickVal = (pt: FanSamplePoint) => (metricMode === 'opd' ? pt.opdWaves : pt.transverseUm)
  const allVals = [...p.tangential, ...p.sagittal].map(pickVal).filter((v): v is number => v !== null && Number.isFinite(v))
  const maxAbs = Math.max(metricMode === 'opd' ? 0.05 : 0.5, ...allVals.map(Math.abs)) * 1.15
  const unit = metricMode === 'opd' ? 'waves (λ)' : 'µm'

  const renderFanBox = (title: string, pts: FanSamplePoint[], colorClass: string) => {
    const W = 350, H = 220, pad = 38, yMid = H / 2, halfH = (H - 2 * pad) / 2
    const sx = (rho: number) => pad + ((rho + rhoMax) / (2 * rhoMax)) * (W - 2 * pad)
    const sy = (val: number) => yMid - (val / maxAbs) * halfH
    const valid = pts.filter(pt => pickVal(pt) !== null)
    const segments = splitContiguousFanSegments(pts, pickVal).filter(seg => seg.length >= 2)
    return (
      <div className="wave-chart-card">
        <h4>{title}</h4>
        <svg className="optics-chart-svg ray-fan-svg" viewBox={`0 0 ${W} ${H}`} aria-label={title}>
          <line x1={pad} y1={yMid} x2={W - pad} y2={yMid} stroke="currentColor" strokeOpacity={0.45} />
          <line x1={W / 2} y1={pad} x2={W / 2} y2={H - pad} stroke="currentColor" strokeOpacity={0.35} strokeDasharray="3 3" />
          {segments.map((seg, sIdx) => (
            <polyline
              key={`seg-${sIdx}`}
              points={seg.map(pt => `${sx(pt.rho).toFixed(2)},${sy(pickVal(pt)!).toFixed(2)}`).join(' ')}
              fill="none"
              className={colorClass}
            />
          ))}
          {valid.map((pt, idx) => (
            <circle
              key={idx}
              cx={sx(pt.rho)}
              cy={sy(pickVal(pt)!)}
              r={pt.sampled ? 2.8 : 2.3}
              className={pt.sampled ? colorClass : 'ray-fan-fitted-dot'}
            >
              <title>{`ρ=${pt.rho.toFixed(3)} · ${pickVal(pt)!.toFixed(4)} ${unit} (${pt.sampled ? 'sampled' : 'Fourier ring fit'})`}</title>
            </circle>
          ))}
          <text x={pad - 4} y={pad + 6} textAnchor="end" fontSize={9} fill="currentColor">{`+${maxAbs.toPrecision(3)}`}</text>
          <text x={pad - 4} y={H - pad} textAnchor="end" fontSize={9} fill="currentColor">{`-${maxAbs.toPrecision(3)}`}</text>
          <text x={W / 2} y={H - 8} textAnchor="middle" fontSize={9.5} fill="currentColor">
            {`Pupil ρ ∈ [-${rhoMax.toFixed(2)}, +${rhoMax.toFixed(2)}] · ${unit}`}
          </text>
        </svg>
      </div>
    )
  }

  return (
    <div className="ray-fans-view">
      <div className="plot-controls">
        {paths.length > 1 && (
          <label>
            {t('science.path')}{' '}
            <select value={pathIdx} onChange={e => setPathIdx(Number(e.target.value))}>
              {paths.map((item, idx) => (
                <option key={item.pathId} value={idx}>
                  {`${item.pathId}${item.wavelengthNm ? ` (${item.wavelengthNm} nm)` : ''}`}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="plot-mode-group" role="group">
          <button type="button" aria-pressed={metricMode === 'transverse'} onClick={() => setMetricMode('transverse')}>
            {t('wave.fanTransverse')}
          </button>
          <button type="button" aria-pressed={metricMode === 'opd'} onClick={() => setMetricMode('opd')}>
            {t('wave.fanOpd')}
          </button>
        </div>
        <span className="spec-pill">
          {`Spot RMS ${fmt(p.spotRmsUm, 2)} µm · OPD RMS ${fmt(p.opdRmsWaves, 3)} λ · Rays ${p.pupilRaysArrived} (vignetted ${p.vignettedRays})`}
        </span>
      </div>

      <div className="wave-charts-grid">
        {renderFanBox(t('wave.tangentialFan'), p.tangential, 'wave-curve-tan')}
        {renderFanBox(t('wave.sagittalFan'), p.sagittal, 'wave-curve-sag')}
      </div>
    </div>
  )
}

export function GhostPathsResult({ data }: { data: unknown }) {
  const { t } = useI18n()
  if (!validGhostPathsResult(data)) {
    return <p className="warning">{t('wave.badGhosts')}</p>
  }
  const parsed = parseGhostPaths(data)
  const W = 740, H = 220, padL = 62, padR = 32, padT = 32, padB = 42
  const validPlot = parsed.ghosts.filter(g => g.focusOffsetMm !== null && (g.irradianceRatio !== null || g.relativePower !== null))
  const offsets = validPlot.map(g => g.focusOffsetMm!)
  const minZ = Math.min(-10, ...(offsets.length ? offsets : [-20]))
  const maxZ = Math.max(10, ...(offsets.length ? offsets : [20]))
  const zSpan = Math.max(1, maxZ - minZ)
  const sx = (z: number) => padL + ((z - minZ) / zSpan) * (W - padL - padR)
  const sy = (lv: number) => padT + ((0 - Math.max(-12, Math.min(0, lv))) / 12) * (H - padT - padB)

  return (
    <div className="ghost-paths-view">
      <div className="tolerance-kpi-strip">
        <div className="tolerance-kpi-card">
          <span className="eyebrow">{t('wave.ghostCount')}</span>
          <strong>{parsed.ghosts.filter(g => g.reachesImagePlane).length} / {parsed.ghosts.length}</strong>
          <small>{parsed.complete ? '2-bounce complete' : parsed.executionOutcome}</small>
        </div>
        <div className="tolerance-kpi-card">
          <span className="eyebrow">{t('wave.primaryShare')}</span>
          <strong>{parsed.primaryPowerShare !== null ? `${(parsed.primaryPowerShare * 100).toFixed(2)}%` : '—'}</strong>
          <small>{parsed.primarySpotRmsUm !== null ? `Primary Spot RMS ${parsed.primarySpotRmsUm.toFixed(2)} µm` : '—'}</small>
        </div>
        <div className="tolerance-kpi-card">
          <span className="eyebrow">{t('wave.worstGhost')}</span>
          <strong>
            {parsed.ghosts[0]?.bounceSurfaces.join(' → ') ?? '—'}
          </strong>
          <small>
            {parsed.ghosts[0]?.focusOffsetMm !== null && parsed.ghosts[0]?.focusOffsetMm !== undefined
              ? `Δz = ${parsed.ghosts[0].focusOffsetMm.toFixed(2)} mm`
              : '—'}
          </small>
        </div>
      </div>

      {validPlot.length > 0 && (
        <svg className="optics-chart-svg ghost-hazard-svg" viewBox={`0 0 ${W} ${H}`} aria-label={t('wave.ghostMapTitle')}>
          <path d={`M${padL} ${padT}V${H - padB}H${W - padR}`} fill="none" stroke="currentColor" strokeOpacity={0.45} />
          <line x1={sx(0)} y1={padT} x2={sx(0)} y2={H - padB} className="prototype-datum-line" />
          <text x={sx(0)} y={padT - 8} textAnchor="middle" fontSize={10} fill="currentColor">Sensor Z = 0 mm</text>
          {validPlot.map(g => {
            const metric = Math.max(1e-12, g.irradianceRatio ?? g.relativePower ?? 1e-12)
            const lv = Math.log10(metric)
            const near = Math.abs(g.focusOffsetMm!) < 5
            return (
              <circle
                key={g.ghostPathId}
                cx={sx(g.focusOffsetMm!)}
                cy={sy(lv)}
                r={near ? 5 : 3.8}
                className={near ? 'ghost-dot-hazard' : 'ghost-dot-normal'}
              >
                <title>{`${g.bounceSurfaces.join(' → ')} · Δz=${g.focusOffsetMm!.toFixed(2)} mm · ratio=${metric.toExponential(2)}`}</title>
              </circle>
            )
          })}
          <text x={padL - 6} y={padT + 8} textAnchor="end" fontSize={9} fill="currentColor">10⁰</text>
          <text x={padL - 6} y={H - padB} textAnchor="end" fontSize={9} fill="currentColor">10⁻¹²</text>
          <text x={(padL + W - padR) / 2} y={H - 10} textAnchor="middle" fontSize={10} fill="currentColor">
            {t('wave.ghostMapAxis')}
          </text>
        </svg>
      )}

      {parsed.ghosts.length > 0 && (
        <table className="science-table">
          <thead>
            <tr>
              <th>{t('wave.colGhostPair')}</th>
              <th>{t('wave.colFocusOffset')}</th>
              <th>{t('wave.colGhostRms')}</th>
              <th>{t('wave.colRelPower')}</th>
              <th>{t('wave.colIrradRatio')}</th>
            </tr>
          </thead>
          <tbody>
            {parsed.ghosts.slice(0, 24).map(g => (
              <tr key={`${g.sourcePathId}-${g.ghostPathId}`}>
                <td><code>{g.bounceSurfaces.join(' → ') || g.ghostPathId}</code></td>
                <td>{g.focusOffsetMm !== null ? `${g.focusOffsetMm.toFixed(2)} mm` : '—'}</td>
                <td>{g.spotRmsRadiusUm !== null ? `${g.spotRmsRadiusUm.toFixed(1)} µm` : '—'}</td>
                <td>{g.relativePower !== null ? g.relativePower.toExponential(2) : '—'}</td>
                <td>{g.irradianceRatio !== null ? g.irradianceRatio.toExponential(2) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {parsed.notFollowed.length > 0 && (
        <p className="source-note">
          {t('wave.ghostCompleteness', { items: parsed.notFollowed.join('; ') })}
        </p>
      )}
    </div>
  )
}
