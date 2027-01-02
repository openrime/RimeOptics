import { useI18n } from './i18n'
import { validChromaticResult } from '../shared/science-shapes'
import { chromaticSeries, type NativeData } from '../shared/sensor'
import type { ChromaticRequest } from '../main/science'

export const defaultChromatic: ChromaticRequest = {
  wavelengths_nm: [450, 486.13, 532, 587.56, 656.27],
  reference_wavelength_nm: 587.56,
  fields: [
    { field_id: 'axis', angle_deg: 0, azimuth_deg: 0 },
    { field_id: 'f2.5', angle_deg: 2.5, azimuth_deg: 0 },
    { field_id: 'f5', angle_deg: 5, azimuth_deg: 0 },
    { field_id: 'f7.5', angle_deg: 7.5, azimuth_deg: 0 },
    { field_id: 'f10', angle_deg: 10, azimuth_deg: 0 },
  ],
}

export function wavelengthStrokeColor(wlNm: number, idx = 0): string {
  if (wlNm < 470) return '#6d28d9'
  if (wlNm < 505) return '#1d74c6'
  if (wlNm < 565) return '#1c8d58'
  if (wlNm < 615) return '#c2780e'
  if (wlNm <= 720) return '#c83333'
  const fallback = ['#8b5cf6', '#0ea5e9', '#10b981', '#d97706', '#ef4444']
  return fallback[idx % fallback.length]
}

