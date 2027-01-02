import { useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from './i18n'
import { JsonFold } from './json-fold'
import type { ProjectBridge } from '../shared/contracts'
import {
  buildDefaultPhysicalGroups,
  buildDefaultToleranceConfig,
  computeHistogramBins,
  isValueWithinBounds,
  type ToleranceInterventionReport,
  type ToleranceNormalizedReport,
  type ToleranceParameterSpec,
  type ToleranceSpecConfig,
  type ToleranceTier,
} from '../shared/tolerance'

function fmtVal(v: number | null | undefined, digits = 4): string {
  return typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)).toString() : '—'
}

export function ToleranceHistogramPlot({
  report,
  showCompensated = true,
}: {
  report: ToleranceNormalizedReport
  showCompensated?: boolean
}) {
  const { t } = useI18n()
  const asBuilt = report.asBuilt
  if (!asBuilt) return null

  const hasComp = showCompensated && !!report.compensated
  const activeStage = hasComp ? report.compensated! : asBuilt
  const combinedValues = [
    ...asBuilt.values,
    ...(hasComp ? report.compensated!.values : []),
  ]
  const hist = computeHistogramBins(combinedValues, report.bounds, report.nominalValue, 14)
  const { domainMin, domainMax } = hist
  const step = (domainMax - domainMin) / hist.bins.length

  const binStage = (vals: readonly number[]) => {
    const out = Array.from({ length: hist.bins.length }, () => ({ total: 0, pass: 0, fail: 0 }))
    for (const v of vals) {
      if (!Number.isFinite(v)) continue
      const idx = Math.max(0, Math.min(out.length - 1, Math.floor((v - domainMin) / step)))
      out[idx]!.total++
      if (isValueWithinBounds(v, report.bounds)) out[idx]!.pass++
      else out[idx]!.fail++
    }
    return out
  }

  const asBuiltBins = binStage(asBuilt.values)
  const compBins = hasComp ? binStage(report.compensated!.values) : null
  const maxBar = Math.max(
    1,
    ...asBuiltBins.map(b => b.total),
    ...(compBins ? compBins.map(b => b.total) : []),
  )

  const W = 780
  const H = 310
  const x0 = 54
  const x1 = 668
  const y0 = 36
  const y1 = 252
  const plotW = x1 - x0
  const plotH = y1 - y0
  const sx = (v: number) => Math.max(x0, Math.min(x1, x0 + ((v - domainMin) / Math.max(1e-9, domainMax - domainMin)) * plotW))
  const sy = (c: number) => y1 - (c / maxBar) * plotH
  const barW = plotW / hist.bins.length

  const bandMinX = report.bounds.minimum !== null ? sx(report.bounds.minimum) : x0
  const bandMaxX = report.bounds.maximum !== null ? sx(report.bounds.maximum) : x1
  const failedTrials = report.counts.error + report.counts.outOfModel + report.counts.other
  const patternId = `tol-fail-hatch-${report.taskId.slice(0, 8)}`

  return (
    <div className="chart-block tolerance-chart-block">
      <div className="chart-header-inline">
        <h3>{`${report.metricLabel} · ${report.tier}`}</h3>
        <span className="spec-pill">
          {t('tolerance.denominatorBadge', {
            plotted: activeStage.values.length,
            total: report.requestedSamples,
            seed: report.seed,
          })}
        </span>
      </div>

      <svg
        className="tolerance-histogram-plot optics-chart-svg"
        viewBox={`0 0 ${W} ${H}`}
        aria-label={report.metricLabel}
      >
        <defs>
          <pattern id={patternId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--tol-fail-soft)" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--tol-fail)" strokeWidth="2" />
          </pattern>
        </defs>

        {/* Shaded target bounds acceptance band */}
        {(report.bounds.minimum !== null || report.bounds.maximum !== null) && bandMaxX >= bandMinX && (
          <g className="tolerance-target-band">
            <rect
              x={bandMinX}
              y={y0}
              width={Math.max(1, bandMaxX - bandMinX)}
              height={plotH}
              className="tol-accept-band"
            />
            {report.bounds.minimum !== null && (
              <line x1={bandMinX} y1={y0} x2={bandMinX} y2={y1} className="tol-bound-line" />
            )}
            {report.bounds.maximum !== null && report.bounds.maximum < 1e6 && (
              <line x1={bandMaxX} y1={y0} x2={bandMaxX} y2={y1} className="tol-bound-line" />
            )}
            <text x={Math.min(x1 - 4, bandMinX + 6)} y={y0 + 13} className="tol-band-label">
              {t('tolerance.targetBand', {
                min: fmtVal(report.bounds.minimum, 3),
                max: fmtVal(report.bounds.maximum, 3),
              })}
            </text>
          </g>
        )}

        {/* Axes */}
        <path d={`M${x0} ${y0}V${y1}H${x1}`} fill="none" stroke="currentColor" strokeOpacity="0.55" />

        {/* As-Built histogram bars */}
        {asBuiltBins.map((b, i) => {
          if (b.total === 0) return null
          const bx = x0 + i * barW + 1.5
          const bw = Math.max(2, barW - 3)
          const bh = (b.total / maxBar) * plotH
          const by = y1 - bh
          const allFail = b.fail > 0 && b.pass === 0
          return (
            <rect
              key={`ab-${i}`}
              x={bx}
              y={by}
              width={bw}
              height={bh}
              fill={allFail ? `url(#${patternId})` : 'var(--tol-pass)'}
              fillOpacity={hasComp ? 0.36 : 0.82}
              stroke={allFail ? 'var(--tol-fail)' : 'var(--tol-pass)'}
              strokeWidth="1"
            >
              <title>{`[${hist.bins[i]!.x0.toFixed(4)}, ${hist.bins[i]!.x1.toFixed(4)}]: ${b.total} sample(s) (As-Built)`}</title>
            </rect>
          )
        })}

        {/* Compensated overlay bars */}
        {compBins && compBins.map((b, i) => {
          if (b.total === 0) return null
          const bx = x0 + i * barW + 3.5
          const bw = Math.max(2, barW - 7)
          const bh = (b.total / maxBar) * plotH
          const by = y1 - bh
          return (
            <rect
              key={`comp-${i}`}
              x={bx}
              y={by}
              width={bw}
              height={bh}
              className="tol-comp-bar"
            >
              <title>{`[${hist.bins[i]!.x0.toFixed(4)}, ${hist.bins[i]!.x1.toFixed(4)}]: ${b.total} sample(s) (Compensated)`}</title>
            </rect>
          )
        })}

        {/* Vertical quantile & nominal needles */}
        {report.nominalValue !== null && Number.isFinite(report.nominalValue) && (
          <g>
            <line x1={sx(report.nominalValue)} y1={y0} x2={sx(report.nominalValue)} y2={y1} className="tol-needle-nominal" />
            <text x={sx(report.nominalValue) + 3} y={y0 + 26} className="tol-needle-text">
              {`Nom ${fmtVal(report.nominalValue, 3)}`}
            </text>
          </g>
        )}
        {activeStage.quantiles.p50 !== null && (
          <g>
            <line x1={sx(activeStage.quantiles.p50)} y1={y0} x2={sx(activeStage.quantiles.p50)} y2={y1} className="tol-needle-q50" />
            <text x={sx(activeStage.quantiles.p50) + 3} y={y0 + 39} className="tol-needle-text">
              {`Q50 ${fmtVal(activeStage.quantiles.p50, 3)}`}
            </text>
          </g>
        )}
        {activeStage.quantiles.p05 !== null && (
          <g>
            <line x1={sx(activeStage.quantiles.p05)} y1={y0} x2={sx(activeStage.quantiles.p05)} y2={y1} className="tol-needle-q05" />
            <text x={sx(activeStage.quantiles.p05) + 3} y={y0 + 52} className="tol-needle-text tol-fail-text">
              {`Q05 ${fmtVal(activeStage.quantiles.p05, 3)}`}
            </text>
          </g>
        )}

        {/* X & Y ticks */}
        {[0, 0.25, 0.5, 0.75, 1].map(frac => {
          const val = domainMin + frac * (domainMax - domainMin)
          const tx = x0 + frac * plotW
          return (
            <g key={`xt-${frac}`}>
              <line x1={tx} y1={y1} x2={tx} y2={y1 + 4} stroke="currentColor" strokeOpacity="0.55" />
              <text x={tx} y={y1 + 17} textAnchor="middle" fontSize="10">{fmtVal(val, 3)}</text>
            </g>
          )
        })}
        {[0, 0.5, 1].map(frac => {
          const c = Math.round(frac * maxBar)
          const ty = sy(c)
          return (
            <g key={`yt-${frac}`}>
              <line x1={x0 - 4} y1={ty} x2={x0} y2={ty} stroke="currentColor" strokeOpacity="0.55" />
              <text x={x0 - 7} y={ty + 3.5} textAnchor="end" fontSize="10">{c}</text>
            </g>
          )
        })}

        <text x={(x0 + x1) / 2} y={H - 12} textAnchor="middle" fontSize="11">
          {`${report.metricLabel}${report.unit ? ` (${report.unit})` : ''}`}
        </text>

        {/* Dedicated Error / Out-of-Model & Yield audit column */}
        <g transform={`translate(682, ${y0})`}>
          <rect
            x="0"
            y="0"
            width="86"
            height={plotH}
            rx="5"
            className={failedTrials > 0 ? 'tol-err-slot tol-err-active' : 'tol-err-slot'}
          />
          <text x="43" y="22" textAnchor="middle" fontSize="9.5" opacity="0.75">{t('tolerance.failedBucket')}</text>
          <text x="43" y="45" textAnchor="middle" fontSize="15" fontWeight="700" className={failedTrials > 0 ? 'tol-fail-text' : ''}>
            {failedTrials}
          </text>
          <text x="43" y="61" textAnchor="middle" fontSize="9" opacity="0.65">{`/ ${report.requestedSamples}`}</text>
          <line x1="10" y1="80" x2="76" y2="80" stroke="currentColor" strokeOpacity="0.2" />
          <text x="43" y="104" textAnchor="middle" fontSize="9.5" opacity="0.75">PASS</text>
          <text x="43" y="127" textAnchor="middle" fontSize="14" fontWeight="700">
            {`${activeStage.passCount}/${report.requestedSamples}`}
          </text>
          <text x="43" y="145" textAnchor="middle" fontSize="10.5">
            {`(${(activeStage.passFraction * 100).toFixed(1)}%)`}
          </text>
        </g>
      </svg>
    </div>
  )
}

