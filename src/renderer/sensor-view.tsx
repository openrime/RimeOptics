import { useEffect, useState } from 'react'
import { useI18n } from './i18n'
import { validSensorResult } from '../shared/science-shapes'
import {
  distortionSeries,
  gridDistortionMesh,
  mtfPaths,
  relativeIlluminationSeries,
  type NativeData,
} from '../shared/sensor'
import type { SensorRequest } from '../main/science'
import { OpticalAnalysisIcon, type SensorChartFocus } from './optical-icons'
import { JsonFold } from './json-fold'

export const defaultSensor: SensorRequest = {
  spectrum: [{ wavelength_nm: 486.13, weight: .25 }, { wavelength_nm: 587.56, weight: .5 }, { wavelength_nm: 656.27, weight: .25 }],
  reference_wavelength_nm: 587.56,
  fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }, { field_id: 'right', angle_deg: 5, azimuth_deg: 0 }, { field_id: 'left', angle_deg: 5, azimuth_deg: 180 }],
  frequencies_cyc_per_mm: [10, 20, 30, 40, 50],
  pupil_samples: [65, 129],
  convergence: { mtf_absolute: .005, relative_illumination_absolute: .01 },
  bulk_loss: false,
}

export function buildRadial5Fields(): SensorRequest['fields'] {
  return [
    { field_id: 'axis', angle_deg: 0, azimuth_deg: 0 },
    { field_id: 'f2.5', angle_deg: 2.5, azimuth_deg: 0 },
    { field_id: 'f5', angle_deg: 5, azimuth_deg: 0 },
    { field_id: 'f7.5', angle_deg: 7.5, azimuth_deg: 0 },
    { field_id: 'f10', angle_deg: 10, azimuth_deg: 0 },
  ]
}

export function buildGrid3x3Fields(halfDeg = 5): SensorRequest['fields'] {
  const coords = [-halfDeg, 0, halfDeg]
  const out: SensorRequest['fields'] = []
  for (let r = 0; r < coords.length; r++) {
    for (let c = 0; c < coords.length; c++) {
      const tx = coords[c], ty = coords[r]
      const tanX = Math.tan(tx * Math.PI / 180), tanY = Math.tan(ty * Math.PI / 180)
      const angle = Number((Math.atan(Math.hypot(tanX, tanY)) * 180 / Math.PI).toFixed(4))
      const azimuth = angle === 0 ? 0 : Number((Math.atan2(tanY, tanX) * 180 / Math.PI).toFixed(2))
      out.push({ field_id: angle === 0 ? 'axis' : `g_${r + 1}_${c + 1}`, angle_deg: angle, azimuth_deg: azimuth })
    }
  }
  return out
}

