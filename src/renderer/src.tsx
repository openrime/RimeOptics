import { ResourcePanel, createInitialResourceState, type ResourcePanelState } from './resource-panel'
import { NewProjectModal } from './new-project-modal'
import { AgentDockPanel, createInitialAgentLiveDockState, type AgentLiveDockState } from './agent-dock'
import { AboutDialog, DesktopUpdateCard, UpdateIndicator, useDesktopUpdate } from './about-dialog'
import { connectDesktopUpdater, desktopUpdater } from './desktop-updater'
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AgentSessionView, AgentStreamPacket, AgentUiContextInput } from '../shared/agent'
import type { ProjectBridge, ProjectResult, ProjectSnapshot, ProjectTemplateId } from '../shared/contracts'
import './style.css'
import brandIconUrl from '../../docs/images/rimeoptics-icon.png'
import { I18nProvider, useI18n } from './i18n'
import type { Locale } from '../shared/i18n'
import { OpticalLayout, ScienceAnalysis } from './science-view'
import { projectPoses } from './pose-projection'
import { ModelEditor } from './model-editor'
import { OptimizationPanel } from './optimization-panel'
import { JsonFold, RichTextWithJsonFold } from './json-fold'
import type { ModelEdit } from '../shared/model-editor'
import {
  DEFAULT_DESIGN_BRIEF,
  briefToVisualCriteria,
  buildAgentPromptBrief,
  type AgentWorkbenchContext,
  type DesignBrief,
  type PinnedResourceRef,
  type VisualLensCriteriaPatch,
} from '../shared/agent-context'

declare global { interface Window { project?: ProjectBridge } }
type WorkspaceTab = 'components' | 'opticalPath' | 'analysis'

function hasDeclaredFileResources(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (typeof v.file_name === 'string' && (v.kind === 'FILE' || Object.hasOwn(v, 'sha256'))) return true
  return Object.values(v).some(hasDeclaredFileResources)
}

export function App() {
  const bridge = typeof window !== 'undefined' ? window.project : undefined
  return <I18nProvider bridge={bridge}><WorkspaceApp /></I18nProvider>
}