export function ChromaticEditor({ value, onChange }: { value: ChromaticRequest; onChange: (v: ChromaticRequest) => void }) {
  const { t } = useI18n()
  const set = (patch: Partial<ChromaticRequest>) => onChange({ ...value, ...patch })

  return (
    <fieldset>
      <legend>{t('ca.title')}</legend>
      <p>{t('ca.help')}</p>
      <div className="preset-bar">
        <button type="button" className="chip" onClick={() => set({ wavelengths_nm: [486.13, 587.56, 656.27], reference_wavelength_nm: 587.56 })}>{t('ca.presetFdc')}</button>
        <button type="button" className="chip" onClick={() => set({ wavelengths_nm: [450, 486.13, 532, 587.56, 656.27], reference_wavelength_nm: 587.56 })}>{t('ca.presetVis5')}</button>
        <button type="button" className="chip" onClick={() => set({ wavelengths_nm: [780, 850, 940, 1064], reference_wavelength_nm: 850 })}>{t('ca.presetNir')}</button>
      </div>
      <div className="fieldset-grid">
        <label>
          {t('ca.wavelengths')}
          <input
            aria-label={t('ca.wavelengths')}
            key={JSON.stringify(value.wavelengths_nm) + 'ca-wl'}
            defaultValue={value.wavelengths_nm.join(', ')}
            onBlur={e => {
              const parsed = e.target.value.split(',').map(x => Number(x.trim())).filter(Number.isFinite)
              if (parsed.length >= 2) set({ wavelengths_nm: parsed })
            }}
          />
        </label>
        <label>
          {t('ca.reference')}
          <input
            aria-label={t('ca.reference')}
            type="number"
            step="any"
            value={value.reference_wavelength_nm}
            onChange={e => set({ reference_wavelength_nm: Number(e.target.value) })}
          />
        </label>
      </div>
      <table>
        <caption>{t('sensor.fields')}</caption>
        <thead>
          <tr>
            <th>{t('sensor.identity')}</th>
            <th>{t('sensor.angle')}</th>
            <th>{t('sensor.azimuth')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {value.fields.map((f, i) => (
            <tr key={i}>
              {(['field_id', 'angle_deg', 'azimuth_deg'] as const).map(k => (
                <td key={k}>
                  <input
                    aria-label={t('sensor.fieldLabel', { index: i + 1, field: k })}
                    type={k === 'field_id' ? 'text' : 'number'}
                    value={f[k]}
                    onChange={e => set({ fields: value.fields.map((x, j) => i === j ? { ...x, [k]: k === 'field_id' ? e.target.value : Number(e.target.value) } : x) })}
                  />
                </td>
              ))}
              <td>
                <button type="button" disabled={value.fields.length === 1} onClick={() => set({ fields: value.fields.filter((_, j) => j !== i) })}>{t('sensor.removeField')}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" disabled={value.fields.length >= 16} onClick={() => set({ fields: [...value.fields, { field_id: `field-${value.fields.length + 1}`, angle_deg: 5, azimuth_deg: 0 }] })}>{t('sensor.addField')}</button>
      <label className="checkbox-inline">
        <input
          type="checkbox"
          checked={value.coaxial_tolerance !== undefined}
          onChange={e => {
            if (e.target.checked) {
              set({ coaxial_tolerance: { lateral_mm: 0.5, tilt_rad: 0.02 } })
            } else {
              const { coaxial_tolerance: _, ...rest } = value
              onChange(rest)
            }
          }}
        />
        <span>{t('ca.relaxCoaxial')}</span>
      </label>
      {value.coaxial_tolerance !== undefined && (
        <div className="fieldset-grid">
          <label>
            {t('ca.coaxialLateralMm')}
            <input
              aria-label={t('ca.coaxialLateralMm')}
              type="number"
              step="0.01"
              min="0.000001"
              max="10"
              value={value.coaxial_tolerance.lateral_mm}
              onChange={e => set({ coaxial_tolerance: { ...value.coaxial_tolerance!, lateral_mm: Number(e.target.value) } })}
            />
          </label>
          <label>
            {t('ca.coaxialTiltRad')}
            <input
              aria-label={t('ca.coaxialTiltRad')}
              type="number"
              step="0.001"
              min="0.000001"
              max="0.2"
              value={value.coaxial_tolerance.tilt_rad}
              onChange={e => set({ coaxial_tolerance: { ...value.coaxial_tolerance!, tilt_rad: Number(e.target.value) } })}
            />
          </label>
        </div>
      )}
    </fieldset>
  )
}

export function ChromaticResult({ data }: { data: NativeData }) {
  const { t } = useI18n()
  if (!validChromaticResult(data)) return <p className="warning">{t('ca.badData')}</p>

  const parsed = chromaticSeries(data)
  const trainText = Array.isArray(data.train_components) && data.train_components.length > 0 ? data.train_components.join(' → ') : t('common.unavailable')

  // Longitudinal CA layout
  const validLong = parsed.longitudinalPoints.filter(p => p.shiftUm !== null && Number.isFinite(p.shiftUm))
  const wls = parsed.longitudinalPoints.map(p => p.wavelengthNm)
  const minWl = wls.length ? Math.min(...wls) : 450
  const maxWl = wls.length ? Math.max(...wls) : 660
  const wlSpan = Math.max(1, maxWl - minWl)
  const longMaxAbs = Math.max(1, ...validLong.map(p => Math.abs(p.shiftUm!))) * 1.15
  const longX = (wl: number) => 68 + ((wl - minWl) / wlSpan) * 600
  const longY = (um: number) => 125 - (um / longMaxAbs) * 85
  const longCoords = parsed.longitudinalPoints.map(p => p.shiftUm !== null ? [longX(p.wavelengthNm), longY(p.shiftUm)] as const : null)

  // Lateral CA layout
  const allLatPoints = parsed.lateralCurves.flatMap(c => c.points)
  const validLat = allLatPoints.filter(p => p.radialShiftUm !== null && Number.isFinite(p.radialShiftUm))
  const xDegs = allLatPoints.map(p => p.xDeg)
  const minDeg = xDegs.length ? Math.min(0, ...xDegs) : 0
  const maxDeg = xDegs.length ? Math.max(1, ...xDegs) : 10
  const degSpan = Math.max(1e-3, maxDeg - minDeg)
  const latMaxAbs = Math.max(0.5, ...validLat.map(p => Math.abs(p.radialShiftUm!))) * 1.15
  const latX = (deg: number) => 68 + ((deg - minDeg) / degSpan) * 600
  const latY = (um: number) => 125 - (um / latMaxAbs) * 85

  const dashStyles = [undefined, '6 3', '3 3', '8 3 2 3', '4 2']
  const multiAzimuth = parsed.lateralCurves.some(c => c.azimuthDeg !== null)
  const legendCols = multiAzimuth ? 4 : 5
  const legendColWidth = multiAzimuth ? 160 : 122
  const legendRows = Math.max(1, Math.ceil(parsed.lateralCurves.length / legendCols))
  const latSvgHeight = 249 + legendRows * 16
  const approxCoaxial = parsed.coaxialTolerance !== null || parsed.longitudinalStatus === 'APPROXIMATE_COAXIAL'

  return (
    <div className="chromatic-results">
      <div className="ca-metrics-strip">
        <div className="ca-metric-card">
          <span>{t('ca.summaryRef')}</span>
          <strong>{parsed.referenceWavelengthNm} nm</strong>
        </div>
        <div className="ca-metric-card">
          <span>{t('ca.summaryAxialSpan')}</span>
          <strong>{parsed.axialSpanUm !== null ? `${parsed.axialSpanUm.toFixed(2)} µm${approxCoaxial ? ' (APPROX)' : ''}` : t('common.unavailable')}</strong>
        </div>
        <div className="ca-metric-card">
          <span>{t('ca.summaryMaxLateral')}</span>
          <strong>{parsed.maxLateralUm !== null ? `${parsed.maxLateralUm.toFixed(2)} µm` : t('common.unavailable')}</strong>
        </div>
        <div className="ca-metric-card">
          <span>{t('ca.summaryTrain')}</span>
          <strong>{trainText}</strong>
        </div>
      </div>

      <section className="chart-block">
        <h3>{t('ca.longTitle')}</h3>
        {approxCoaxial && (
          <p className="warning">
            {t('ca.approxCoaxialWarning', {
              lateral: parsed.coaxialTolerance?.lateral_mm ?? '?',
              tilt: parsed.coaxialTolerance?.tilt_rad ?? '?',
            })}
          </p>
        )}
        {validLong.length > 0 ? (
          <>
            <svg className="ca-longitudinal-plot optics-chart-svg" viewBox="0 0 720 245" aria-label={t('ca.longAria')}>
              <path d="M68 35V212H680" stroke="currentColor" fill="none" />
              <line x1="68" y1={longY(0)} x2="680" y2={longY(0)} stroke="currentColor" strokeOpacity="0.38" strokeDasharray="4 3" />
              {parsed.referenceWavelengthNm >= minWl && parsed.referenceWavelengthNm <= maxWl && (
                <line x1={longX(parsed.referenceWavelengthNm)} y1="35" x2={longX(parsed.referenceWavelengthNm)} y2="212" stroke="currentColor" strokeOpacity="0.28" strokeDasharray="3 3" />
              )}
              <text x="60" y="42" textAnchor="end">+{longMaxAbs.toFixed(1)}</text>
              <text x="60" y={longY(0) + 4} textAnchor="end">0</text>
              <text x="60" y="212" textAnchor="end">−{longMaxAbs.toFixed(1)}</text>
              <text x="14" y="24">{t('ca.longAxisY')}</text>
              {[0, 0.25, 0.5, 0.75, 1].map(frac => (
                <text key={frac} x={68 + frac * 600} y="228" textAnchor="middle">{(minWl + frac * wlSpan).toFixed(1)}</text>
              ))}
              <text x="368" y="242" textAnchor="middle">{t('ca.longAxisX')}</text>
              {longCoords.map((pt, i) => {
                if (!pt) return null
                const prev = i > 0 ? longCoords[i - 1] : null
                const sample = parsed.longitudinalPoints[i]
                const color = wavelengthStrokeColor(sample.wavelengthNm, i)
                return (
                  <g key={sample.wavelengthNm}>
                    {prev && <line x1={prev[0]} y1={prev[1]} x2={pt[0]} y2={pt[1]} stroke="#2563eb" strokeWidth="1.8" />}
                    <circle cx={pt[0]} cy={pt[1]} r="4.2" fill={color} stroke="var(--panel)" strokeWidth="1.2">
                      <title>{`${sample.wavelengthNm} nm · Δz = ${sample.shiftUm!.toFixed(3)} µm · BFL = ${sample.bflMm?.toFixed(4) ?? '?'} mm`}</title>
                    </circle>
                  </g>
                )
              })}
            </svg>
            <p className="source-note">{t('ca.longHelp')}</p>
          </>
        ) : (
          <p className="warning">{t('ca.longUnavailable', { reason: parsed.longitudinalReason ?? parsed.longitudinalStatus })}</p>
        )}
      </section>

      <section className="chart-block">
        <h3>{t('ca.latTitle')}</h3>
        {validLat.length > 0 ? (
          <>
            <svg className="ca-lateral-plot optics-chart-svg" viewBox={`0 0 720 ${latSvgHeight}`} aria-label={t('ca.latAria')}>
              <path d="M68 35V212H680" stroke="currentColor" fill="none" />
              <line x1="68" y1={latY(0)} x2="680" y2={latY(0)} stroke="currentColor" strokeOpacity="0.38" strokeDasharray="4 3" />
              {minDeg < 0 && maxDeg > 0 && (
                <line x1={latX(0)} y1="35" x2={latX(0)} y2="212" stroke="currentColor" strokeOpacity="0.22" strokeDasharray="3 3" />
              )}
              <text x="60" y="42" textAnchor="end">+{latMaxAbs.toFixed(1)}</text>
              <text x="60" y={latY(0) + 4} textAnchor="end">0</text>
              <text x="60" y="212" textAnchor="end">−{latMaxAbs.toFixed(1)}</text>
              <text x="14" y="24">{t('ca.latAxisY')}</text>
              {[0, 0.25, 0.5, 0.75, 1].map(frac => (
                <text key={frac} x={68 + frac * 600} y="228" textAnchor="middle">{(minDeg + frac * degSpan).toFixed(1)}°</text>
              ))}
              <text x="368" y="244" textAnchor="middle">{t('ca.latAxisX')}</text>
              {parsed.lateralCurves.map((curve, cIdx) => {
                const color = wavelengthStrokeColor(curve.wavelengthNm, cIdx)
                const coords = curve.points.map(p => p.radialShiftUm !== null ? [latX(p.xDeg), latY(p.radialShiftUm)] as const : null)
                const dash = curve.isReference ? '2 3' : dashStyles[(multiAzimuth ? curve.azimuthIndex : cIdx) % dashStyles.length]
                const legX = 56 + (cIdx % legendCols) * legendColWidth
                const legY = 260 + Math.floor(cIdx / legendCols) * 16
                return (
                  <g key={curve.key} stroke={color} fill={color}>
                    {coords.map((pt, j) => {
                      if (!pt) return null
                      const prev = j > 0 ? coords[j - 1] : null
                      const p = curve.points[j]
                      return (
                        <g key={`${curve.key}/${p.fieldId}`}>
                          {prev && <line x1={prev[0]} y1={prev[1]} x2={pt[0]} y2={pt[1]} strokeWidth={curve.isReference ? 1.1 : 1.75} strokeDasharray={dash} />}
                          <circle cx={pt[0]} cy={pt[1]} r={curve.isReference ? 2.6 : 3.5}>
                            <title>{`${curve.label} · ${p.fieldId} (${p.angleDeg}°, az ${p.azimuthDeg}°) · Δhr = ${p.radialShiftUm!.toFixed(3)} µm · |Δh| = ${p.magnitudeUm?.toFixed(3) ?? '?'} µm`}</title>
                          </circle>
                        </g>
                      )
                    })}
                    <line x1={legX} y1={legY - 4} x2={legX + 12} y2={legY - 4} strokeWidth={curve.isReference ? 1.2 : 1.75} strokeDasharray={dash} />
                    <text x={legX + 16} y={legY} stroke="none" fontSize="10.5">{curve.label}</text>
                  </g>
                )
              })}
            </svg>
            <p className="source-note">{t('ca.latHelp')}</p>
          </>
        ) : (
          <p className="warning">{t('ca.latUnavailable', { reason: parsed.lateralReason ?? parsed.lateralStatus })}</p>
        )}
      </section>

      <table className="science-table">
        <caption>{t('ca.tableLongCaption')}</caption>
        <thead>
          <tr>
            <th>{t('sensor.wavelength')}</th>
            <th>{t('ca.colDeltaZ')}</th>
            <th>{t('ca.colBfl')}</th>
            <th>{t('ca.colEfl')}</th>
            <th>{t('ca.colStatus')}</th>
          </tr>
        </thead>
        <tbody>
          {parsed.longitudinalPoints.map(row => (
            <tr key={row.wavelengthNm}>
              <td style={{ color: wavelengthStrokeColor(row.wavelengthNm) }}><strong>{row.wavelengthNm}</strong></td>
              <td>{row.shiftUm !== null ? row.shiftUm.toFixed(3) : t('common.null')}</td>
              <td>{row.bflMm !== null ? row.bflMm.toFixed(5) : t('common.null')}</td>
              <td>{`${row.eflMm !== null ? row.eflMm.toFixed(4) : '—'} / ${row.sensorEflMm !== null ? row.sensorEflMm.toFixed(4) : '—'}`}</td>
              <td>{row.reason ? `${row.status} (${row.reason})` : row.status}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {parsed.lateralRows.length > 0 && (
        <table className="science-table">
          <caption>{t('ca.tableLatCaption')}</caption>
          <thead>
            <tr>
              <th>{t('ca.colField')}</th>
              <th>{t('sensor.wavelength')}</th>
              <th>{t('ca.colRadialUm')}</th>
              <th>{t('ca.colMagUm')}</th>
              <th>{t('ca.colHitMm')}</th>
            </tr>
          </thead>
          <tbody>
            {parsed.lateralRows.map(pt => (
              <tr key={`${pt.fieldId}/${pt.wavelengthNm}`}>
                <td>{`${pt.fieldId} (${pt.angleDeg}°, az ${pt.azimuthDeg}°)`}</td>
                <td style={{ color: wavelengthStrokeColor(pt.wavelengthNm) }}>{pt.wavelengthNm}</td>
                <td>{pt.radialShiftUm !== null ? pt.radialShiftUm.toFixed(3) : t('common.null')}</td>
                <td>{pt.magnitudeUm !== null ? pt.magnitudeUm.toFixed(3) : t('common.null')}</td>
                <td>{pt.hitMm ? `[${pt.hitMm[0].toFixed(4)}, ${pt.hitMm[1].toFixed(4)}]` : (pt.reason ?? pt.status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