export function SensitivityTornadoPlot({ report }: { report: ToleranceNormalizedReport }) {
  const { t } = useI18n()
  const rows = (report.sensitivityRows ?? []).slice(0, 14)
  if (rows.length === 0) return null
  const maxImpact = Math.max(1e-9, ...rows.map(r => r.taylorChangeAtScale ?? 0))
  const W = 780
  const rowH = 25
  const topY = 20
  const H = topY + rows.length * rowH + 22
  const barX0 = 235
  const maxBarW = 395

  return (
    <div className="chart-block tolerance-chart-block">
      <h3>{t('tolerance.tornadoTitle')}</h3>
      <p className="source-note">{t('tolerance.tornadoLegend')}</p>
      <svg className="sensitivity-tornado-plot optics-chart-svg" viewBox={`0 0 ${W} ${H}`} aria-label={t('tolerance.tornadoTitle')}>
        <line x1={barX0} y1={topY - 4} x2={barX0} y2={topY + rows.length * rowH} stroke="currentColor" strokeOpacity="0.45" />
        {rows.map((r, idx) => {
          const y = topY + idx * rowH
          const linW = ((r.linearTerm ?? 0) / maxImpact) * maxBarW
          const quadW = ((r.quadraticTerm ?? 0) / maxImpact) * maxBarW
          const flags = r.flags.length > 0 ? ` [${r.flags.join(', ')}]` : ''
          return (
            <g key={r.parameter}>
              <text x={barX0 - 8} y={y + 15} textAnchor="end" fontSize="10.5">
                {r.label.length > 33 ? `${r.label.slice(0, 32)}…` : r.label}
              </text>
              <rect x={barX0} y={y + 4} width={Math.max(1.5, linW)} height="13" rx="2" className="tornado-bar-linear">
                <title>{`${r.label}: |D|·s = ${fmtVal(r.linearTerm, 6)}, ½|f″|·s² = ${fmtVal(r.quadraticTerm, 6)}`}</title>
              </rect>
              {quadW > 0.3 && (
                <rect x={barX0 + linW} y={y + 4} width={quadW} height="13" rx="2" className="tornado-bar-quad">
                  <title>{`2nd-order quadratic term ½|f″|·s² = ${fmtVal(r.quadraticTerm, 6)}`}</title>
                </rect>
              )}
              <text x={barX0 + linW + quadW + 7} y={y + 15} fontSize="10" className={r.flags.includes('NEAR_EXTREMUM') ? 'warning' : ''}>
                {`${fmtVal(r.taylorChangeAtScale, 5)}${flags}`}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

export function ToleranceWorkbench({
  projectKey,
  projectText,
  externalReport,
  initialSensitivityReport,
  bridge,
  theme = 'dark',
  busy,
  onBusy,
  onLog,
}: {
  projectKey?: string
  projectText?: string
  externalReport?: ToleranceNormalizedReport | null
  initialSensitivityReport?: ToleranceNormalizedReport | null
  bridge?: ProjectBridge
  theme?: 'light' | 'dark'
  busy: boolean
  onBusy: (v: boolean) => void
  onLog: (msg: string) => void
}) {
  const { t } = useI18n()
  const scopeId = `${projectKey ?? ''}::${projectText ?? ''}`
  const doc = useMemo(() => {
    if (!projectText) return null
    try { return JSON.parse(projectText) } catch { return null }
  }, [projectText])

  const [configState, setConfigState] = useState<{ scopeId: string; value: ToleranceSpecConfig }>(() => ({
    scopeId,
    value: externalReport?.config ?? buildDefaultToleranceConfig(doc, 'standard'),
  }))
  const [sensitivityState, setSensitivityState] = useState<{ scopeId: string; report: ToleranceNormalizedReport | null }>(() => ({
    scopeId,
    report: initialSensitivityReport ?? (externalReport?.kind === 'sensitivity' ? externalReport : null),
  }))
  const [toleranceState, setToleranceState] = useState<{ scopeId: string; report: ToleranceNormalizedReport | null }>(() => ({
    scopeId,
    report: externalReport?.kind === 'tolerance' ? externalReport : null,
  }))
  const [interveneState, setInterveneState] = useState<{
    scopeId: string
    toleranceTaskId: string | null
    report: ToleranceInterventionReport | null
  }>({
    scopeId,
    toleranceTaskId: null,
    report: null,
  })
  const [showCompensated, setShowCompensated] = useState(true)
  const [running, setRunning] = useState(false)
  const prevExternal = useRef(externalReport)

  const config = configState.scopeId === scopeId
    ? configState.value
    : (externalReport?.config ?? buildDefaultToleranceConfig(doc, configState.value.tier))
  const sensitivityReport = sensitivityState.scopeId === scopeId
    ? sensitivityState.report
    : (externalReport?.kind === 'sensitivity' ? externalReport : null)
  const toleranceReport = toleranceState.scopeId === scopeId
    ? toleranceState.report
    : (externalReport?.kind === 'tolerance' ? externalReport : null)
  const activeToleranceTaskId = toleranceReport?.taskId ?? null
  const interveneReport =
    interveneState.scopeId === scopeId &&
    activeToleranceTaskId !== null &&
    interveneState.toleranceTaskId === activeToleranceTaskId &&
    (!interveneState.report?.sourceToleranceTaskId ||
      interveneState.report.sourceToleranceTaskId === activeToleranceTaskId)
      ? interveneState.report
      : null

  const setConfig = (next: ToleranceSpecConfig | ((prev: ToleranceSpecConfig) => ToleranceSpecConfig)) => {
    setConfigState(prev => {
      const base = prev.scopeId === scopeId ? prev.value : (externalReport?.config ?? buildDefaultToleranceConfig(doc, prev.value.tier))
      return { scopeId, value: typeof next === 'function' ? next(base) : next }
    })
  }
  const setSensitivityReport = (rep: ToleranceNormalizedReport | null) => setSensitivityState({ scopeId, report: rep })
  const setToleranceReport = (rep: ToleranceNormalizedReport | null) => {
    setToleranceState({ scopeId, report: rep })
    setInterveneState(prev =>
      rep && prev.scopeId === scopeId && prev.toleranceTaskId === rep.taskId
        ? prev
        : { scopeId, toleranceTaskId: rep?.taskId ?? null, report: null },
    )
  }

  // Rebuild default parameter budget & purge local results whenever project session (projectKey) OR document text changes
  useEffect(() => {
    if (
      configState.scopeId === scopeId &&
      sensitivityState.scopeId === scopeId &&
      toleranceState.scopeId === scopeId &&
      interveneState.scopeId === scopeId
    ) return
    setSensitivityState({ scopeId, report: externalReport?.kind === 'sensitivity' ? externalReport : null })
    setToleranceState({ scopeId, report: externalReport?.kind === 'tolerance' ? externalReport : null })
    setInterveneState({ scopeId, toleranceTaskId: null, report: null })
    if (doc) {
      setConfigState(prev => ({
        scopeId,
        value: externalReport?.config ?? buildDefaultToleranceConfig(doc, prev.value.tier),
      }))
    }
  }, [scopeId, doc, externalReport, configState.scopeId, sensitivityState.scopeId, toleranceState.scopeId, interveneState.scopeId])

  // Sync incoming live RimeAgent sensitivity / tolerance report, including clearing when externalReport is reset to null
  useEffect(() => {
    if (prevExternal.current === externalReport) return
    const hadExternal = Boolean(prevExternal.current)
    prevExternal.current = externalReport
    if (!externalReport) {
      if (hadExternal) {
        setSensitivityState({ scopeId, report: null })
        setToleranceState({ scopeId, report: null })
        setInterveneState({ scopeId, toleranceTaskId: null, report: null })
      }
      return
    }
    if (externalReport.kind === 'sensitivity') {
      setSensitivityState({ scopeId, report: externalReport })
    } else {
      setToleranceState({ scopeId, report: externalReport })
      setInterveneState(prev =>
        prev.scopeId === scopeId && prev.toleranceTaskId === externalReport.taskId
          ? prev
          : { scopeId, toleranceTaskId: externalReport.taskId, report: null },
      )
    }
    if (externalReport.config) setConfigState({ scopeId, value: externalReport.config })
  }, [externalReport, scopeId])

  if (!doc) {
    return <p className="source-note">{t('tolerance.noProject')}</p>
  }

  const hasTargets = Array.isArray(doc.targets) && doc.targets.length > 0
  const hasObservations = Array.isArray(doc.observations) && doc.observations.length > 0
  const enabledCount = config.parameters.filter(p => p.enabled).length

  const applyTierPreset = (nextTier: ToleranceTier) => {
    setConfig(buildDefaultToleranceConfig(doc, nextTier))
  }

  const updateParam = (index: number, patch: Partial<ToleranceParameterSpec>) => {
    setConfig(prev => ({
      ...prev,
      parameters: prev.parameters.map((p, i) => (i === index ? { ...p, ...patch } : p)),
    }))
  }

  const runStudy = async (kind: 'sensitivityRun' | 'toleranceRun') => {
    if (!bridge || busy) return
    onBusy(true)
    setRunning(true)
    try {
      const res = await bridge.optimize({ kind, config })
      if (res.status === 'error') {
        onLog(res.message)
        return
      }
      if (res.status === 'ok' && 'value' in res) {
        const rep = res.value as ToleranceNormalizedReport
        if (rep.execution === 'failed' || rep.error) {
          onLog(rep.error ?? 'Tolerance study failed.')
        } else if (rep.kind === 'sensitivity') {
          setSensitivityReport(rep)
        } else {
          setToleranceReport(rep)
        }
      }
    } catch (e) {
      onLog(e instanceof Error ? e.message : 'Tolerance study failed.')
    } finally {
      setRunning(false)
      onBusy(false)
    }
  }

  const runIntervention = async () => {
    if (!bridge || busy || !toleranceReport) return
    const targetScopeId = scopeId
    const targetToleranceTaskId = toleranceReport.taskId
    onBusy(true)
    setRunning(true)
    try {
      const res = await bridge.optimize({ kind: 'toleranceIntervene', toleranceTaskId: targetToleranceTaskId })
      if (res.status === 'error') {
        onLog(res.message)
        return
      }
      if (res.status === 'ok' && 'value' in res) {
        const rep = res.value as ToleranceInterventionReport
        if (rep.execution === 'failed' || rep.error) onLog(rep.error ?? 'Intervention attribution failed.')
        else {
          setInterveneState({
            scopeId: targetScopeId,
            toleranceTaskId: rep.sourceToleranceTaskId || targetToleranceTaskId,
            report: rep,
          })
        }
      }
    } catch (e) {
      onLog(e instanceof Error ? e.message : 'Intervention attribution failed.')
    } finally {
      setRunning(false)
      onBusy(false)
    }
  }

  const exportActiveSvg = async (taskId: string) => {
    if (!bridge || busy) return
    const res = await bridge.exportAnalysis({
      kind: 'toleranceSvg',
      taskId,
      theme: theme === 'dark' ? 'dark' : 'light',
      showCompensated,
    })
    onLog(res.status === 'error' ? res.message : t('science.exportComplete'))
  }

  const exportReportBundle = async () => {
    if (!bridge || busy || !toleranceReport) return
    onBusy(true)
    try {
      const res = await bridge.interop({
        kind: 'export',
        format: 'tolerance-report',
        configuration: null,
        toleranceTaskId: toleranceReport.taskId,
        ...(sensitivityReport ? { sensitivityTaskId: sensitivityReport.taskId } : {}),
      })
      if (res.status === 'error') onLog(res.message)
      else if (res.status === 'ok') onLog(t('resources.exported'))
    } finally {
      onBusy(false)
    }
  }

  return (
    <section className="tolerance-workbench">
      <div className="section-title">
        <h2>{t('tolerance.title')}</h2>
        <div className="actions">
          {toleranceReport && (
            <button type="button" disabled={busy} onClick={() => void exportActiveSvg(toleranceReport.taskId)}>
              {t('tolerance.exportHistogramSvg')}
            </button>
          )}
          {sensitivityReport && (
            <button type="button" disabled={busy} onClick={() => void exportActiveSvg(sensitivityReport.taskId)}>
              {t('tolerance.exportTornadoSvg')}
            </button>
          )}
          {toleranceReport && (
            <button type="button" disabled={busy} onClick={() => void exportReportBundle()}>
              {t('resources.exportToleranceReport')}
            </button>
          )}
        </div>
      </div>
      <p className="source-note">{t('tolerance.help')}</p>

      <div className="query-form tolerance-controls-grid">
        <label>
          {t('tolerance.tier')}
          <select
            aria-label={t('tolerance.tier')}
            value={config.tier}
            onChange={e => applyTierPreset(e.target.value as ToleranceTier)}
          >
            <option value="standard">{t('tolerance.tier.standard')}</option>
            <option value="precision">{t('tolerance.tier.precision')}</option>
            <option value="alignment">{t('tolerance.tier.alignment')}</option>
          </select>
        </label>

        <label>
          {t('tolerance.mode')}
          <select
            aria-label={t('tolerance.mode')}
            value={config.mode}
            onChange={e => setConfig(prev => ({ ...prev, mode: e.target.value as ToleranceSpecConfig['mode'] }))}
          >
            {hasTargets && <option value="kit-targets">{t('tolerance.mode.kitTargets')}</option>}
            {hasObservations && <option value="sensor-mtf">{t('tolerance.mode.sensorMtf')}</option>}
          </select>
        </label>

        <label>
          {t('tolerance.samples')}
          <input
            type="number"
            min={4}
            max={256}
            value={config.samples}
            onChange={e => setConfig(prev => ({ ...prev, samples: Math.max(4, Math.min(256, Math.round(Number(e.target.value) || 24))) }))}
          />
        </label>

        <label>
          {t('tolerance.seed')}
          <input
            type="number"
            min={1}
            max={2147483647}
            value={config.seed}
            onChange={e => setConfig(prev => ({ ...prev, seed: Math.max(1, Math.round(Number(e.target.value) || 20260601)) }))}
          />
        </label>

        <label>
          {t('tolerance.workers')}
          <input
            type="number"
            min={1}
            max={4}
            value={config.workers}
            onChange={e => setConfig(prev => ({ ...prev, workers: Math.max(1, Math.min(4, Math.round(Number(e.target.value) || 2))) }))}
          />
        </label>

        {config.mode === 'sensor-mtf' && (
          <>
            <label>
              {t('tolerance.mtfFreq')}
              <input
                type="number"
                min={1}
                max={500}
                step="any"
                value={config.mtf.frequencyCycPerMm}
                onChange={e => setConfig(prev => ({ ...prev, mtf: { ...prev.mtf, frequencyCycPerMm: Math.max(1, Number(e.target.value) || 30) } }))}
              />
            </label>
            <label>
              {t('tolerance.mtfMin')}
              <input
                type="number"
                min={0.05}
                max={0.99}
                step="0.05"
                value={config.mtf.minimumMtf}
                onChange={e => setConfig(prev => ({ ...prev, mtf: { ...prev.mtf, minimumMtf: Math.max(0, Math.min(1, Number(e.target.value) || 0.45)) } }))}
              />
            </label>
          </>
        )}

        <label className="plot-toggle">
          <input
            type="checkbox"
            checked={config.usePhysicalGroups === true}
            onChange={e =>
              setConfig(prev => ({
                ...prev,
                usePhysicalGroups: e.target.checked,
                ...(e.target.checked ? { physicalGroups: buildDefaultPhysicalGroups(prev.parameters) } : { physicalGroups: undefined }),
              }))
            }
          />
          {t('p2.physicalGroupsToggle')}
        </label>

        <label className="plot-toggle">
          <input
            type="checkbox"
            checked={config.compensation.enabled}
            onChange={e => setConfig(prev => ({ ...prev, compensation: { ...prev.compensation, enabled: e.target.checked } }))}
          />
          {t('tolerance.compensation')}
        </label>

        {config.compensation.enabled && (
          <label>
            {t('tolerance.shimRange')}
            <input
              type="number"
              min={0.01}
              max={10}
              step="0.05"
              value={Math.abs(config.compensation.focusShimBoundsMm[1])}
              onChange={e => {
                const half = Math.max(0.01, Math.min(20, Math.abs(Number(e.target.value) || 0.2)))
                setConfig(prev => ({ ...prev, compensation: { ...prev.compensation, focusShimBoundsMm: [-half, half] } }))
              }}
            />
          </label>
        )}
      </div>

      <div className="actions tolerance-cta-row">
        <button type="button" disabled={busy || enabledCount === 0} onClick={() => void runStudy('sensitivityRun')}>
          {t('tolerance.runSensitivity')}
        </button>
        <button type="button" className="primary" disabled={busy || enabledCount === 0} onClick={() => void runStudy('toleranceRun')}>
          {t('tolerance.runMonteCarlo')}
        </button>
        {toleranceReport && (
          <button type="button" disabled={busy} onClick={() => void runIntervention()}>
            {t('p2.runIntervention')}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => applyTierPreset(config.tier)}>
          {t('tolerance.rebuildPreset')}
        </button>
      </div>

      <details className="analysis-params-drawer">
        <summary>{t('tolerance.paramsDrawer', { enabled: enabledCount, total: config.parameters.length })}</summary>
        <div className="pose-scroll">
          <table className="science-table tolerance-param-table">
            <thead>
              <tr>
                <th>✓</th>
                <th>{t('tolerance.colParam')}</th>
                <th>{t('tolerance.colDist')}</th>
                <th>{t('tolerance.colSigma')}</th>
                <th>{t('tolerance.colBound')}</th>
              </tr>
            </thead>
            <tbody>
              {config.parameters.map((p, idx) => (
                <tr key={p.name}>
                  <td>
                    <input
                      type="checkbox"
                      checked={p.enabled}
                      onChange={e => updateParam(idx, { enabled: e.target.checked })}
                    />
                  </td>
                  <td>
                    <strong>{p.label}</strong> <small>({p.unit})</small>
                  </td>
                  <td>
                    <select
                      value={p.distribution}
                      onChange={e => updateParam(idx, { distribution: e.target.value as 'normal' | 'uniform' })}
                    >
                      <option value="normal">Normal</option>
                      <option value="uniform">Uniform</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="number"
                      step="any"
                      value={p.sigmaOrHalfWidth}
                      onChange={e => {
                        const v = Math.max(1e-5, Number(e.target.value) || p.sigmaOrHalfWidth)
                        updateParam(idx, { sigmaOrHalfWidth: v })
                      }}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      step="any"
                      value={p.bound}
                      onChange={e => {
                        const v = Math.max(1e-5, Number(e.target.value) || p.bound)
                        updateParam(idx, { bound: v, scale: v })
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      {running && <div className="analysis-loading-card" role="status">{t('tolerance.running')}</div>}

      {toleranceReport && toleranceReport.asBuilt && (
        <div className="tolerance-results-section">
          <div className="ca-metrics-strip">
            <div className="ca-metric-card">
              <span>{t('tolerance.kpiNominal')}</span>
              <strong>{`${fmtVal(toleranceReport.nominalValue, 4)} ${toleranceReport.unit}`}</strong>
            </div>
            <div className="ca-metric-card">
              <span>{t('tolerance.kpiAsBuiltYield')}</span>
              <strong>
                {`${toleranceReport.asBuilt.passCount} / ${toleranceReport.requestedSamples} (${(toleranceReport.asBuilt.passFraction * 100).toFixed(1)}%)`}
              </strong>
            </div>
            {toleranceReport.compensated && (
              <div className="ca-metric-card">
                <span>{t('tolerance.kpiCompYield')}</span>
                <strong>
                  {`${toleranceReport.compensated.passCount} / ${toleranceReport.requestedSamples} (${(toleranceReport.compensated.passFraction * 100).toFixed(1)}%)`}
                </strong>
              </div>
            )}
            <div className="ca-metric-card">
              <span>{t('tolerance.kpiQuantiles')}</span>
              <strong>
                {(() => {
                  const st = showCompensated && toleranceReport.compensated ? toleranceReport.compensated : toleranceReport.asBuilt
                  return `${fmtVal(st.quantiles.p05, 3)} / ${fmtVal(st.quantiles.p50, 3)} / ${fmtVal(st.quantiles.p95, 3)}`
                })()}
              </strong>
            </div>
          </div>

          {toleranceReport.compensated && (
            <div className="sensor-subtabs">
              <span>{t('tolerance.stageToggle')}:</span>
              <button type="button" aria-pressed={showCompensated} onClick={() => setShowCompensated(true)}>
                {t('tolerance.stageOverlay')}
              </button>
              <button type="button" aria-pressed={!showCompensated} onClick={() => setShowCompensated(false)}>
                {t('tolerance.stageAsBuilt')}
              </button>
            </div>
          )}

          <ToleranceHistogramPlot report={toleranceReport} showCompensated={showCompensated} />

          {toleranceReport.worstSamples && toleranceReport.worstSamples.length > 0 && (
            <details className="analysis-raw-drawer">
              <summary>{t('tolerance.worstSamples')}</summary>
              <div className="pose-scroll">
                <table className="science-table">
                  <thead>
                    <tr>
                      <th>{t('tolerance.colTrial')}</th>
                      <th>{t('tolerance.colOutcome')}</th>
                      <th>{t('tolerance.colAsBuilt')}</th>
                      <th>{t('tolerance.colCompensated')}</th>
                      <th>{t('tolerance.colTopPerturb')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {toleranceReport.worstSamples.map(ws => {
                      const topPert = Object.entries(ws.perturbations)
                        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
                        .slice(0, 3)
                        .map(([k, v]) => `${k}=${v >= 0 ? '+' : ''}${v.toExponential(2)}`)
                        .join(', ')
                      return (
                        <tr key={ws.sampleIndex}>
                          <td>{`#${ws.sampleIndex}`}</td>
                          <td>
                            <strong className={ws.outcome === 'PASS' ? 'badge-match' : 'warning'}>{ws.outcome}</strong>
                          </td>
                          <td>{fmtVal(ws.asBuiltValue, 4)}</td>
                          <td>
                            {ws.compensatedValue !== null
                              ? `${fmtVal(ws.compensatedValue, 4)} (${ws.bestShiftMm !== null ? `${ws.bestShiftMm >= 0 ? '+' : ''}${ws.bestShiftMm.toFixed(3)} mm` : '0'})`
                              : '—'}
                          </td>
                          <td><code>{topPert || '—'}</code></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          )}

          {interveneReport && interveneReport.rows.length > 0 && (
            <div className="chart-block tolerance-chart-block">
              <h3>{t('p2.interveneTitle')}</h3>
              <p className="source-note">{t('p2.interveneHelp')}</p>
              <div className="pose-scroll">
                <table className="science-table">
                  <thead>
                    <tr>
                      <th>{t('p2.colErrorGroup')}</th>
                      <th>{t('p2.colMembers')}</th>
                      <th>{t('p2.colYieldBeforeAfter')}</th>
                      <th>{t('p2.colYieldGain')}</th>
                      <th>{t('p2.colMeanDelta')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {interveneReport.rows.map(row => (
                      <tr key={row.groupId}>
                        <td><strong>{row.label}</strong></td>
                        <td><code>{row.members.slice(0, 4).join(', ')}{row.members.length > 4 ? ` +${row.members.length - 4}` : ''}</code></td>
                        <td>
                          {`${row.baselinePassFraction !== null ? `${(row.baselinePassFraction * 100).toFixed(1)}%` : '—'} → ${row.intervenedPassFraction !== null ? `${(row.intervenedPassFraction * 100).toFixed(1)}%` : '—'}`}
                        </td>
                        <td>
                          <strong className={(row.yieldGain ?? 0) > 0 ? 'badge-match' : ''}>
                            {row.yieldGain !== null ? `${row.yieldGain >= 0 ? '+' : ''}${(row.yieldGain * 100).toFixed(1)}%` : '—'}
                          </strong>
                        </td>
                        <td>{row.meanImprovement !== null ? `${row.meanImprovement >= 0 ? '+' : ''}${fmtVal(row.meanImprovement, 4)} ${interveneReport.unit}` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <JsonFold label={t('tolerance.title')} value={toleranceReport} resetKey={toleranceReport.taskId} />
        </div>
      )}

      {sensitivityReport && (
        <div className="tolerance-results-section">
          <SensitivityTornadoPlot report={sensitivityReport} />
          <JsonFold label={t('tolerance.tornadoTitle')} value={sensitivityReport} resetKey={sensitivityReport.taskId} />
        </div>
      )}
    </section>
  )
}
