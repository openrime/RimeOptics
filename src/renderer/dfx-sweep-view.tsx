import { useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from './i18n'
import { JsonFold } from './json-fold'
import type { ProjectBridge, ProjectResult } from '../shared/contracts'
import type { OptimizeReport } from '../shared/optimization'
import {
  buildDefaultGenericOptimizeConfig,
  buildDefaultSweepConfig,
  buildFirstPrinciplesLedger,
  discoverProjectTunableParameters,
  renderParameterSweepSvg,
  type DfxNormalizedReport,
  type GenericOptimizeConfig,
  type SweepNormalizedReport,
  type SweepSpecConfig,
} from '../shared/engineering-ledger'

export function SolidsAndDfxWorkbench({
  projectKey,
  projectText,
  externalDfx,
  bridge,
  busy,
  onBusy,
  onLog,
}: {
  projectKey?: string
  projectText?: string
  externalDfx?: DfxNormalizedReport | null
  bridge?: ProjectBridge
  busy: boolean
  onBusy: (v: boolean) => void
  onLog: (msg: string) => void
}) {
  const { t } = useI18n()
  const scopeId = `${projectKey ?? ''}::${projectText ?? ''}`
  const instantLedger = useMemo(() => buildFirstPrinciplesLedger(projectText), [projectText])
  const [dfxState, setDfxState] = useState<{ scopeId: string; report: DfxNormalizedReport | null }>(() => ({
    scopeId,
    report: externalDfx ?? null,
  }))
  const prevExternal = useRef(externalDfx)

  useEffect(() => {
    if (prevExternal.current === externalDfx) return
    prevExternal.current = externalDfx
    setDfxState({ scopeId, report: externalDfx ?? null })
  }, [externalDfx, scopeId])

  const dfxReport = dfxState.scopeId === scopeId ? dfxState.report : (externalDfx ?? null)
  const activeLedger = dfxReport?.ledger.available ? dfxReport.ledger : instantLedger

  if (!projectText) {
    return <p className="source-note">{t('dfx.noProject')}</p>
  }

  const runDfxScreening = async () => {
    if (!bridge || busy) return
    onBusy(true)
    try {
      const res = await bridge.optimize({ kind: 'dfxRun' })
      if (res.status === 'error') {
        onLog(res.message)
      } else if (res.status === 'ok' && 'value' in res) {
        const rep = res.value as DfxNormalizedReport
        setDfxState({ scopeId, report: rep })
        if (rep.error) onLog(rep.error)
      }
    } catch (e) {
      onLog(e instanceof Error ? e.message : 'DFX screening failed.')
    } finally {
      onBusy(false)
    }
  }

  return (
    <section className="dfx-workbench">
      <div className="section-title">
        <h2>{t('dfx.title')}</h2>
        <div className="actions">
          <button type="button" className="primary" disabled={busy || !bridge} onClick={() => void runDfxScreening()}>
            {t('dfx.runButton')}
          </button>
        </div>
      </div>
      <p className="source-note">{t('dfx.help')}</p>

      {activeLedger.available && (
        <>
          <div className="tolerance-kpi-strip">
            <div className="tolerance-kpi-card">
              <span className="eyebrow">{t('dfx.kpiElements')}</span>
              <strong>{activeLedger.elementCount}</strong>
              <small>
                {activeLedger.solidsStatus
                  ? `Engine solids: ${activeLedger.solidsStatus}`
                  : t('dfx.instantGeometryBasis')}
              </small>
            </div>
            <div className="tolerance-kpi-card">
              <span className="eyebrow">{t('dfx.kpiVolume')}</span>
              <strong>{`${activeLedger.totals.bareVolumeCm3.toFixed(3)} cm³`}</strong>
              <small>{`Blank ${activeLedger.totals.blankVolumeCm3.toFixed(3)} cm³`}</small>
            </div>
            <div className="tolerance-kpi-card">
              <span className="eyebrow">{t('dfx.kpiMass')}</span>
              <strong>{`${activeLedger.totals.bareMassG.toFixed(2)} g`}</strong>
              <small>
                {`Blank ${activeLedger.totals.blankMassG.toFixed(2)} g · ${
                  activeLedger.totals.hasEstimatedDensity ? t('dfx.massEstimatedTag') : t('dfx.massDeclaredTag')
                }`}
              </small>
            </div>
            <div className="tolerance-kpi-card">
              <span className="eyebrow">{t('dfx.kpiAlerts')}</span>
              <strong>{`Steep ${activeLedger.totals.steepElementCount} · Thin ${activeLedger.totals.thinOrCrossoverCount}`}</strong>
              <small>
                {dfxReport
                  ? `DFX FAIL=${dfxReport.counts.FAIL ?? 0} · ADV=${dfxReport.counts.ADVISORY ?? 0} · PASS=${dfxReport.counts.PASS ?? 0}`
                  : t('dfx.clickRunHint')}
              </small>
            </div>
          </div>

          <table className="science-table">
            <thead>
              <tr>
                <th>{t('dfx.colElement')}</th>
                <th>{t('dfx.colMaterial')}</th>
                <th>{t('dfx.colClearOuterD')}</th>
                <th>{t('dfx.colCtEtMin')}</th>
                <th>{t('dfx.colSteepness')}</th>
                <th>{t('dfx.colVolumeMass')}</th>
              </tr>
            </thead>
            <tbody>
              {activeLedger.elements.map(el => (
                <tr key={el.id}>
                  <td>
                    <code>{el.id}</code>
                    {el.aspheric && <span className="spec-pill">ASPHERE</span>}
                    {el.cemented && <span className="spec-pill">CEMENTED</span>}
                  </td>
                  <td>{`${el.materialId} (${el.densityGCm3.toFixed(2)} g/cm³)`}</td>
                  <td>{`Ø${el.clearDiameterMm.toFixed(2)} / Ø${el.outerDiameterMm.toFixed(2)} mm`}</td>
                  <td className={el.edgeCrossoverWarning ? 'warning' : ''}>
                    {`${el.centerThicknessMm.toFixed(2)} / ${el.edgeThicknessMm.toFixed(2)} / ${el.minThicknessMm.toFixed(2)} mm`}
                  </td>
                  <td className={el.steepWarning ? 'warning' : ''}>
                    {`D/2R=${el.maxDiameterTo2R.toFixed(3)} · ${el.maxSlopeAngleDeg.toFixed(1)}°`}
                  </td>
                  <td>
                    {`${el.bareVolumeMm3.toFixed(1)} mm³ · ${el.bareMassG.toFixed(2)} g`}
                    {el.massBasis === 'CATEGORY_REFERENCE_ESTIMATE' ? ' (est.)' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {activeLedger.airGapsApplicable === false && activeLedger.airGapsReason ? (
            <p className="source-note">{t('dfx.airGapsNotApplicable', { reason: activeLedger.airGapsReason })}</p>
          ) : activeLedger.airGaps.length > 0 ? (
            <p className="source-note">
              {t('dfx.airGapsSummary', {
                gaps: activeLedger.airGaps
                  .map(g => `${g.fromElementId}→${g.toElementId}: ${g.axialCenterGapMm.toFixed(2)} mm`)
                  .join(' · '),
              })}
            </p>
          ) : null}
        </>
      )}

      {dfxReport && dfxReport.findings.length > 0 && (
        <div className="dfx-findings-section">
          <h3>{`${t('dfx.rulesHeading')} (${dfxReport.profileId} ${dfxReport.profileVersion} · ${dfxReport.profileStatus})`}</h3>
          {dfxReport.notices[0] && <p className="source-note">{dfxReport.notices[0]}</p>}
          <table className="science-table">
            <thead>
              <tr>
                <th>{t('dfx.colStatus')}</th>
                <th>{t('dfx.colRule')}</th>
                <th>{t('dfx.colSubject')}</th>
                <th>{t('dfx.colMeasuredLimit')}</th>
                <th>{t('dfx.colMessage')}</th>
              </tr>
            </thead>
            <tbody>
              {dfxReport.findings.slice(0, 40).map((f, idx) => (
                <tr key={`${f.ruleId}-${f.subjectId}-${idx}`}>
                  <td>
                    <span className={`spec-pill ${f.status === 'PASS' ? 'badge-match' : f.status === 'FAIL' ? 'warning' : ''}`}>
                      {f.status}
                    </span>
                  </td>
                  <td><code>{`${f.family} · ${f.ruleId}`}</code></td>
                  <td><code>{f.subjectId}</code></td>
                  <td>
                    {f.metricValue !== null
                      ? `${Number(Number(f.metricValue).toPrecision(4))}${f.comparator && f.limitValue ? ` ${f.comparator} ${f.limitValue}` : ''}${f.metricUnit && f.metricUnit !== '1' ? ` ${f.metricUnit}` : ''}`
                      : '—'}
                  </td>
                  <td>{f.message || f.title}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function GenericSweepAndOptimizeWorkbench({
  projectKey,
  projectText,
  externalSweep,
  bridge,
  theme = 'dark',
  busy,
  onBusy,
  onProject,
  onLog,
}: {
  projectKey?: string
  projectText?: string
  externalSweep?: SweepNormalizedReport | null
  bridge?: ProjectBridge
  theme?: 'light' | 'dark'
  busy: boolean
  onBusy: (v: boolean) => void
  onProject: (v: ProjectResult) => void
  onLog: (msg: string) => void
}) {
  const { t } = useI18n()
  const scopeId = `${projectKey ?? ''}::${projectText ?? ''}`
  const discovered = useMemo(() => discoverProjectTunableParameters(projectText), [projectText])

  const [sweepCfgState, setSweepCfgState] = useState<{ scopeId: string; value: SweepSpecConfig }>(() => ({
    scopeId,
    value: buildDefaultSweepConfig(projectText),
  }))
  const [sweepRepState, setSweepRepState] = useState<{ scopeId: string; report: SweepNormalizedReport | null }>(() => ({
    scopeId,
    report: externalSweep ?? null,
  }))
  const prevExternalSweep = useRef(externalSweep)

  useEffect(() => {
    if (prevExternalSweep.current === externalSweep) return
    prevExternalSweep.current = externalSweep
    setSweepRepState({ scopeId, report: externalSweep ?? null })
  }, [externalSweep, scopeId])

  const [optCfgState, setOptCfgState] = useState<{ scopeId: string; value: GenericOptimizeConfig }>(() => ({
    scopeId,
    value: buildDefaultGenericOptimizeConfig(projectText),
  }))
  const [optRepState, setOptRepState] = useState<{ scopeId: string; report: OptimizeReport | null }>({
    scopeId,
    report: null,
  })

  const sweepCfg = sweepCfgState.scopeId === scopeId ? sweepCfgState.value : buildDefaultSweepConfig(projectText)
  const sweepReport = sweepRepState.scopeId === scopeId ? sweepRepState.report : (externalSweep ?? null)
  const optCfg = optCfgState.scopeId === scopeId ? optCfgState.value : buildDefaultGenericOptimizeConfig(projectText)
  const optReport = optRepState.scopeId === scopeId ? optRepState.report : null

  const setSweepCfg = (updater: (prev: SweepSpecConfig) => SweepSpecConfig) =>
    setSweepCfgState(prev => ({ scopeId, value: updater(prev.scopeId === scopeId ? prev.value : buildDefaultSweepConfig(projectText)) }))

  const setOptCfg = (updater: (prev: GenericOptimizeConfig) => GenericOptimizeConfig) =>
    setOptCfgState(prev => ({ scopeId, value: updater(prev.scopeId === scopeId ? prev.value : buildDefaultGenericOptimizeConfig(projectText)) }))

  if (!projectText || discovered.candidates.length === 0) {
    return null
  }

  const selectCandidateForAxis = (axisIndex: 0 | 1, candName: string) => {
    if (axisIndex === 1 && candName === '') {
      setSweepCfg(prev => ({ ...prev, axes: prev.axes.slice(0, 1) }))
      return
    }
    const c = discovered.candidates.find(item => item.name === candName)
    if (!c) return
    const nextAxis = {
      name: c.name,
      label: c.label,
      unit: c.unit,
      kind: c.kind,
      start: c.kind.startsWith('component_') ? -0.5 : c.min,
      stop: c.kind.startsWith('component_') ? 0.5 : c.max,
      count: axisIndex === 1 ? 5 : (sweepCfg.axes.length > 1 ? 5 : 9),
      ...(c.modelId !== undefined ? { modelId: c.modelId } : {}),
      ...(c.surfaceIndex !== undefined ? { surfaceIndex: c.surfaceIndex } : {}),
      ...(c.kind.startsWith('surface_') ? { nominalValue: c.nominal } : {}),
      ...(c.instanceId !== undefined ? { instanceId: c.instanceId } : {}),
    }
    setSweepCfg(prev => {
      const nextAxes = [...prev.axes]
      if (axisIndex === 0) nextAxes[0] = nextAxis
      else nextAxes[1] = nextAxis
      if (nextAxes.length === 2 && nextAxes[0]!.count * nextAxes[1]!.count > 81) {
        nextAxes[0] = { ...nextAxes[0]!, count: Math.min(9, nextAxes[0]!.count) }
        nextAxes[1] = { ...nextAxes[1]!, count: Math.min(9, nextAxes[1]!.count) }
      }
      return { ...prev, axes: nextAxes }
    })
  }

  const runParameterSweep = async () => {
    if (!bridge || busy) return
    onBusy(true)
    try {
      const res = await bridge.optimize({ kind: 'sweepRun', config: sweepCfg })
      if (res.status === 'error') onLog(res.message)
      else if (res.status === 'ok' && 'value' in res) {
        setSweepRepState({ scopeId, report: res.value as SweepNormalizedReport })
      }
    } catch (e) {
      onLog(e instanceof Error ? e.message : 'Parameter sweep failed.')
    } finally {
      onBusy(false)
    }
  }

  const exportSweepSvg = async () => {
    if (!bridge || busy || !sweepReport) return
    const res = await bridge.exportAnalysis({
      kind: 'sweepSvg',
      taskId: sweepReport.taskId,
      theme: theme === 'dark' ? 'dark' : 'light',
    })
    onLog(res.status === 'error' ? res.message : t('science.exportComplete'))
  }

  const runGenericOptimization = async () => {
    if (!bridge || busy) return
    onBusy(true)
    try {
      const res = await bridge.optimize({ kind: 'genericOptimizeRun', config: optCfg })
      if (res.status === 'error') onLog(res.message)
      else if (res.status === 'ok' && 'value' in res) {
        setOptRepState({ scopeId, report: res.value as OptimizeReport })
      }
    } catch (e) {
      onLog(e instanceof Error ? e.message : 'Generic optimization failed.')
    } finally {
      onBusy(false)
    }
  }

  const adoptGenericOptimization = async () => {
    if (!bridge || busy || !optReport) return
    onBusy(true)
    try {
      const res = await bridge.optimize({ kind: 'genericOptimizeAdopt', taskId: optReport.taskId })
      if (res.status === 'error') onLog(res.message)
      else if (res.status === 'ok' && 'project' in res) {
        setOptRepState({ scopeId, report: null })
        onProject(res)
      }
    } catch (e) {
      onLog(e instanceof Error ? e.message : 'Adoption refused.')
    } finally {
      onBusy(false)
    }
  }

  return (
    <section className="sweep-optimize-workbench">
      <div className="section-title">
        <h2>{t('sweep.title')}</h2>
        <div className="actions">
          <button type="button" className="primary" disabled={busy || !bridge || sweepCfg.axes.length === 0} onClick={() => void runParameterSweep()}>
            {t('sweep.runButton')}
          </button>
          {sweepReport && (
            <button type="button" disabled={busy || !bridge} onClick={() => void exportSweepSvg()}>
              {t('sweep.exportSvg')}
            </button>
          )}
        </div>
      </div>
      <p className="source-note">{t('sweep.help')}</p>

      <div className="query-form tolerance-controls-grid">
        <label>
          {t('tolerance.mode')}
          <select
            value={sweepCfg.mode}
            onChange={e => setSweepCfg(prev => ({ ...prev, mode: e.target.value as SweepSpecConfig['mode'] }))}
          >
            {discovered.hasTargets && <option value="kit-targets">{t('tolerance.mode.kitTargets')}</option>}
            {discovered.observations.length > 0 && <option value="sensor-mtf">{t('tolerance.mode.sensorMtf')}</option>}
          </select>
        </label>

        {sweepCfg.axes[0] && (
          <>
            <label>
              {t('sweep.axis1')}
              <select value={sweepCfg.axes[0].name} onChange={e => selectCandidateForAxis(0, e.target.value)}>
                {discovered.candidates.map(c => (
                  <option key={c.name} value={c.name}>{c.label}</option>
                ))}
              </select>
            </label>
            <label>
              {t('sweep.start')}
              <input
                type="number"
                step="any"
                value={sweepCfg.axes[0].start}
                onChange={e => setSweepCfg(prev => ({ ...prev, axes: [{ ...prev.axes[0]!, start: Number(e.target.value) }, ...prev.axes.slice(1)] }))}
              />
            </label>
            <label>
              {t('sweep.stop')}
              <input
                type="number"
                step="any"
                value={sweepCfg.axes[0].stop}
                onChange={e => setSweepCfg(prev => ({ ...prev, axes: [{ ...prev.axes[0]!, stop: Number(e.target.value) }, ...prev.axes.slice(1)] }))}
              />
            </label>
            <label>
              {t('sweep.points')}
              <input
                type="number"
                min={2}
                max={sweepCfg.axes.length > 1 ? 9 : 49}
                value={sweepCfg.axes[0].count}
                onChange={e => setSweepCfg(prev => ({
                  ...prev,
                  axes: [{ ...prev.axes[0]!, count: Math.max(2, Math.min(prev.axes.length > 1 ? 9 : 49, Math.round(Number(e.target.value) || 5))) }, ...prev.axes.slice(1)],
                }))}
              />
            </label>
          </>
        )}

        <label>
          {t('sweep.axis2')}
          <select value={sweepCfg.axes[1]?.name ?? ''} onChange={e => selectCandidateForAxis(1, e.target.value)}>
            <option value="">{t('sweep.none1D')}</option>
            {discovered.candidates
              .filter(c => c.name !== sweepCfg.axes[0]?.name)
              .map(c => (
                <option key={c.name} value={c.name}>{c.label}</option>
              ))}
          </select>
        </label>
      </div>

      {sweepReport && (
        <div
          className="sweep-svg-host"
          dangerouslySetInnerHTML={{ __html: renderParameterSweepSvg(sweepReport, { theme }) }}
        />
      )}

      {discovered.hasTargets && (
        <div className="generic-optimizer-card">
          <div className="section-title">
            <h3>{t('sweep.genericOptTitle')}</h3>
            <div className="actions">
              <button type="button" className="primary" disabled={busy || !bridge} onClick={() => void runGenericOptimization()}>
                {t('sweep.genericOptRun')}
              </button>
              {optReport && (
                <button type="button" disabled={busy || !optReport.verified} onClick={() => void adoptGenericOptimization()}>
                  {t('optimization.adopt')}
                </button>
              )}
            </div>
          </div>
          <div className="query-form tolerance-controls-grid">
            <label>
              {t('sweep.optObjective')}
              <select
                value={optCfg.objectiveTargetId}
                onChange={e => setOptCfg(prev => ({ ...prev, objectiveTargetId: e.target.value }))}
              >
                {discovered.targets.map(tg => (
                  <option key={tg.targetId} value={tg.targetId}>{tg.targetId}</option>
                ))}
              </select>
            </label>
            <label>
              Method
              <select value={optCfg.method} onChange={e => setOptCfg(prev => ({ ...prev, method: e.target.value as 'trf' | 'slsqp' }))}>
                <option value="trf">trf (Least Squares)</option>
                <option value="slsqp">slsqp (Constrained)</option>
              </select>
            </label>
            <label>
              Goal
              <input
                type="number"
                step="any"
                value={optCfg.objectiveGoal}
                onChange={e => setOptCfg(prev => ({ ...prev, objectiveGoal: Number(e.target.value) || 0 }))}
              />
            </label>
          </div>
          {optReport && (
            <JsonFold
              label={`${optReport.result?.status ?? 'Result'} · ${t(optReport.verified ? 'optimization.verified' : 'optimization.notVerified')}`}
              value={optReport}
              resetKey={optReport.taskId}
            />
          )}
        </div>
      )}
    </section>
  )
}
