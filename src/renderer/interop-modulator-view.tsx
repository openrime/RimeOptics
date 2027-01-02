import { useEffect, useRef, useState } from 'react'
import { useI18n } from './i18n'
import { JsonFold } from './json-fold'
import type { ProjectBridge } from '../shared/contracts'

export function LensCompareMatrix({
  selectedRefs,
  comparisonData,
  busy,
  onClear,
  onRunCompare,
}: {
  selectedRefs: string[]
  comparisonData: any
  busy: boolean
  onClear: () => void
  onRunCompare: () => void
}) {
  const { t } = useI18n()
  const candidates: any[] = Array.isArray(comparisonData?.result?.candidates) ? comparisonData.result.candidates : []
  const rows: any[] = Array.isArray(comparisonData?.result?.rows) ? comparisonData.result.rows : []

  if (selectedRefs.length === 0 && !comparisonData) return null

  return (
    <section className="lens-compare-box">
      <div className="section-title">
        <h3>{t('p2.compareLensesTitle', { count: selectedRefs.length })}</h3>
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={busy || selectedRefs.length < 2 || selectedRefs.length > 10}
            onClick={onRunCompare}
          >
            {t('p2.compareLensesRun')}
          </button>
          <button type="button" disabled={busy} onClick={onClear}>
            {t('resources.reset')}
          </button>
        </div>
      </div>
      <div className="preset-bar">
        {selectedRefs.map(ref => (
          <span key={ref} className="spec-pill"><code>{ref}</code></span>
        ))}
      </div>

      {candidates.length >= 2 && rows.length > 0 && (
        <div className="pose-scroll">
          <table className="science-table">
            <thead>
              <tr>
                <th>{t('resources.fieldKey')}</th>
                <th>{t('p2.colComparability')}</th>
                {candidates.map((c: any) => (
                  <th key={`${c.record_id}@${c.configuration_id ?? ''}`}>
                    <strong>{c.title ?? c.record_id}</strong>
                    <br />
                    <small><code>{c.record_id}{c.configuration_id ? `@${c.configuration_id}` : ''}</code></small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row: any) => {
                const values: any[] = Array.isArray(row.values) ? row.values : []
                const comparable = row.comparable !== false
                const differsBy = Array.isArray(row.differs_by) && row.differs_by.length > 0
                  ? row.differs_by.join(', ')
                  : (typeof row.differs_by === 'string' ? row.differs_by : '')
                return (
                  <tr key={String(row.fact ?? row.field)}>
                    <td><code>{String(row.fact ?? row.field)}</code></td>
                    <td>
                      <span className={`badge ${comparable ? 'badge-match' : 'badge-unconfirmed'}`}>
                        {comparable ? 'COMPARABLE' : `DIFFERS (${differsBy || 'basis'})`}
                      </span>
                    </td>
                    {candidates.map((_: any, idx: number) => {
                      const cell = values[idx]
                      const val = cell?.value
                      const unit = cell?.unit ? ` ${cell.unit}` : ''
                      const formatted =
                        typeof val === 'number' && Number.isFinite(val)
                          ? `${Number(val.toFixed(3))}${unit}`
                          : val !== undefined && val !== null
                            ? `${String(val)}${unit}`
                            : 'UNCONFIRMED'
                      return (
                        <td key={idx}>
                          {formatted}
                          {cell?.basis ? <><br /><small>{String(cell.basis)}</small></> : null}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

interface BoundProjectReport {
  projectKey: string
  projectText: string
  report: any
}

export function ScientificInteropAndAssemblyWorkbench({
  bridge,
  hasProject,
  projectKey,
  projectText,
  busy,
  onBusy,
  onLog,
}: {
  bridge?: ProjectBridge
  hasProject: boolean
  projectKey?: string | null
  projectText?: string | null
  busy: boolean
  onBusy: (v: boolean) => void
  onLog: (msg: string) => void
}) {
  const { t } = useI18n()
  const [tab, setTab] = useState<'interop' | 'modulator' | 'network' | 'assembly'>('interop')
  const [interopList, setInteropList] = useState<any[] | null>(null)
  const [selectedInteropEntry, setSelectedInteropEntry] = useState<any | null>(null)
  const [modulatorData, setModulatorData] = useState<any | null>(null)
  const [selectedProfile, setSelectedProfile] = useState<any | null>(null)
  const [networkState, setNetworkState] = useState<BoundProjectReport | null>(null)
  const [assemblyState, setAssemblyState] = useState<BoundProjectReport | null>(null)
  const [beamHeightMm, setBeamHeightMm] = useState(75)
  const [customMechJson, setCustomMechJson] = useState('')

  const boundProjectKey = projectKey ?? ''
  const boundProjectText = projectText ?? ''
  const effectiveHasProject = hasProject || boundProjectText.length > 0
  const currentProjectRef = useRef({ projectKey: boundProjectKey, projectText: boundProjectText })
  currentProjectRef.current = { projectKey: boundProjectKey, projectText: boundProjectText }
  const networkReqIdRef = useRef(0)
  const assemblyReqIdRef = useRef(0)

  useEffect(() => {
    networkReqIdRef.current += 1
    assemblyReqIdRef.current += 1
    setNetworkState(null)
    setAssemblyState(null)
  }, [boundProjectKey, boundProjectText])

  const networkReport =
    networkState &&
    networkState.projectKey === boundProjectKey &&
    networkState.projectText === boundProjectText
      ? networkState.report
      : null
  const assemblyReport =
    assemblyState &&
    assemblyState.projectKey === boundProjectKey &&
    assemblyState.projectText === boundProjectText
      ? assemblyState.report
      : null

  const loadInteropList = async (entryId?: string) => {
    if (!bridge || busy) return
    onBusy(true)
    try {
      const r = await bridge.interop({ kind: 'interopCatalog', ...(entryId ? { entryId } : {}) })
      if (r.status === 'error') {
        onLog(r.message)
        return
      }
      if (r.status === 'ok' && 'value' in r) {
        if (entryId) {
          setSelectedInteropEntry(r.value)
        } else {
          const val = r.value as any
          const list = Array.isArray(val) ? val : Array.isArray(val?.entries) ? val.entries : []
          setInteropList(list)
        }
      }
    } finally {
      onBusy(false)
    }
  }

  const loadModulators = async (profileName?: string) => {
    if (!bridge || busy) return
    onBusy(true)
    try {
      const r = await bridge.interop({ kind: 'modulatorCatalog', ...(profileName ? { profileName } : {}) })
      if (r.status === 'error') {
        onLog(r.message)
        return
      }
      if (r.status === 'ok' && 'value' in r) {
        if (profileName) setSelectedProfile(r.value)
        else setModulatorData(r.value)
      }
    } finally {
      onBusy(false)
    }
  }

  const runLinearNetwork = async () => {
    if (!bridge || busy || !effectiveHasProject) return
    const reqId = ++networkReqIdRef.current
    const reqKey = boundProjectKey
    const reqText = boundProjectText
    onBusy(true)
    try {
      const r = await bridge.optimize({ kind: 'linearNetworkRun' })
      if (
        networkReqIdRef.current !== reqId ||
        currentProjectRef.current.projectKey !== reqKey ||
        currentProjectRef.current.projectText !== reqText
      ) {
        return
      }
      if (r.status === 'error') onLog(r.message)
      else if (r.status === 'ok' && 'value' in r) {
        const rep = r.value as any
        setNetworkState({ projectKey: reqKey, projectText: reqText, report: rep })
        if (rep?.error) onLog(rep.error)
      }
    } finally {
      onBusy(false)
    }
  }

  const runAssemblyPlan = async () => {
    if (!bridge || busy || !effectiveHasProject) return
    let mechObj: Record<string, unknown> | undefined
    if (customMechJson.trim()) {
      try {
        const p = JSON.parse(customMechJson)
        if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('Mechanical catalog must be a JSON object.')
        mechObj = p as Record<string, unknown>
      } catch (e) {
        onLog(e instanceof Error ? e.message : 'Invalid mechanical catalog JSON.')
        return
      }
    }
    const reqId = ++assemblyReqIdRef.current
    const reqKey = boundProjectKey
    const reqText = boundProjectText
    onBusy(true)
    try {
      const r = await bridge.optimize({
        kind: 'assemblyPlanRun',
        options: {
          beamHeightMm,
          includePurchaseBom: true,
          ...(mechObj ? { mechanicalCatalog: mechObj } : {}),
        },
      })
      if (
        assemblyReqIdRef.current !== reqId ||
        currentProjectRef.current.projectKey !== reqKey ||
        currentProjectRef.current.projectText !== reqText
      ) {
        return
      }
      if (r.status === 'error') onLog(r.message)
      else if (r.status === 'ok' && 'value' in r) {
        const rep = r.value as any
        setAssemblyState({ projectKey: reqKey, projectText: reqText, report: rep })
        if (rep?.error) onLog(rep.error)
      }
    } finally {
      onBusy(false)
    }
  }

  const profiles: any[] = Array.isArray(modulatorData?.profiles) ? modulatorData.profiles : []

  return (
    <section className="scientific-interop-workbench">
      <h2>{t('p3.interopSuiteTitle')}</h2>
      <p className="source-note">{t('p3.interopSuiteHelp')}</p>

      <div className="sensor-subtabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'interop'} onClick={() => setTab('interop')}>
          {t('p3.tabInteropCatalog')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'modulator'} onClick={() => setTab('modulator')}>
          {t('p3.tabModulators')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'network'} onClick={() => setTab('network')}>
          {t('p3.tabLinearNetwork')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'assembly'} onClick={() => setTab('assembly')}>
          {t('p3.tabAssemblyPlan')}
        </button>
      </div>

      {tab === 'interop' && (
        <div>
          <div className="actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void loadInteropList()}>
              {t('p3.loadInteropBtn')}
            </button>
          </div>
          {interopList && interopList.length > 0 && (
            <div className="pose-scroll">
              <table className="science-table">
                <thead>
                  <tr>
                    <th>Entry ID</th>
                    <th>Status</th>
                    <th>Title &amp; Ecosystem Tools</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {interopList.map((item: any) => {
                    const id = String(item.entry_id ?? item.id ?? '')
                    const tools = Array.isArray(item.tools)
                      ? item.tools.map((tl: any) => (typeof tl === 'string' ? tl : tl?.name)).filter(Boolean).join(', ')
                      : ''
                    return (
                      <tr key={id}>
                        <td><code>{id}</code></td>
                        <td><span className="badge">{String(item.status ?? '')}</span></td>
                        <td>
                          <strong>{String(item.title ?? id)}</strong>
                          {tools ? <><br /><small>{tools}</small></> : null}
                        </td>
                        <td>
                          <button type="button" disabled={busy} onClick={() => void loadInteropList(id)}>
                            {t('resources.inspect')}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {selectedInteropEntry && (
            <JsonFold label="os-optics interop show" value={selectedInteropEntry} resetKey={String(selectedInteropEntry?.entry_id ?? 'entry')} />
          )}
        </div>
      )}

      {tab === 'modulator' && (
        <div>
          <p className="source-note">{t('p3.modulatorLcNote')}</p>
          <div className="actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void loadModulators()}>
              {t('p3.loadModulatorsBtn')}
            </button>
          </div>
          {profiles.length > 0 && (
            <div className="pose-scroll">
              <table className="science-table">
                <thead>
                  <tr>
                    <th>Profile</th>
                    <th>Mechanism</th>
                    <th>Resolution &amp; Pitch</th>
                    <th>Fill Factor</th>
                    <th>Wavelengths (nm)</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {profiles.map((p: any) => (
                    <tr key={p.name}>
                      <td><code>{p.name}</code></td>
                      <td><span className="badge">{p.mechanism}</span></td>
                      <td>{Array.isArray(p.pixel_count) ? `${p.pixel_count[0]}×${p.pixel_count[1]}` : '—'} @ {Array.isArray(p.pitch_um) ? `${p.pitch_um[0]} µm` : '—'}</td>
                      <td>{typeof p.fill_factor === 'number' ? `${(p.fill_factor * 100).toFixed(1)}%` : '—'}</td>
                      <td>{Array.isArray(p.wavelengths_nm) ? p.wavelengths_nm.join(', ') : '—'}</td>
                      <td>
                        <button type="button" disabled={busy} onClick={() => void loadModulators(p.name)}>
                          {t('resources.inspect')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {selectedProfile && (
            <JsonFold label="os-optics-kit modulator profile" value={selectedProfile} resetKey={String(selectedProfile?.name ?? 'mod')} />
          )}
        </div>
      )}

      {tab === 'network' && (
        <div>
          <p className="source-note">{t('p3.networkHelp')}</p>
          <div className="actions">
            <button type="button" className="primary" disabled={busy || !effectiveHasProject} onClick={() => void runLinearNetwork()}>
              {t('p3.exportNetworkBtn')}
            </button>
          </div>
          {networkReport?.error && <p className="warning">{networkReport.error}</p>}
          {networkReport?.network && (
            <JsonFold label="opensci-linear-optical-network/v1" value={networkReport.network} resetKey={networkReport.taskId} />
          )}
        </div>
      )}

      {tab === 'assembly' && (
        <div>
          <p className="source-note">{t('p3.assemblyHelp')}</p>
          <div className="query-form">
            <label>
              {t('p3.beamHeightMm')}
              <input
                type="number"
                min={15}
                max={500}
                value={beamHeightMm}
                onChange={e => setBeamHeightMm(Math.max(15, Number(e.target.value) || 75))}
              />
            </label>
            <button type="button" className="primary" disabled={busy || !effectiveHasProject} onClick={() => void runAssemblyPlan()}>
              {t('p3.deriveAssemblyBtn')}
            </button>
          </div>
          <details className="analysis-params-drawer">
            <summary>{t('p3.customMechanicalCatalog')}</summary>
            <textarea
              rows={6}
              style={{ width: '100%' }}
              placeholder='{"schema":"opensci.public_mechanical_catalog","schema_version":"1.0","publisher":"USER", ...}'
              value={customMechJson}
              onChange={e => setCustomMechJson(e.target.value)}
            />
          </details>
          {assemblyReport?.error && <p className="warning">{assemblyReport.error}</p>}
          {assemblyReport?.execution === 'completed' && (
            <JsonFold
              label="os-optics assembly plan + BOM"
              value={{
                summary: assemblyReport.planSummary,
                designBom: assemblyReport.designBom,
                purchaseBom: assemblyReport.purchaseBom,
                plan: assemblyReport.planDocument,
              }}
              resetKey={assemblyReport.taskId}
            />
          )}
        </div>
      )}
    </section>
  )
}