export function SensorEditor({ value, onChange }: { value: SensorRequest; onChange: (v: SensorRequest) => void }) {
  const { t } = useI18n()
  const set = (v: Partial<SensorRequest>) => onChange({ ...value, ...v })
  return (
    <fieldset>
      <legend>{t('sensor.title')} </legend>
      <p>{t('sensor.help')} </p>
      <table>
        <caption>{t('sensor.spectrum')} </caption>
        <thead><tr><th>{t('sensor.wavelength')} </th><th>{t('sensor.weight')} </th><th /></tr></thead>
        <tbody>
          {value.spectrum.map((s, i) => (
            <tr key={i}>
              {(['wavelength_nm', 'weight'] as const).map(k => (
                <td key={k}>
                  <input aria-label={t('sensor.spectrumLabel', { index: i + 1, field: k })} type="number" value={s[k]} onChange={e => set({ spectrum: value.spectrum.map((x, j) => i === j ? { ...x, [k]: Number(e.target.value) } : x) })} />
                </td>
              ))}
              <td><button type="button" disabled={value.spectrum.length === 1} onClick={() => set({ spectrum: value.spectrum.filter((_, j) => j !== i) })}>{t('sensor.removeColor')} </button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" disabled={value.spectrum.length >= 8} onClick={() => set({ spectrum: [...value.spectrum, { wavelength_nm: 550, weight: 1 }] })}>{t('sensor.addColor')}</button>
      <div className="fieldset-grid">
        <label>{t('sensor.reference')} <input type="number" value={value.reference_wavelength_nm} onChange={e => set({ reference_wavelength_nm: Number(e.target.value) })} /></label>
      </div>
      <div className="preset-bar">
        <button type="button" className="chip" onClick={() => set({ fields: buildRadial5Fields() })}>{t('sensor.presetRadial5')}</button>
        <button type="button" className="chip" onClick={() => set({ fields: buildGrid3x3Fields(5) })}>{t('sensor.presetGrid9')}</button>
        <button type="button" className="chip" onClick={() => set({ fields: defaultSensor.fields })}>{t('sensor.presetDefault3')}</button>
      </div>
      <table>
        <caption>{t('sensor.fields')} </caption>
        <thead><tr><th>{t('sensor.identity')} </th><th>{t('sensor.angle')} </th><th>{t('sensor.azimuth')} </th><th /></tr></thead>
        <tbody>
          {value.fields.map((f, i) => (
            <tr key={i}>
              {(['field_id', 'angle_deg', 'azimuth_deg'] as const).map(k => (
                <td key={k}>
                  <input aria-label={t('sensor.fieldLabel', { index: i + 1, field: k })} type={k === 'field_id' ? 'text' : 'number'} value={f[k]} onChange={e => set({ fields: value.fields.map((x, j) => i === j ? { ...x, [k]: k === 'field_id' ? e.target.value : Number(e.target.value) } : x) })} />
                </td>
              ))}
              <td><button type="button" disabled={value.fields.length === 1} onClick={() => set({ fields: value.fields.filter((_, j) => j !== i) })}>{t('sensor.removeField')}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" disabled={value.fields.length >= 16} onClick={() => set({ fields: [...value.fields, { field_id: `field-${value.fields.length + 1}`, angle_deg: 5, azimuth_deg: 90 }] })}>{t('sensor.addField')}</button>
      <div className="fieldset-grid">
        {(['frequencies_cyc_per_mm', 'pupil_samples'] as const).map(k => (
          <label key={k}>
            {k === 'pupil_samples' ? t('sensor.densities') : t('sensor.grid')}
            <input aria-label={t(k === 'pupil_samples' ? 'sensor.densities' : 'sensor.grid')} key={JSON.stringify(value[k]) + 'grid'} defaultValue={value[k].join(', ')} onBlur={e => set({ [k]: e.target.value.split(',').map(x => Number(x.trim())) })} />
          </label>
        ))}
      </div>
      <label className="checkbox-inline"><input type="checkbox" checked={!!value.convergence} onChange={e => set({ convergence: e.target.checked ? { mtf_absolute: .005, relative_illumination_absolute: .01 } : undefined })} /><span>{t('sensor.convergence')}</span></label>
      {value.convergence && (
        <div className="fieldset-grid">
          {(['mtf_absolute', 'relative_illumination_absolute'] as const).map(k => (
            <label key={k}>{t('sensor.tolerance', { field: k })}<input type="number" step="0.001" value={value.convergence![k]} onChange={e => set({ convergence: { ...value.convergence!, [k]: Number(e.target.value) } })} /></label>
          ))}
        </div>
      )}
      <label className="checkbox-inline"><input type="checkbox" checked={value.bulk_loss === true} onChange={e => set({ bulk_loss: e.target.checked })} /><span>{t('sensor.bulkLoss')}</span></label>
      <p>{t('sensor.convergenceHelp')} </p>
    </fieldset>
  )
}

function DistortionPlot({ data }: { data: NativeData }) {
  const { t } = useI18n()
  const series = distortionSeries(data)
  const allPts = series.flatMap(s => s.points)
  const validPts = allPts.filter(p => p.pct !== null && Number.isFinite(p.pct))
  const xVals = allPts.map(p => p.xDeg)
  const minX = xVals.length ? Math.min(0, ...xVals) : 0
  const maxX = xVals.length ? Math.max(1, ...xVals) : 5
  const spanX = Math.max(1e-3, maxX - minX)
  const maxAbsPct = Math.max(0.05, ...validPts.map(p => Math.abs(p.pct!))) * 1.2
  const sx = (deg: number) => 66 + ((deg - minX) / spanX) * 268
  const sy = (pct: number) => 122 - (pct / maxAbsPct) * 80
  const colors = ['#1683b0', '#c57921', '#9273ce', '#379976']

  return (
    <section className="chart-block">
      <h3>{t('sensor.distortionTitle')}</h3>
      <svg className="distortion-plot optics-chart-svg" viewBox="0 0 360 238" aria-label={t('sensor.distortionAria')}>
        <path d="M66 36V206H342" stroke="currentColor" fill="none" />
        <line x1="66" y1={sy(0)} x2="342" y2={sy(0)} stroke="currentColor" strokeOpacity="0.38" strokeDasharray="4 3" />
        {minX < 0 && maxX > 0 && <line x1={sx(0)} y1="36" x2={sx(0)} y2="206" stroke="currentColor" strokeOpacity="0.22" strokeDasharray="3 3" />}
        <text x="58" y="42" textAnchor="end">+{maxAbsPct.toFixed(2)}%</text>
        <text x="58" y={sy(0) + 4} textAnchor="end">0%</text>
        <text x="58" y="206" textAnchor="end">−{maxAbsPct.toFixed(2)}%</text>
        <text x="338" y="48" textAnchor="end" fontSize="10" opacity="0.65">{t('sensor.pincushionZone')}</text>
        <text x="338" y="200" textAnchor="end" fontSize="10" opacity="0.65">{t('sensor.barrelZone')}</text>
        {[0, 0.5, 1].map(frac => (
          <text key={frac} x={66 + frac * 268} y="220" textAnchor="middle">{(minX + frac * spanX).toFixed(1)}°</text>
        ))}
        <text x="200" y="234" textAnchor="middle">{t('sensor.distortionAxisX')}</text>
        {series.map((s, sIdx) => {
          const color = colors[sIdx % colors.length]
          const coords = s.points.map(p => p.pct !== null ? [sx(p.xDeg), sy(p.pct)] as const : null)
          return (
            <g key={s.label} stroke={color} fill={color}>
              {s.points.map((p, j) => {
                const pt = coords[j]
                if (p.onAxis && pt === null) {
                  return (
                    <circle key={`${s.label}/${p.fieldId}`} cx={sx(p.xDeg)} cy={sy(0)} r="3.6" fill="none" stroke={color} strokeWidth="1.4" strokeDasharray="2 1.5">
                      <title>{`${p.fieldId} · ON_AXIS (0°)`}</title>
                    </circle>
                  )
                }
                if (!pt) return null
                const prev = j > 0 ? coords[j - 1] : null
                return (
                  <g key={`${s.label}/${p.fieldId}`}>
                    {prev && <line x1={prev[0]} y1={prev[1]} x2={pt[0]} y2={pt[1]} strokeWidth="1.75" strokeDasharray={sIdx % 2 ? '5 3' : undefined} />}
                    <circle cx={pt[0]} cy={pt[1]} r="3.5">
                      <title>{`${s.label} · ${p.fieldId} (${p.angleDeg}°, az ${p.azimuthDeg}°) · ${p.pct!.toFixed(4)}%`}</title>
                    </circle>
                  </g>
                )
              })}
            </g>
          )
        })}
      </svg>
      <p className="source-note">{t('sensor.distortionHelp')}</p>
    </section>
  )
}

function GridDistortionPlot({ data }: { data: NativeData }) {
  const { t } = useI18n()
  const [mag, setMag] = useState<number>(1)
  const mesh = gridDistortionMesh(data, 0)
  const offAxisCount = mesh.samples.filter(s => !s.onAxis).length

  if (!offAxisCount) {
    return (
      <section className="chart-block">
        <h3>{t('sensor.gridTitle')}</h3>
        <p className="source-note">{t('sensor.gridNoSamples')}</p>
      </section>
    )
  }

  const magnified = (ideal: [number, number], actual: [number, number]): [number, number] => [
    ideal[0] + (actual[0] - ideal[0]) * mag,
    ideal[1] + (actual[1] - ideal[1]) * mag,
  ]
  const allShown = mesh.samples.flatMap(s => {
    const m = magnified(s.idealMm, s.actualMm)
    return [Math.abs(s.idealMm[0]), Math.abs(s.idealMm[1]), Math.abs(m[0]), Math.abs(m[1])]
  })
  const boundMm = Math.max(1e-3, ...allShown) * 1.15
  const cx = 180, cy = 120, halfPx = 88
  const toScreen = ([u, v]: [number, number]): [number, number] => [cx + (u / boundMm) * halfPx, cy - (v / boundMm) * halfPx]
  const radii = [...new Set(mesh.samples.filter(s => !s.onAxis).map(s => Number(Math.hypot(s.idealMm[0], s.idealMm[1]).toFixed(4))))].slice(0, 4)

  return (
    <section className="chart-block">
      <div className="chart-header-inline">
        <h3>{t('sensor.gridTitle')}</h3>
        <div className="mag-controls" role="group" aria-label={t('sensor.gridMagnification')}>
          {[1, 10, 50].map(scale => (
            <button key={scale} type="button" className={`chip ${mag === scale ? 'chip-active' : ''}`} onClick={() => setMag(scale)}>
              {scale}×
            </button>
          ))}
        </div>
      </div>
      <svg className="grid-distortion-plot optics-chart-svg" viewBox="0 0 360 238" aria-label={t('sensor.gridAria')}>
        <rect x={cx - halfPx} y={cy - halfPx} width={halfPx * 2} height={halfPx * 2} fill="none" stroke="currentColor" strokeOpacity="0.18" />
        <line x1={cx - halfPx - 8} y1={cy} x2={cx + halfPx + 8} y2={cy} stroke="currentColor" strokeOpacity="0.3" />
        <line x1={cx} y1={cy - halfPx - 8} x2={cx} y2={cy + halfPx + 8} stroke="currentColor" strokeOpacity="0.3" />
        {mesh.idealLines.length < 4 && radii.map(r => (
          <circle key={r} cx={cx} cy={cy} r={(r / boundMm) * halfPx} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeDasharray="3 3" />
        ))}
        {mesh.idealLines.map((line, i) => (
          <polyline key={`ideal-${i}`} points={line.map(pt => toScreen(pt).join(',')).join(' ')} fill="none" stroke="currentColor" strokeOpacity="0.42" strokeDasharray="4 3" />
        ))}
        {mesh.actualLines.map((line, i) => (
          <polyline key={`actual-${i}`} points={line.map((pt, j) => toScreen(magnified(mesh.idealLines[i]?.[j] ?? pt, pt)).join(',')).join(' ')} fill="none" stroke="var(--plot-positive)" strokeWidth="1.5" />
        ))}
        {mesh.samples.map(s => {
          const [ix, iy] = toScreen(s.idealMm)
          const [ax, ay] = toScreen(magnified(s.idealMm, s.actualMm))
          return (
            <g key={s.fieldId}>
              {!s.onAxis && <line x1={ix} y1={iy} x2={ax} y2={ay} stroke="var(--plot-positive)" strokeWidth="1.2" />}
              <rect x={ix - 2.6} y={iy - 2.6} width="5.2" height="5.2" fill="none" stroke="currentColor" strokeOpacity="0.7" />
              <circle cx={ax} cy={ay} r={s.onAxis ? 2.8 : 3.4} fill="var(--plot-positive)">
                <title>{`${s.fieldId} · ideal [${s.idealMm[0].toFixed(4)}, ${s.idealMm[1].toFixed(4)}] mm · actual [${s.actualMm[0].toFixed(4)}, ${s.actualMm[1].toFixed(4)}] mm · Δ = [${(s.deltaMm[0] * 1000).toFixed(2)}, ${(s.deltaMm[1] * 1000).toFixed(2)}] µm${s.pct !== null ? ` (${s.pct.toFixed(4)}%)` : ''}`}</title>
              </circle>
            </g>
          )
        })}
        <text x={cx + halfPx} y={cy + halfPx + 15} textAnchor="end" fontSize="10">±{boundMm.toFixed(2)} mm {mag > 1 ? `(Δ ×${mag})` : ''}</text>
        <text x="14" y="230" fontSize="10">u / v mm</text>
      </svg>
      <p className="source-note">{t('sensor.gridHelp')}</p>
    </section>
  )
}

function RelativeIlluminationPlot({ data }: { data: NativeData }) {
  const { t } = useI18n()
  const series = relativeIlluminationSeries(data)
  const allPts = series.flatMap(s => s.points)
  const validPts = allPts.filter(p => p.pct !== null && Number.isFinite(p.pct))
  const unchecked = validPts.length === 0 && allPts.some(p => p.quantity?.reason === 'CONVERGENCE_NOT_CHECKED')
  const xVals = allPts.map(p => p.xDeg)
  const minX = xVals.length ? Math.min(0, ...xVals) : 0
  const maxX = xVals.length ? Math.max(1, ...xVals) : 5
  const spanX = Math.max(1e-3, maxX - minX)
  const maxY = Math.max(100, ...validPts.map(p => p.pct!))
  const sx = (deg: number) => 56 + ((deg - minX) / spanX) * 620
  const sy = (pct: number) => 195 - (pct / maxY) * 155
  const colors = ['#1683b0', '#c57921', '#9273ce', '#379976']

  return (
    <section className="chart-block">
      <h3>{t('sensor.illuminationTitle')}</h3>
      {unchecked && <p className="warning">{t('sensor.illuminationUnchecked')}</p>}
      <svg className="illumination-plot optics-chart-svg" viewBox="0 0 720 232" aria-label={t('sensor.illuminationAria')}>
        <path d="M56 36V195H686" stroke="currentColor" fill="none" />
        {[0, 25, 50, 75, 100].map(pct => (
          <g key={pct}>
            <line x1="56" y1={sy(pct)} x2="686" y2={sy(pct)} stroke="currentColor" strokeOpacity="0.14" strokeDasharray="3 3" />
            <text x="48" y={sy(pct) + 4} textAnchor="end">{pct}%</text>
          </g>
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map(frac => (
          <text key={frac} x={56 + frac * 620} y="211" textAnchor="middle">{(minX + frac * spanX).toFixed(1)}°</text>
        ))}
        <text x="366" y="227" textAnchor="middle">{t('sensor.distortionAxisX')}</text>
        {series.map((s, sIdx) => {
          const color = colors[sIdx % colors.length]
          const coords = s.points.map(p => p.pct !== null ? [sx(p.xDeg), sy(p.pct)] as const : null)
          return (
            <g key={s.label} stroke={color} fill={color}>
              {coords.map((pt, j) => {
                if (!pt) return null
                const prev = j > 0 ? coords[j - 1] : null
                const p = s.points[j]
                return (
                  <g key={`${s.label}/${p.fieldId}`}>
                    {prev && <line x1={prev[0]} y1={prev[1]} x2={pt[0]} y2={pt[1]} strokeWidth="1.85" strokeDasharray={sIdx % 2 ? '5 3' : undefined} />}
                    <circle cx={pt[0]} cy={pt[1]} r="3.6">
                      <title>{`${s.label} · ${p.fieldId} (${p.angleDeg}°, az ${p.azimuthDeg}°) · ${p.pct!.toFixed(2)}%`}</title>
                    </circle>
                  </g>
                )
              })}
            </g>
          )
        })}
      </svg>
      <p className="source-note">{t('sensor.illuminationHelp')}</p>
    </section>
  )
}

export function SensorResult({ data, focus = 'all', onFocusChange }: { data: NativeData; focus?: SensorChartFocus; onFocusChange?: (f: SensorChartFocus) => void }) {
  const { t } = useI18n()
  const [localFocus, setLocalFocus] = useState<SensorChartFocus>(focus)
  useEffect(() => { setLocalFocus(focus) }, [focus])

  if (!validSensorResult(data)) return <p className="warning">{t('sensor.badData')} </p>

  const activeFocus = onFocusChange ? focus : localFocus
  const selectFocus = (next: SensorChartFocus) => {
    setLocalFocus(next)
    onFocusChange?.(next)
  }

  const quantityText = (q: NativeData | undefined) => !q ? t('common.unavailable') : t('sensor.quantityText', {
    status: q.status ?? t('common.unknown'),
    value: q.value ?? t('sensor.noCertifiedValue'),
    unit: q.unit ?? '',
    cause: q.cause ?? '',
    reason: q.reason ?? '',
    convergence: t(q.numerical?.converged === true ? 'sensor.passed' : q.numerical?.converged === false ? 'sensor.notPassed' : 'sensor.notChecked'),
  })
  const labels = (data.positions ?? []).flatMap((p: NativeData) => (p.fields ?? []).flatMap((f: NativeData) => (['meridional', 'sagittal'] as const).map(axis => t('sensor.seriesLabel', { id: f.field_id, shift: p.sensor_shift_mm, axis: t(axis === 'meridional' ? 'sensor.meridional' : 'sensor.sagittal') }))))
  const series = mtfPaths(data).map((s, i) => ({ ...s, label: labels[i] })), maxFrequency = Math.max(1, ...series.flatMap(s => s.points.map(p => p.x))), colors = ['#1683b0', '#c57921', '#9273ce', '#379976']
  const finiteMtfCount = series.reduce((acc, s) => acc + s.path.filter(Boolean).length, 0)
  const firstUnavailableReason = finiteMtfCount === 0
    ? (series.flatMap(s => s.points).find(pt => pt.quantity?.reason)?.quantity?.reason ?? t('common.unavailable'))
    : null

  const eflBadge = Number.isFinite(data.focal_length?.value) ? `EFL ${Number(data.focal_length.value).toFixed(2)} mm` : null
  const fnoBadge = Number.isFinite(data.f_number?.value) ? `F/${Number(data.f_number.value).toFixed(2)}` : null

  return (
    <>
      <div className="sensor-subtabs" role="toolbar" aria-label={t('sensor.chartTabs')}>
        <button type="button" className="chip" aria-pressed={activeFocus === 'all'} onClick={() => selectFocus('all')}>{t('sensor.tabAll')}</button>
        <button type="button" className="chip" aria-pressed={activeFocus === 'mtf'} onClick={() => selectFocus('mtf')}><OpticalAnalysisIcon icon="mtf" size={14} /> {t('sensor.tabMtf')}</button>
        <button type="button" className="chip" aria-pressed={activeFocus === 'distortion'} onClick={() => selectFocus('distortion')}><OpticalAnalysisIcon icon="distortion" size={14} /> {t('sensor.tabDistortion')}</button>
        <button type="button" className="chip" aria-pressed={activeFocus === 'illumination'} onClick={() => selectFocus('illumination')}><OpticalAnalysisIcon icon="illumination" size={14} /> {t('sensor.tabIllumination')}</button>
        {(eflBadge || fnoBadge) && <span className="badge">{[eflBadge, fnoBadge].filter(Boolean).join(' · ')}</span>}
      </div>

      {(activeFocus === 'all' || activeFocus === 'mtf') && (
        <section className="chart-block">
          <h3>{t('sensor.mtfTitle')} </h3>
          {firstUnavailableReason && series.length > 0 && (
            <p className="warning">{t('sensor.mtfAllUnavailable', { reason: String(firstUnavailableReason) })}</p>
          )}
          <svg className="mtf-plot" viewBox="0 0 720 270" aria-label={t('sensor.curves')}>
            <path d="M50 35V235H690" stroke="currentColor" fill="none" />
            <text x="20" y="40">1</text>
            <text x="20" y="235">0</text>
            {[0, .25, .5, .75, 1].map(tick => <text key={tick} x={50 + tick * 620} y="250" textAnchor="middle">{(tick * maxFrequency).toFixed(1)}</text>)}
            <text x="220" y="268">{t('sensor.frequency')} </text>
            {series.map((s, i) => (
              <g key={s.label} stroke={colors[i % 4]} fill={colors[i % 4]}>
                {s.path.map((p, j) => p ? (
                  <g key={j}>
                    <circle cx={p.split(',')[0]} cy={p.split(',')[1]} r="3">
                      <title>{`${s.label} · ${s.points[j].x} cyc/mm · ${quantityText(s.points[j].quantity)}`}</title>
                    </circle>
                    {j > 0 && s.path[j - 1] && <path d={`M${s.path[j - 1]} L${p}`} fill="none" strokeDasharray={i % 2 ? '5 3' : undefined} />}
                  </g>
                ) : null)}
              </g>
            ))}
          </svg>
          <p>{t('sensor.curveHelp')} </p>
        </section>
      )}

      {(activeFocus === 'all' || activeFocus === 'distortion') && (
        <div className="sensor-dual-charts">
          <DistortionPlot data={data} />
          <GridDistortionPlot data={data} />
        </div>
      )}

      {(activeFocus === 'all' || activeFocus === 'illumination') && (
        <RelativeIlluminationPlot data={data} />
      )}

      <p>{data.model?.description ?? t('sensor.modelFallback')}</p>
      <p>{t('sensor.focalLength')} {quantityText(data.focal_length)}<br />{t('sensor.fNumber')} {quantityText(data.f_number)}</p>

      {(activeFocus === 'all' || activeFocus === 'mtf') && (
        <table className="science-table">
          <thead><tr><th>{t('sensor.fieldPosition')} </th><th>cyc/mm</th><th>{t('sensor.quantity')} </th><th>{t('sensor.readings')} </th></tr></thead>
          <tbody>
            {series.flatMap((s, i) => s.points.map((p, j) => (
              <tr key={`${i}/${j}`}>
                <td style={{ color: colors[i % 4] }}>{s.label}</td>
                <td>{p.x}</td>
                <td>{quantityText(p.quantity)}</td>
                <td>
                  {p.quantity?.numerical !== undefined ? (
                    <JsonFold compact label={t('json.numericalReadings')} value={p.quantity.numerical} />
                  ) : '—'}
                </td>
              </tr>
            )))}
          </tbody>
        </table>
      )}

      {(data.positions ?? []).map((p: NativeData, i: number) => (
        <section key={i}>
          <h4>{t('sensor.shift', { shift: p.sensor_shift_mm })}</h4>
          {(p.fields ?? []).map((f: NativeData) => (
            <p key={f.field_id}>
              <strong>{f.field_id}</strong> {t('sensor.illumination', { value: quantityText(f.relative_illumination) })}<br />
              {t('sensor.distortion', { value: quantityText(f.distortion?.measured_focal_length) })}
            </p>
          ))}
        </section>
      ))}
    </>
  )
}