export function WorkspaceApp() {
  const bridge = typeof window !== 'undefined' ? window.project : undefined
  const { locale, setLocale, t } = useI18n()
  const updateState = useDesktopUpdate()
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('rimeoptics.theme') ?? 'dark' } catch { return 'dark' } })
  const [project, setProject] = useState<ProjectSnapshot | null>(null)
  const [tab, setTab] = useState('workspace')
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('components')
  const [projectPanelTab, setProjectPanelTab] = useState<'explorer' | 'props'>('explorer')
  const pendingNotice = useRef<string | null>(null)

  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [logs, setLogs] = useState<string[]>([])
  const [environment, setEnvironment] = useState<unknown>(null)
  const [result, setResult] = useState<any>(null)
  const [externalAnalysis, setExternalAnalysis] = useState<any>(null)
  const [externalTolerance, setExternalTolerance] = useState<any>(null)
  const [externalDfx, setExternalDfx] = useState<any>(null)
  const [externalSweep, setExternalSweep] = useState<any>(null)
  const [panels] = useState(false)
  const [resources, setResources] = useState<any[]>([])

  const [wizardOpen, setWizardOpen] = useState(false)
  const [wizardMode, setWizardMode] = useState<'templates' | 'brief'>('templates')
  const [wizardError, setWizardError] = useState<string | null>(null)
  const [wizardRuntimeMissing, setWizardRuntimeMissing] = useState(false)

  const [resourceState, setResourceState] = useState<ResourcePanelState>(createInitialResourceState)
  const [pendingPreset, setPendingPreset] = useState<{ kind: 'lenses'; patch: VisualLensCriteriaPatch } | { kind: 'cases' } | { kind: 'import' } | null>(null)
  const [brief, setBrief] = useState<DesignBrief>(DEFAULT_DESIGN_BRIEF)
  const [pinnedResource, setPinnedResource] = useState<PinnedResourceRef | null>(null)
  const [agentLiveState, setAgentLiveState] = useState<AgentLiveDockState>(createInitialAgentLiveDockState)

  const doc = project ? (() => { try { return JSON.parse(project.text) } catch { return null } })() : null
  const navigation: [string, string][] = [
    ['workspace', t('nav.workspace')],
    ['resources', t('nav.resources')],
    ['optimization', t('nav.optimization')],
    ['source', t('nav.source')],
    ['environment', t('nav.environment')],
    ['updates', t('nav.updates')],
    ['tasks', t('nav.tasks')],
  ]
  const workspaceTabs: [WorkspaceTab, string][] = [
    ['components', t('workspace.components')],
    ['opticalPath', t('workspace.opticalPath')],
    ['analysis', t('workspace.analysis')],
  ]
  const currentComponent = doc?.components?.find((component: any) => component.instance_id === selected)
  const currentObservation = doc?.observations?.find((observation: any) => observation.observation_id === selected)
  const currentModel = currentComponent && doc?.optical_models?.find((model: any) => model.model_id === currentComponent.optical_model_id)
  const currentEntity = currentComponent ?? currentObservation

  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('rimeoptics.theme', theme) } catch {} }, [theme])
  function log(text: string) { setNotice(text); setLogs(previous => [...previous.slice(-99), text]) }

  function receive(response: ProjectResult) {
    if (response.status === 'ok') {
      if (response.action === 'opened' || tab !== 'workspace') setWorkspaceTab('components')
      let nextDoc: any = null
      try { nextDoc = JSON.parse(response.project.text) } catch { nextDoc = null }
      if (selected && !['components', 'optical_models', 'observations', 'configurations'].includes(selected)) {
        const stillExists = nextDoc?.components?.some((c: any) => c.instance_id === selected) ||
          nextDoc?.observations?.some((o: any) => o.observation_id === selected)
        if (!stillExists) setSelected('')
      }
      setProject(response.project)
      setResult(null)
      setExternalAnalysis(null)
      setExternalTolerance(null)
      setExternalDfx(null)
      setExternalSweep(null)
      setWizardOpen(false)
      setWizardError(null)
      setWizardRuntimeMissing(false)
      setTab('workspace')
      log(pendingNotice.current ?? t('project.changed', { name: response.project.name }))
      pendingNotice.current = null
    } else if (response.status === 'error') {
      log(response.message)
    }
  }
  const receiveRef = useRef(receive)
  receiveRef.current = receive

  useEffect(() => bridge?.onChanged(response => receiveRef.current(response)), [])
  useEffect(() => {
    if (!bridge?.appUpdate) return
    let disposed = false
    const unsubscribe = bridge.onAppUpdateEvent?.(packet => {
      if (!disposed && packet.kind === 'openAbout') {
        desktopUpdater.setAboutOpen(true)
      }
    })
    void connectDesktopUpdater(bridge).catch(() => {})
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [bridge])
  useEffect(() => {
    const listener = () => { log(t('resources.projectOpened')); setTab('workspace'); setWorkspaceTab('components') }
    window.addEventListener('rimeoptics:project-opened', listener)
    return () => window.removeEventListener('rimeoptics:project-opened', listener)
  }, [locale])
  useEffect(() => bridge?.onProgress(log), [])

  const agentSyncRef = useRef({
    onCalculation: (report: unknown) => {
      setResult(report)
      setExternalAnalysis(null)
      setTab('workspace')
      const r = report as any
      if (r?.science?.['optical_scene.json'] || r?.configurationScience) {
        setWorkspaceTab('opticalPath')
      }
      log(t('app.calculated'))
    },
    onAnalysis: (analysisReport: unknown) => {
      setExternalAnalysis(analysisReport)
      setTab('workspace')
      setWorkspaceTab('analysis')
      const a = analysisReport as any
      if (a?.taskId) log(t('science.returned', { taskId: String(a.taskId) }))
    },
    onTolerance: (toleranceReport: unknown) => {
      setExternalTolerance(toleranceReport)
      setTab('workspace')
      setWorkspaceTab('analysis')
      const tr = toleranceReport as any
      if (tr?.taskId) log(t('science.returned', { taskId: String(tr.taskId) }))
    },
    onDfx: (dfxReport: unknown) => {
      setExternalDfx(dfxReport)
      setTab('workspace')
      setWorkspaceTab('analysis')
      const dr = dfxReport as any
      if (dr?.taskId) log(t('science.returned', { taskId: String(dr.taskId) }))
    },
    onSweep: (sweepReport: unknown) => {
      setExternalSweep(sweepReport)
      setTab('optimization')
      const sr = sweepReport as any
      if (sr?.taskId) log(t('science.returned', { taskId: String(sr.taskId) }))
    },
  })
  agentSyncRef.current = {
    onCalculation: (report: unknown) => {
      setResult(report)
      setExternalAnalysis(null)
      setTab('workspace')
      const r = report as any
      if (r?.science?.['optical_scene.json'] || r?.configurationScience) {
        setWorkspaceTab('opticalPath')
      }
      log(t('app.calculated'))
    },
    onAnalysis: (analysisReport: unknown) => {
      setExternalAnalysis(analysisReport)
      setTab('workspace')
      setWorkspaceTab('analysis')
      const a = analysisReport as any
      if (a?.taskId) log(t('science.returned', { taskId: String(a.taskId) }))
    },
    onTolerance: (toleranceReport: unknown) => {
      setExternalTolerance(toleranceReport)
      setTab('workspace')
      setWorkspaceTab('analysis')
      const tr = toleranceReport as any
      if (tr?.taskId) log(t('science.returned', { taskId: String(tr.taskId) }))
    },
    onDfx: (dfxReport: unknown) => {
      setExternalDfx(dfxReport)
      setTab('workspace')
      setWorkspaceTab('analysis')
      const dr = dfxReport as any
      if (dr?.taskId) log(t('science.returned', { taskId: String(dr.taskId) }))
    },
    onSweep: (sweepReport: unknown) => {
      setExternalSweep(sweepReport)
      setTab('optimization')
      const sr = sweepReport as any
      if (sr?.taskId) log(t('science.returned', { taskId: String(sr.taskId) }))
    },
  }

  useEffect(() => {
    if (!bridge?.agent) return
    let active = true
    void bridge.agent({ kind: 'getState' }).then(res => {
      if (!active || res.status !== 'ok') return
      const view = res.value as AgentSessionView
      setAgentLiveState(prev => ({ ...prev, view }))
    }).catch(() => {})
    return () => { active = false }
  }, [bridge])

  useEffect(() => {
    if (!bridge?.onAgentEvent) return
    return bridge.onAgentEvent((packet: AgentStreamPacket) => {
      if (packet.kind === 'run_started') {
        setAgentLiveState(prev => ({ ...prev, streamingText: '', streamingCalls: [], agentError: null }))
      } else if (packet.kind === 'text_delta') {
        setAgentLiveState(prev => ({ ...prev, streamingText: prev.streamingText + packet.delta }))
      } else if (packet.kind === 'tool_calls') {
        setAgentLiveState(prev => ({ ...prev, streamingCalls: packet.calls }))
      } else if (packet.kind === 'state') {
        setAgentLiveState(prev => ({
          ...prev,
          view: packet.view,
          ...(prev.view && packet.view.sessionId !== prev.view.sessionId ? { agentError: null } : {}),
          ...(packet.view.state !== 'running' ? { streamingText: '', streamingCalls: [] } : {}),
        }))
      } else if (packet.kind === 'calculation_completed') {
        agentSyncRef.current.onCalculation(packet.report)
      } else if (packet.kind === 'analysis_completed') {
        agentSyncRef.current.onAnalysis(packet.analysis)
      } else if (packet.kind === 'tolerance_completed') {
        agentSyncRef.current.onTolerance(packet.report)
      } else if (packet.kind === 'dfx_completed') {
        agentSyncRef.current.onDfx(packet.report)
      } else if (packet.kind === 'sweep_completed') {
        agentSyncRef.current.onSweep(packet.report)
      }
    })
  }, [bridge])

  const selectedEntityIdForAgent = currentEntity ? String(currentEntity.instance_id ?? currentEntity.observation_id) : null
  useEffect(() => {
    if (!bridge?.agent) return
    const uiContextPayload: AgentUiContextInput = {
      selectedEntityId: selectedEntityIdForAgent,
      pinnedResource,
      brief,
    }
    void bridge.agent({ kind: 'syncContext', context: uiContextPayload }).catch(() => {})
  }, [
    bridge,
    selectedEntityIdForAgent,
    pinnedResource?.id,
    pinnedResource?.configuration,
    brief.kind,
    brief.eflMm,
    brief.fNumber,
    brief.imageFormat,
    brief.band,
    brief.maxTtlMm,
    brief.notes,
  ])

  useEffect(() => {
    let active = true
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    if (!bridge || !project || !doc || !hasDeclaredFileResources(doc)) {
      setResources([])
      return
    }
    const inspectDeclared = async () => {
      try {
        const res = await bridge.resources()
        if (!active) return
        if (res.status === 'ok' && Array.isArray(res.value)) {
          setResources(res.value)
        } else if (res.status === 'error' && res.code === 'BUSY') {
          retryTimer = setTimeout(() => void inspectDeclared(), 150)
        }
      } catch { if (active) setResources([]) }
    }
    void inspectDeclared()
    return () => {
      active = false
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [bridge, project?.sessionId, project?.text])

  function openNewWizard(mode: 'templates' | 'brief' = 'templates') {
    setWizardMode(mode)
    setWizardError(null)
    setWizardRuntimeMissing(false)
    setWizardOpen(true)
  }

  async function createFromTemplate(template: ProjectTemplateId) {
    if (!bridge) { const msg = t('app.serviceMissing'); setWizardError(msg); log(msg); return }
    setBusy(true)
    setWizardError(null)
    setWizardRuntimeMissing(false)
    try {
      const response = await bridge.create(template)
      if (response.status === 'ok') {
        receive(response)
      } else if (response.status === 'error') {
        setWizardError(response.message)
        setWizardRuntimeMissing(response.code === 'RUNTIME_UNAVAILABLE')
        log(response.message)
      }
    } catch {
      const msg = t('app.operationFailed')
      setWizardError(msg)
      log(msg)
    } finally {
      setBusy(false)
    }
  }

  async function request(action: 'createImaging' | 'create' | 'open' | 'save' | 'saveAs' | 'exportPortable' | 'importPortable' | 'run' | 'environment' | 'setup') {
    if (!bridge) { log(t('app.serviceMissing')); return }
    setBusy(true)
    if (action === 'run') setResult(null)
    try {
      if (action === 'exportPortable' || action === 'importPortable' || action === 'open' || action === 'createImaging' || action === 'create' || action === 'save' || action === 'saveAs') {
        receive(await bridge[action]())
      } else {
        const response = await bridge[action]()
        if (response.status === 'error') log(response.message)
        else if (action === 'run') { setResult(response.value); setTab('workspace'); log(t('app.calculated')) }
        else { setEnvironment(response.value); log(t('app.runtimeValidated')) }
      }
    } catch { log(t('app.operationFailed')) }
    finally { setBusy(false) }
  }

  async function ensureCalculatedForAnalysis(): Promise<any | null> {
    if (result) return result
    if (!bridge || !project) return null
    let response = await bridge.run()
    for (let attempt = 0; response.status === 'error' && response.code === 'BUSY' && attempt < 15; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 80))
      response = await bridge.run()
    }
    if (response.status === 'error') {
      log(response.message)
      return null
    }
    setResult(response.value)
    log(t('app.calculated'))
    return response.value
  }

  async function importDeclaredFile(name: string) {
    if (!bridge || busy) return
    setBusy(true)
    try {
      const response = await bridge.importResource({ name })
      if (response.status === 'error') log(response.message)
      else if (response.status === 'ok' && Array.isArray(response.value)) {
        setResources(response.value)
        log(t('declared.imported'))
      }
    } catch { log(t('app.operationFailed')) }
    finally { setBusy(false) }
  }

  async function edit(instanceId: string, position: [number, number, number]) {
    if (!bridge) return
    setBusy(true)
    try { receive(await bridge.edit({ instanceId, position })) } catch { log(t('app.editFailed')) }
    finally { setBusy(false) }
  }

  async function modelEdit(value: ModelEdit) {
    if (!bridge) return
    setBusy(true)
    try { receive(await bridge.editModel(value)) } catch { log(t('app.modelEditFailed')) }
    finally { setBusy(false) }
  }

  async function travel(action: 'undo' | 'redo') {
    if (!bridge || busy) return
    setBusy(true)
    try { receive(await bridge[action]()) } finally { setBusy(false) }
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('input,textarea,select,[contenteditable="true"]') || busy || e.altKey) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        void travel(e.shiftKey ? 'redo' : 'undo')
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [busy, project])

  const agentContext: AgentWorkbenchContext = {
    activeProject: project ? {
      sessionId: project.sessionId,
      name: project.name,
      schemaVersion: String(doc?.project_schema_version ?? doc?.schema_version ?? '2.0'),
      componentCount: Array.isArray(doc?.components) ? doc.components.length : 0,
      modelCount: Array.isArray(doc?.optical_models) ? doc.optical_models.length : 0,
      observationCount: Array.isArray(doc?.observations) ? doc.observations.length : 0,
      configurations: Array.isArray(doc?.configurations) ? doc.configurations.map((c: any) => String(c?.configuration_id ?? '')).filter(Boolean) : [],
      selectedEntityId: currentEntity ? String(currentEntity.instance_id ?? currentEntity.observation_id) : null,
    } : null,
    latestRun: result?.taskId ? {
      taskId: String(result.taskId),
      exitCode: result.command?.exitCode ?? null,
      inputSha256: String(result.inputSha256 ?? ''),
      activeConfiguration: result.activeConfiguration,
    } : null,
    pinnedResource,
    brief,
  }
  const agentPromptText = buildAgentPromptBrief(agentContext, locale)

  return (
    <div className={`app ${panels ? 'show-panels' : ''}`}>
      <header className="header">
        <div className="brand"><img className="mark" src={brandIconUrl} alt="" width={27} height={27} draggable={false} /><div>RimeOptics</div></div>
        <div className="header-project">{project?.name ?? t('app.noProject')} <span>{project ? t('app.nativeSuffix') : t('app.localSuffix')}</span></div>
        <nav aria-label={t('app.navigation')}>
          {navigation.map(([id, label]) => (
            <button className={tab === id ? 'nav-active' : ''} key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>
          ))}
        </nav>
        <button className="theme-button" aria-label={t('app.theme')} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? t('app.light') : t('app.dark')}</button>
        <label className="language-control">{t('app.language')}
          <select aria-label={t('app.language')} value={locale} onChange={event => setLocale(event.target.value as Locale)}>
            <option value="zh-CN">简体中文</option>
            <option value="en">English</option>
          </select>
        </label>
      </header>

      <div className="toolbar">
        <div className="file-title">
          <span className="file-status" aria-label={project ? t('app.openStatus') : t('app.closedStatus')}>●</span>
          <strong>{project?.name ?? t('app.noProject')}</strong>
          <span className="eyebrow">{project ? t('app.nativeProject') : t('app.ready')}</span>
        </div>
        <div className="actions">
          <button disabled={busy} onClick={() => openNewWizard('templates')}>{t('action.new')}</button>
          <button disabled={busy} onClick={() => void request('open')}>{t('action.open')}</button>
          <button disabled={busy || !project} onClick={() => void request('save')}>{t('action.save')}</button>
          <button className="primary" disabled={busy || !project} onClick={() => void request('run')}>{t('action.calculate')}</button>
          <details className="more-actions" onClick={event => { if ((event.target as HTMLElement).closest('.action-menu button')) event.currentTarget.removeAttribute('open') }}>
            <summary aria-label={t('action.more')}>⋯</summary>
            <div className="action-menu">
              <button className="toolbar-history" disabled={busy || !project?.canUndo} onClick={() => void travel('undo')}>{t('action.undo')}</button>
              <button className="toolbar-history" disabled={busy || !project?.canRedo} onClick={() => void travel('redo')}>{t('action.redo')}</button>
              <button disabled={busy} onClick={() => void request('createImaging')}>{t('action.newSensor')}</button>
              <button disabled={busy || !project} onClick={() => void request('saveAs')}>{t('action.saveAs')}</button>
              <button disabled={busy || !project} onClick={() => void request('exportPortable')}>{t('action.exportPortable')}</button>
              <button disabled={busy} onClick={() => void request('importPortable')}>{t('action.importPortable')}</button>
            </div>
          </details>
        </div>
      </div>

      <main className="workbench">
        <aside className="project-panel panel">
          <div className="panel-heading inspector-heading">
            <div className="inspector-switcher">
              <button type="button" aria-pressed={projectPanelTab === 'explorer'} onClick={() => setProjectPanelTab('explorer')}>{t('tree.tabExplorer')}</button>
              <button type="button" aria-pressed={projectPanelTab === 'props'} onClick={() => setProjectPanelTab('props')}>{t('inspector.tabProps')}</button>
            </div>
            {projectPanelTab === 'explorer' ? (
              <button type="button" className="tree-add" aria-label={t('action.new')} disabled={busy} onClick={() => openNewWizard('templates')}>＋</button>
            ) : (
              <span className="inspector-hint">{selected ? t('inspector.selected') : t('inspector.project')}</span>
            )}
          </div>
          {projectPanelTab === 'explorer' ? (
            <>
              <div className="tree-root"><strong>{project?.name ?? t('tree.project')}</strong></div>
              <div className="tree-caption">{t('tree.design')}</div>
              <ul className="tree">
                {!doc ? (
                  <li><span className="tree-empty">{t('tree.open')}</span></li>
                ) : (
                  <>
                    <li>
                      <button className="tree-section" onClick={() => setSelected('components')}>{t('tree.components')} <small>{doc.components?.length ?? 0}</small></button>
                      {(doc.components ?? []).slice(0, 100).map((component: any) => (
                        <button className="tree-node" key={component.instance_id} aria-pressed={selected === component.instance_id} onClick={() => setSelected(component.instance_id)}>
                          <span>◉</span>{component.instance_id}<small>{component.optical_model_id ?? (component.source_model ? t('tree.source') : t('tree.component'))}</small>
                        </button>
                      ))}
                    </li>
                    <li><button className="tree-section" onClick={() => setSelected('optical_models')}>{t('tree.models')} <small>{doc.optical_models?.length ?? 0}</small></button></li>
                    <li>
                      <button className="tree-section" onClick={() => setSelected('observations')}>{t('tree.observations')} <small>{doc.observations?.length ?? 0}</small></button>
                      {(doc.observations ?? []).slice(0, 60).map((observation: any) => (
                        <button className="tree-node" key={observation.observation_id} aria-pressed={selected === observation.observation_id} onClick={() => setSelected(observation.observation_id)}>
                          <span>◎</span>{observation.observation_id}
                        </button>
                      ))}
                    </li>
                    <li><button className="tree-section" onClick={() => setSelected('configurations')}>{t('tree.configurations')} <small>{doc.configurations?.length ?? 0}</small></button></li>
                    <li><button className="tree-section" onClick={() => setTab('tasks')}>{t('tree.latest')} <small>{result ? t('tree.available') : '—'}</small></button></li>
                  </>
                )}
              </ul>
            </>
          ) : (
            <div className="inspector-content">
              {currentEntity ? (
                <>
                  <div className="inspector-object">
                    <span className="object-symbol">{currentObservation ? '▣' : '◉'}</span>
                    <div>
                      <h2>{currentEntity.instance_id ?? currentEntity.observation_id}</h2>
                      <small>{currentObservation ? t('inspector.observationName') : t('inspector.componentName')}</small>
                    </div>
                  </div>
                  <div className="inspector-section-title">{t('inspector.placement')}</div>
                  {(currentEntity.nominal_pose?.position_mm ?? currentEntity.pose?.position_mm ?? []).map((value: number, index: number) => (
                    <div className="inspector-row" key={index}>
                      <span>{t('inspector.position', { axis: ['X', 'Y', 'Z'][index] ?? String(index) })}</span>
                      <strong>{Number.isFinite(value) ? `${value} mm` : t('common.unknown')}</strong>
                    </div>
                  ))}
                  {currentModel && (
                    <>
                      <div className="inspector-section-title">{t('inspector.modelLink')}</div>
                      <div className="inspector-row"><span>{t('inspector.model')}</span><strong>{currentModel.model_id}</strong></div>
                      <div className="inspector-row"><span>{t('inspector.kind')}</span><strong>{currentModel.model?.model_kind ?? t('inspector.nativeModel')}</strong></div>
                      <p className="inspector-callout">{t('inspector.modelHelp')}</p>
                    </>
                  )}
                  {currentObservation?.aperture && (
                    <>
                      <div className="inspector-section-title">{t('inspector.observation')}</div>
                      <div className="inspector-row"><span>{t('inspector.shape')}</span><strong>{currentObservation.aperture.shape ?? t('inspector.native')}</strong></div>
                    </>
                  )}
                </>
              ) : (
                <>
                  <div className="inspector-object">
                    <span className="object-symbol">◇</span>
                    <div>
                      <h2>{currentEntity ? selected : t(({ components: 'inspector.components', optical_models: 'inspector.models', observations: 'inspector.observations', configurations: 'model.configuration' } as const)[selected as 'components' | 'optical_models' | 'observations' | 'configurations'] ?? 'inspector.overview')}</h2>
                      <small>{project ? t('inspector.summary') : t('app.noProject')}</small>
                    </div>
                  </div>
                  <div className="inspector-section-title">{t('inspector.document')}</div>
                  <div className="inspector-row"><span>{t('inspector.schema')}</span><strong>{doc?.project_schema_version ?? doc?.schema_version ?? '—'}</strong></div>
                  <div className="inspector-row"><span>{t('inspector.components')}</span><strong>{doc?.components?.length ?? 0}</strong></div>
                  <div className="inspector-row"><span>{t('inspector.models')}</span><strong>{doc?.optical_models?.length ?? 0}</strong></div>
                  <div className="inspector-row"><span>{t('inspector.observations')}</span><strong>{doc?.observations?.length ?? 0}</strong></div>
                </>
              )}
              <div className="inspector-preservation">
                <strong>{t('inspector.preserved')}</strong>
                <p>{t('inspector.preservationHelp')}</p>
              </div>
            </div>
          )}
          <div className="project-panel-footer"><span className="runtime-dot" /> {t('tree.nativeVersion', { version: doc?.project_schema_version ?? doc?.schema_version ?? t('tree.noFile') })}</div>
        </aside>

        <section className="center panel">
          {tab === 'workspace' && (
            <div className="tabs workspace-tabs" role="tablist" aria-label={t('workspace.tabs')}>
              {workspaceTabs.map(([id, label], index) => (
                <button
                  key={id}
                  id={`workspace-tab-${id}`}
                  type="button"
                  role="tab"
                  aria-selected={workspaceTab === id}
                  aria-controls={`workspace-panel-${id}`}
                  tabIndex={workspaceTab === id ? 0 : -1}
                  onClick={() => setWorkspaceTab(id)}
                  onKeyDown={event => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                    event.preventDefault()
                    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? workspaceTabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : workspaceTabs.length - 1)) % workspaceTabs.length
                    const nextId = workspaceTabs[nextIndex][0]
                    setWorkspaceTab(nextId)
                    document.getElementById(`workspace-tab-${nextId}`)?.focus()
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className={`workspace-content ${tab === 'workspace' ? 'workspace-tabbed' : ''}`}>
            {tab === 'tasks' ? (
              <TasksPanel bridge={bridge} onLog={log} />
            ) : tab === 'updates' ? (
              <UpdatesPanel busy={busy} onBusy={setBusy} onLog={log} bridge={bridge} />
            ) : tab === 'optimization' ? (
              <OptimizationPanel
                key={project?.sessionId}
                projectKey={project?.sessionId}
                projectName={project?.name}
                projectText={project?.text}
                externalDfx={externalDfx}
                externalSweep={externalSweep}
                bridge={bridge}
                theme={theme === 'light' ? 'light' : 'dark'}
                busy={busy}
                onBusy={setBusy}
                onProject={receive}
                onLog={log}
              />
            ) : tab === 'resources' ? (
              <ResourcePanel
                bridge={bridge}
                busy={busy}
                onBusy={setBusy}
                onProject={receive}
                onLog={log}
                onOpenedCopy={() => { pendingNotice.current = t('resources.projectOpened') }}
                text={project?.text}
                persistedState={resourceState}
                onStateChange={setResourceState}
                onPinResource={ref => setPinnedResource(ref)}
                pendingPreset={pendingPreset}
                onPresetConsumed={() => setPendingPreset(null)}
              />
            ) : tab === 'source' ? (
              <>
                <p className="source-note">{t('source.help')}</p>
                {project ? (
                  <JsonFold
                    label={t('json.sourceDocument', { name: project.name })}
                    rawText={project.text}
                    verbatim
                    preTabIndex={0}
                    resetKey={project.sessionId}
                  />
                ) : (
                  <p className="source-note">{t('source.noProject')}</p>
                )}
              </>
            ) : tab === 'environment' ? (
              <section className="runtime">
                <h1>{t('environment.title')}</h1>
                <p>{t('environment.help')}</p>
                <p>{t('environment.catalogHelp')}</p>
                <button disabled={busy} onClick={() => void request('environment')}>{t('environment.check')}</button>{' '}
                <button disabled={busy} onClick={() => void request('setup')}>{t('environment.setup')}</button>
                {environment ? (
                  <JsonFold label={t('json.environmentReport')} value={environment} />
                ) : (
                  <p className="source-note">{t('environment.unchecked')}</p>
                )}
              </section>
            ) : (
              <>
                <section id="workspace-panel-components" role="tabpanel" aria-labelledby="workspace-tab-components" className="component-area workspace-tab-panel" hidden={workspaceTab !== 'components'}>
                  <div className="section-title">
                    <h1>{t('workspace.components')}</h1>
                    <span className="badge">{t('workspace.version')}</span>
                  </div>
                  {project ? (
                    <>
                      {resources.length > 0 && (
                        <div className="declared-resources-card">
                          <strong>{t('declared.title')}</strong>
                          <p className="source-note">{t('declared.help')}</p>
                          <ul>
                            {resources.map((entry: any) => (
                              <li key={entry.name} className="declared-resource-row">
                                <span><code>{entry.name}</code> · <strong className={entry.status === 'ready' ? '' : 'warning'}>{entry.status}</strong> <small>({String(entry.expectedSha256).slice(0, 12)}…)</small></span>
                                <button type="button" disabled={busy} onClick={() => void importDeclaredFile(entry.name)}>{t('declared.import')}</button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <p className="source-note">{t('workspace.poseHelp')}</p>
                      <PoseTable key={project.text} text={project.text} busy={busy} onEdit={edit} />
                      <ModelEditor key={`model-${project.text}`} text={project.text} busy={busy} onEdit={modelEdit} />
                    </>
                  ) : (
                    <div className="empty-state">
                      <h2>{t('workspace.emptyTitle')}</h2>
                      <p>{t('workspace.emptyHelp')}</p>
                      <div className="empty-actions">
                        <button className="primary" disabled={busy} onClick={() => openNewWizard('templates')}>{t('workspace.newWizard')}</button>
                        <button disabled={busy} onClick={() => setTab('resources')}>{t('workspace.browseLibrary')}</button>
                        <button disabled={busy} onClick={() => void request('open')}>{t('workspace.openExisting')}</button>
                      </div>
                    </div>
                  )}
                  <p className="source-note">{t('workspace.catalogHelp')}</p>
                </section>
                <section id="workspace-panel-opticalPath" role="tabpanel" aria-labelledby="workspace-tab-opticalPath" className="optical-path workspace-tab-panel" hidden={workspaceTab !== 'opticalPath'}>
                  <div className="section-title"><h1>{t('workspace.opticalPath')}</h1></div>
                  <OpticalLayout
                    report={result}
                    projectText={project?.text}
                    selectedId={selected}
                    bridge={bridge}
                    theme={theme === 'light' ? 'light' : 'dark'}
                    onSelect={setSelected}
                    onLog={log}
                  />
                </section>
                <section id="workspace-panel-analysis" role="tabpanel" aria-labelledby="workspace-tab-analysis" className="analysis-area workspace-tab-panel" hidden={workspaceTab !== 'analysis'}>
                  <ScienceAnalysis
                    projectKey={project?.sessionId}
                    projectText={project?.text}
                    hasProject={!!project}
                    report={result}
                    externalAnalysis={externalAnalysis}
                    externalTolerance={externalTolerance}
                    externalDfx={externalDfx}
                    bridge={bridge}
                    theme={theme === 'light' ? 'light' : 'dark'}
                    busy={busy}
                    onBusy={setBusy}
                    onLog={log}
                    onEnsureReport={ensureCalculatedForAnalysis}
                  />
                </section>
              </>
            )}
          </div>
        </section>

        <aside className="inspector panel">
          <div className="panel-heading">
            <span>{t('inspector.tabAgent')}{pinnedResource ? ' ●' : ''}</span>
            <span className="inspector-hint">{t('agent.readyBadge')}</span>
          </div>
          <AgentDockPanel
            bridge={bridge}
            busy={busy}
            projectName={project?.name ?? null}
            agentContext={agentContext}
            agentPromptText={agentPromptText}
            persistedState={agentLiveState}
            onStateChange={setAgentLiveState}
            contextSyncedByHost={true}
            streamManagedByHost={true}
            onUnpinResource={() => setPinnedResource(null)}
            onOpenBriefWizard={() => openNewWizard('brief')}
            onMatchBrief={() => {
              setPendingPreset({ kind: 'lenses', patch: briefToVisualCriteria(brief) })
              setTab('resources')
            }}
            onCopyPrompt={() => {
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(agentPromptText).then(() => log(t('agent.copied')), () => log(t('agent.copyFailed')))
              } else {
                log(t('agent.copyFailed'))
              }
            }}
            onLog={log}
          />
        </aside>

        <details className="log panel">
          <summary className="panel-heading">
            <span>{t('tasks.commands')}</span>
            <span className="log-summary">{busy ? t('status.running') : notice ?? t('workspace.start')} <span>⌃</span></span>
          </summary>
          <div className="log-entries" tabIndex={0}>
            {logs.length ? logs.map((line, index) => <div className="log-entry" key={index}><p><RichTextWithJsonFold text={line} /></p></div>) : <div className="log-empty">{t('tasks.emptyLog')}</div>}
            <button onClick={() => setTab('tasks')}>{t('tasks.open')}</button>
          </div>
        </details>
      </main>

      <NewProjectModal
        open={wizardOpen}
        initialMode={wizardMode}
        busy={busy}
        error={wizardError}
        runtimeMissing={wizardRuntimeMissing}
        brief={brief}
        onBriefChange={setBrief}
        onClose={() => setWizardOpen(false)}
        onCreateTemplate={tpl => void createFromTemplate(tpl)}
        onMatchLibrary={nextBrief => {
          setBrief(nextBrief)
          setWizardOpen(false)
          setPendingPreset({ kind: 'lenses', patch: briefToVisualCriteria(nextBrief) })
          setTab('resources')
        }}
        onSaveBriefToAgent={nextBrief => {
          setBrief(nextBrief)
          setWizardOpen(false)
        }}
        onJumpToResources={target => {
          setWizardOpen(false)
          if (target === 'cases') setPendingPreset({ kind: 'cases' })
          setTab('resources')
        }}
        onImportZmx={() => {
          setWizardOpen(false)
          setPendingPreset({ kind: 'import' })
          setTab('resources')
        }}
        onOpenEnvironment={() => {
          setWizardOpen(false)
          setTab('environment')
        }}
      />

      <AboutDialog />

      <footer className="status">
        <span><i className="runtime-dot" /> {project ? t('status.native') : t('status.ready')}</span>
        <span className="status-message" role="status" aria-live="polite">{busy ? t('status.runningEllipsis') : notice ?? t('workspace.start')}</span>
        {notice && !busy && <button type="button" className="status-dismiss" aria-label={t('common.dismiss')} onClick={() => setNotice(null)}>×</button>}
        <UpdateIndicator />
        <button type="button" className="status-version-btn" onClick={() => desktopUpdater.setAboutOpen(true)}>
          {updateState.currentVersion || '0.1.0'}
        </button>
        <span className="status-end">{t(theme === 'dark' ? 'app.darkName' : 'app.lightName')}</span>
      </footer>
    </div>
  )
}

function TasksPanel({ bridge, onLog }: { bridge?: ProjectBridge; onLog: (text: string) => void }) {
  const { t } = useI18n()
  const statusLabel = (status: import('../shared/tasks').TaskStatus) => t(({ queued: 'tasks.state.queued', validating: 'tasks.state.validating', running: 'tasks.state.running', cancelling: 'tasks.state.cancelling', succeeded: 'tasks.state.succeeded', failed: 'tasks.state.failed', cancelled: 'tasks.state.cancelled', interrupted: 'tasks.state.interrupted' } as const)[status])
  const [rows, setRows] = useState<import('../shared/tasks').TaskRecord[]>([]), [selected, setSelected] = useState<import('../shared/tasks').TaskRecord | null>(null)
  const reload = async () => { const r = await bridge?.taskList(); if (r?.status === 'ok') setRows(r.value); else if (r?.status === 'error') onLog(r.message) }
  useEffect(() => { void reload(); const timer = setInterval(() => void reload(), 1000); return () => clearInterval(timer) }, [bridge])
  return <section className="runtime"><h1>{t('tasks.title')} </h1><button onClick={() => void reload()}>{t('tasks.reload')} </button><p>{t('tasks.help')} </p>{rows.map(r => <article key={r.id} style={{ borderBottom: '1px solid var(--line)', padding: '12px' }}><strong>{r.type} · {statusLabel(r.status)}</strong><small style={{ display: 'block' }}>{r.id} · {r.createdAt}</small><button onClick={async () => { const x = await bridge?.taskGet(r.id); if (x?.status === 'ok') setSelected(x.value); else if (x?.status === 'error') onLog(x.message) }}>{t('tasks.details')} </button>{(r as any).cancellable && <button onClick={async () => { const x = await bridge?.taskControl(r.id); if (x?.status === 'error') onLog(x.message); else onLog(t('tasks.cancelling')) }}>{t('tasks.cancel')} </button>}<button onClick={async () => { const x = await bridge?.taskExport(r.id); if (x?.status === 'error') onLog(x.message); else onLog(t('tasks.exported')) }}>{t('tasks.export')} </button></article>)}{selected && <><h2>{t('tasks.detailTitle')} </h2><p>{t('tasks.identity', { type: selected.type, status: statusLabel(selected.status), environment: selected.envId ?? t('common.unknown'), input: selected.projectHash ?? t('common.unknown') })}</p><JsonFold label={t('tasks.argv')} value={selected.argv} resetKey={selected.id} /><JsonFold label={t('json.taskLogs')} rawText={(selected.logs ?? []).filter(Boolean).join('\n') || t('tasks.emptyLog')} verbatim resetKey={selected.id} /><JsonFold label={t('tasks.artifacts')} value={selected.artifacts} resetKey={selected.id} /><button onClick={() => setSelected(null)}>{t('tasks.close')} </button></>}</section>
}

function UpdatesPanel({ busy, onBusy, onLog, bridge }: { busy: boolean; onBusy: (value: boolean) => void; onLog: (text: string) => void; bridge?: ProjectBridge }) {
  const { t } = useI18n()
  const [report, setReport] = useState<any>(null)
  const [candidateId, setCandidateId] = useState('')
  async function call(action: 'updates' | 'prepareCandidate' | 'validateCandidate' | 'activateCandidate' | 'rollbackEnvironment') {
    if (!bridge || busy) return
    if ((action === 'validateCandidate' || action === 'activateCandidate') && !candidateId) { onLog(t('updates.selectFirst')); return }
    onBusy(true)
    const labels = { updates: t('updates.checking'), prepareCandidate: t('updates.installing'), validateCandidate: t('updates.validating'), activateCandidate: t('updates.activating'), rollbackEnvironment: t('updates.restoring') }
    onLog(labels[action])
    try {
      const response = action === 'updates' ? await bridge.updates() : action === 'prepareCandidate' ? await bridge.prepareCandidate() : action === 'validateCandidate' ? await bridge.validateCandidate(candidateId) : action === 'activateCandidate' ? await bridge.activateCandidate(candidateId) : await bridge.rollbackEnvironment()
      if (response.status === 'error') { onLog(response.message); return }
      if (action === 'updates') setReport(response.value)
      else if (action === 'prepareCandidate') { const value = response.value as any; setCandidateId(value.envId); onLog(t('updates.installed', { id: value.envId })); const refreshed = await bridge.updates(); if (refreshed.status === 'ok') setReport(refreshed.value) }
      else if (action === 'validateCandidate') { const value = response.value as any; onLog(value.switchable ? t('updates.validated') : t('updates.invalid')); const refreshed = await bridge.updates(); if (refreshed.status === 'ok') setReport(refreshed.value) }
      else { onLog(action === 'rollbackEnvironment' ? t('updates.restored') : t('updates.activated')); const refreshed = await bridge.updates(); if (refreshed.status === 'ok') setReport(refreshed.value) }
    } catch { onLog(t('updates.failed')) }
    finally { onBusy(false) }
  }
  const candidateState = (state: string) => {
    const key = ({ 'installed-not-activated': 'updates.state.installed-not-activated', validated: 'updates.state.validated', failed: 'updates.state.failed', active: 'updates.state.active' } as const)[state as 'installed-not-activated' | 'validated' | 'failed' | 'active']
    return key ? t(key) : state
  }
  const candidates = report?.candidates ?? []
  const selected = candidates.find((candidate: any) => candidate.envId === candidateId)
  return <section className="runtime"><DesktopUpdateCard /><h1>{t('updates.title')} </h1><p>{t('updates.help')} </p><p>{t('updates.active')} <strong>{report?.active?.envId ?? t('updates.checkState')}</strong> · {report?.active?.root ?? ''}</p><p>{t('updates.components')} </p><div className="actions"><button disabled={busy} onClick={() => void call('updates')}>{t('updates.check')} </button><button disabled={busy} onClick={() => void call('prepareCandidate')}>{t('updates.prepare')} </button><button disabled={busy || !candidateId || selected?.state === 'validated'} onClick={() => void call('validateCandidate')}>{t('updates.validate')} </button><button disabled={busy || !candidateId || selected?.state !== 'validated' || !selected?.switchable} onClick={() => void call('activateCandidate')}>{t('updates.activate')} </button><button disabled={busy || !report?.rollback} onClick={() => void call('rollbackEnvironment')}>{t('updates.rollback')} </button></div><label>{t('updates.candidate')} <select aria-label={t('updates.candidate')} value={candidateId} disabled={busy} onChange={event => setCandidateId(event.target.value)}><option value="">{t('updates.choose')} </option>{candidates.map((candidate: any) => <option key={candidate.envId} value={candidate.envId}>{candidate.envId} · {candidateState(candidate.state)}{candidate.switchable ? t('updates.switchable') : ''}</option>)}</select></label>{report ? <JsonFold label={t('json.updatesReport')} value={report} /> : <p className="source-note">{t('updates.noCheck')}</p>}</section>
}

function PoseTable({ text, busy, onEdit }: { text: string; busy: boolean; onEdit: (id: string, position: [number, number, number]) => Promise<void> }) {
  const { t } = useI18n()
  const components = projectPoses(JSON.parse(text), t('pose.readOnly'))
  const [drafts, setDrafts] = useState<Record<string, string[]>>({})
  if (!components.length) return <p>{t('pose.noPositions')} </p>
  return <div className="pose-scroll"><table><thead><tr><th>{t('pose.component')} </th><th>X mm</th><th>Y mm</th><th>Z mm</th><th>{t('pose.transaction')} </th></tr></thead><tbody>{components.slice(0, 200).map((component, index) => {
    const { id, editable } = component
    const values = drafts[index] ?? component.values
    const valid = values.every(v => v.trim() !== '' && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 1e9)
    return <tr key={index}><td><strong>{String(id ?? index)}</strong><small>{component.description}</small></td>{values.map((value, axis) => <td key={axis}><input aria-label={`${id} ${'XYZ'[axis]} mm`} type="number" step="any" disabled={busy || !editable} value={value} onChange={event => { const next = [...values]; next[axis] = event.target.value; setDrafts({ ...drafts, [index]: next }) }} /></td>)}<td><button disabled={busy || !editable || !valid || !drafts[index]} onClick={() => void onEdit(id, values.map(Number) as [number, number, number])}>{t('pose.apply')} </button></td></tr>
  })}</tbody></table></div>
}

const rootElement = typeof document !== 'undefined' ? document.getElementById('root') : null
if (rootElement) createRoot(rootElement).render(<StrictMode><App /></StrictMode>)
