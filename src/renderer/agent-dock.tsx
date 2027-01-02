import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_AGENT_PROVIDERS,
  type AgentProviderKind,
  type AgentSessionView,
  type AgentStreamPacket,
  type AgentUiContextInput,
} from '../shared/agent'
import type { AgentWorkbenchContext, PinnedResourceRef } from '../shared/agent-context'
import type { ProjectBridge } from '../shared/contracts'
import { useI18n } from './i18n'
import { JsonFold, RichTextWithJsonFold, isCollapsibleJsonString } from './json-fold'

export interface AgentLiveDockState {
  view: AgentSessionView | null
  streamingText: string
  streamingCalls: { id: string; name: string; arguments: string }[]
  agentError: string | null
}

export function createInitialAgentLiveDockState(): AgentLiveDockState {
  return {
    view: null,
    streamingText: '',
    streamingCalls: [],
    agentError: null,
  }
}

export interface TextDeltaBatcher {
  push(packet: AgentStreamPacket): void
  flush(): void
  dispose(): void
}

/**
 * Coalesces consecutive `text_delta` packets within the same animation frame (~16ms)
 * while flushing immediately before any structural event (`tool_calls`, `tool_result`,
 * `state`, `run_started`) so React renders at most once per frame with exact ordering.
 */
export function createRafTextDeltaBatcher(
  deliver: (packet: AgentStreamPacket) => void,
  options?: {
    schedule?: (cb: () => void) => number
    cancel?: (handle: number) => void
  },
): TextDeltaBatcher {
  const schedule =
    options?.schedule ??
    (typeof requestAnimationFrame === 'function'
      ? (cb: () => void) => requestAnimationFrame(cb)
      : (cb: () => void) => setTimeout(cb, 16) as unknown as number)
  const cancel =
    options?.cancel ??
    (typeof cancelAnimationFrame === 'function'
      ? (h: number) => cancelAnimationFrame(h)
      : (h: number) => clearTimeout(h as unknown as ReturnType<typeof setTimeout>))

  let pending: Extract<AgentStreamPacket, { kind: 'text_delta' }> | null = null
  let frameHandle: number | null = null
  let disposed = false

  const flush = () => {
    if (frameHandle !== null) {
      cancel(frameHandle)
      frameHandle = null
    }
    if (!pending) return
    const toSend = pending
    pending = null
    if (!disposed) deliver(toSend)
  }

  return {
    push(packet: AgentStreamPacket) {
      if (disposed) return
      if (packet.kind === 'text_delta') {
        if (pending && pending.sessionId === packet.sessionId && pending.runId === packet.runId) {
          pending = { ...pending, delta: pending.delta + packet.delta }
        } else {
          flush()
          pending = { ...packet }
        }
        if (frameHandle === null) {
          frameHandle = schedule(() => {
            frameHandle = null
            if (!pending || disposed) return
            const toSend = pending
            pending = null
            deliver(toSend)
          })
        }
        return
      }
      flush()
      deliver(packet)
    },
    flush,
    dispose() {
      disposed = true
      pending = null
      if (frameHandle !== null) {
        cancel(frameHandle)
        frameHandle = null
      }
    },
  }
}

export function applyAgentStreamPacket(
  prev: AgentLiveDockState,
  packet: AgentStreamPacket,
): AgentLiveDockState {
  if (packet.kind === 'run_started') {
    return { ...prev, streamingText: '', streamingCalls: [], agentError: null }
  }
  if (packet.kind === 'text_delta') {
    return { ...prev, streamingText: prev.streamingText + packet.delta }
  }
  if (packet.kind === 'tool_calls') {
    return { ...prev, streamingCalls: packet.calls }
  }
  if (packet.kind === 'tool_result') {
    const nextCalls = prev.streamingCalls.filter(c => c.id !== packet.toolCallId)
    if (!prev.view) {
      return { ...prev, streamingCalls: nextCalls }
    }
    const alreadyPresent = prev.view.items.some(
      item => item.kind === 'tool_result' && item.toolCallId === packet.toolCallId,
    )
    if (alreadyPresent) {
      return { ...prev, streamingCalls: nextCalls }
    }
    return {
      ...prev,
      streamingCalls: nextCalls,
      view: {
        ...prev.view,
        items: [
          ...prev.view.items,
          {
            kind: 'tool_result',
            id: `live_tr_${packet.toolCallId}`,
            ts: Date.now(),
            toolCallId: packet.toolCallId,
            toolName: packet.toolName,
            success: packet.success,
            message: packet.message,
          },
        ],
      },
    }
  }
  if (packet.kind === 'state') {
    const sessionSwitched = Boolean(prev.view && packet.view.sessionId !== prev.view.sessionId)
    if (packet.view.state !== 'running') {
      return {
        ...prev,
        view: packet.view,
        ...(sessionSwitched ? { agentError: null } : {}),
        streamingText: '',
        streamingCalls: [],
      }
    }
    const prevAssistantCount =
      prev.view && !sessionSwitched
        ? prev.view.items.filter(i => i.kind === 'assistant').length
        : 0
    const nextAssistantCount = packet.view.items.filter(i => i.kind === 'assistant').length
    const completedToolIds = new Set(
      packet.view.items
        .filter((i): i is Extract<AgentSessionView['items'][number], { kind: 'tool_result' }> => i.kind === 'tool_result')
        .map(i => i.toolCallId),
    )
    const remainingCalls = sessionSwitched
      ? []
      : prev.streamingCalls.filter(c => !completedToolIds.has(c.id))
    const nextStreamingText =
      sessionSwitched || nextAssistantCount > prevAssistantCount ? '' : prev.streamingText
    return {
      ...prev,
      view: packet.view,
      ...(sessionSwitched ? { agentError: null } : {}),
      streamingText: nextStreamingText,
      streamingCalls: remainingCalls,
    }
  }
  return prev
}

export interface AgentDockPanelProps {
  bridge: ProjectBridge | undefined
  busy: boolean
  projectName: string | null
  agentContext: AgentWorkbenchContext
  agentPromptText: string
  persistedState?: AgentLiveDockState
  onStateChange?: (updater: (prev: AgentLiveDockState) => AgentLiveDockState) => void
  contextSyncedByHost?: boolean
  streamManagedByHost?: boolean
  onUnpinResource: () => void
  onOpenBriefWizard: () => void
  onMatchBrief: () => void
  onCopyPrompt: () => void
  onCalculationReport?: (report: unknown) => void
  onAnalysisReport?: (analysis: unknown) => void
  onLog: (message: string) => void
}

export function parseTokenCountInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/[,\s_]+/g, '')
  if (!cleaned) return null
  const m = /^(\d+(?:\.\d+)?)([kKmM])?$/.exec(cleaned)
  if (!m) return Number.NaN
  const base = Number(m[1])
  if (!Number.isFinite(base) || base <= 0) return Number.NaN
  const unit = m[2]?.toLowerCase()
  const mult = unit === 'm' ? 1_000_000 : unit === 'k' ? 1_000 : 1
  return Math.round(base * mult)
}

export function AgentDockPanel(props: AgentDockPanelProps) {
  const {
    bridge,
    busy,
    projectName,
    agentContext,
    agentPromptText,
    persistedState,
    onStateChange,
    contextSyncedByHost = false,
    streamManagedByHost = false,
    onUnpinResource,
    onOpenBriefWizard,
    onMatchBrief,
    onCopyPrompt,
    onCalculationReport,
    onAnalysisReport,
    onLog,
  } = props
  const { t } = useI18n()

  const [fallbackLiveState, setFallbackLiveState] = useState<AgentLiveDockState>(createInitialAgentLiveDockState)
  const liveState = persistedState ?? fallbackLiveState
  const updateLiveState = (updater: (prev: AgentLiveDockState) => AgentLiveDockState) => {
    if (onStateChange) onStateChange(updater)
    else setFallbackLiveState(updater)
  }
  const { view, streamingText, streamingCalls, agentError } = liveState
  const setView = (next: AgentSessionView | null) => updateLiveState(prev => ({
    ...prev,
    view: next,
    ...(next && prev.view && next.sessionId !== prev.view.sessionId ? { agentError: null } : {}),
  }))
  const setAgentError = (next: string | null) => updateLiveState(prev => ({ ...prev, agentError: next }))

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [providerKind, setProviderKind] = useState<AgentProviderKind>('openai_compatible')
  const [baseUrl, setBaseUrl] = useState(DEFAULT_AGENT_PROVIDERS.openai_compatible.baseUrl)
  const [model, setModel] = useState(DEFAULT_AGENT_PROVIDERS.openai_compatible.model)
  const [contextTokens, setContextTokens] = useState(String(DEFAULT_AGENT_PROVIDERS.openai_compatible.contextTokens))
  const [maxOutputTokens, setMaxOutputTokens] = useState(String(DEFAULT_AGENT_PROVIDERS.openai_compatible.maxOutputTokens))
  const [apiKeyDraft, setApiKeyDraft] = useState('')

  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const streamEndRef = useRef<HTMLDivElement | null>(null)
  const syncedInitialSettings = useRef(false)

  const uiContextPayload: AgentUiContextInput = {
    selectedEntityId: agentContext.activeProject?.selectedEntityId ?? null,
    pinnedResource: agentContext.pinnedResource as PinnedResourceRef | null,
    brief: agentContext.brief,
  }

  function syncSettingsFromView(next: AgentSessionView) {
    const def = DEFAULT_AGENT_PROVIDERS[next.provider.provider]
    setProviderKind(next.provider.provider)
    setBaseUrl(next.provider.baseUrl)
    setModel(next.provider.model)
    setContextTokens(String(next.provider.contextTokens ?? def.contextTokens))
    setMaxOutputTokens(String(next.provider.maxOutputTokens ?? def.maxOutputTokens))
  }

  useEffect(() => {
    if (!view || syncedInitialSettings.current) return
    syncedInitialSettings.current = true
    syncSettingsFromView(view)
    if (!view.provider.ready) setSettingsOpen(true)
  }, [view])

  useEffect(() => {
    if (!bridge?.agent) return
    if (streamManagedByHost && view) return
    let mounted = true
    void bridge.agent({ kind: 'getState' }).then(res => {
      if (!mounted || res.status !== 'ok') return
      const next = res.value as AgentSessionView
      setView(next)
      if (!syncedInitialSettings.current) {
        syncedInitialSettings.current = true
        syncSettingsFromView(next)
        if (!next.provider.ready) setSettingsOpen(true)
      }
    }).catch(() => {})
    return () => { mounted = false }
  }, [bridge, streamManagedByHost])

  useEffect(() => {
    if (!bridge?.onAgentEvent || streamManagedByHost) return
    const batcher = createRafTextDeltaBatcher((packet: AgentStreamPacket) => {
      updateLiveState(prev => applyAgentStreamPacket(prev, packet))
    })
    const unsubscribe = bridge.onAgentEvent((packet: AgentStreamPacket) => {
      if (packet.kind === 'calculation_completed') {
        onCalculationReport?.(packet.report)
      } else if (packet.kind === 'analysis_completed') {
        onAnalysisReport?.(packet.analysis)
      } else if (
        packet.kind === 'tolerance_completed' ||
        packet.kind === 'dfx_completed' ||
        packet.kind === 'sweep_completed'
      ) {
        // Handled by host workbench listener; ignore inside chat dock.
      } else {
        batcher.push(packet)
      }
    })
    return () => {
      batcher.dispose()
      unsubscribe?.()
    }
  }, [bridge, streamManagedByHost, onCalculationReport, onAnalysisReport])

  useEffect(() => {
    if (!bridge?.agent || contextSyncedByHost) return
    void bridge.agent({ kind: 'syncContext', context: uiContextPayload }).catch(() => {})
  }, [
    bridge,
    contextSyncedByHost,
    uiContextPayload.selectedEntityId,
    uiContextPayload.pinnedResource?.id,
    uiContextPayload.pinnedResource?.configuration,
    uiContextPayload.brief.kind,
    uiContextPayload.brief.eflMm,
    uiContextPayload.brief.fNumber,
    uiContextPayload.brief.imageFormat,
    uiContextPayload.brief.band,
    uiContextPayload.brief.maxTtlMm,
    uiContextPayload.brief.notes,
  ])

  useEffect(() => {
    streamEndRef.current?.scrollIntoView?.({ block: 'end' })
  }, [view?.items.length, streamingText, streamingCalls.length, view?.pendingApproval?.toolCallId])

  const isRunning = submitting || view?.state === 'running'
  const activeProfile = view?.provider.profiles[providerKind]

  function switchProviderTab(nextKind: AgentProviderKind) {
    setProviderKind(nextKind)
    const saved = view?.provider.profiles[nextKind]
    const def = DEFAULT_AGENT_PROVIDERS[nextKind]
    setBaseUrl(saved?.baseUrl ?? def.baseUrl)
    setModel(saved?.model ?? def.model)
    setContextTokens(String(saved?.contextTokens ?? def.contextTokens))
    setMaxOutputTokens(String(saved?.maxOutputTokens ?? def.maxOutputTokens))
    setApiKeyDraft('')
  }

  async function saveProvider(clearApiKey = false) {
    if (!bridge?.agent) return
    setAgentError(null)
    const parsedCtx = parseTokenCountInput(contextTokens)
    const parsedOut = parseTokenCountInput(maxOutputTokens)
    if (parsedCtx !== null && !Number.isSafeInteger(parsedCtx)) {
      const msg = `${t('agent.contextTokens')}: invalid integer (e.g. 128000, 256000, 1000000, 1M)`
      setAgentError(msg)
      onLog(msg)
      return
    }
    if (parsedOut !== null && !Number.isSafeInteger(parsedOut)) {
      const msg = `${t('agent.maxOutputTokens')}: invalid integer (e.g. 8192, 32768, 65536)`
      setAgentError(msg)
      onLog(msg)
      return
    }
    const res = await bridge.agent({
      kind: 'setProvider',
      config: {
        provider: providerKind,
        baseUrl,
        model,
        ...(parsedCtx !== null ? { contextTokens: parsedCtx } : {}),
        ...(parsedOut !== null ? { maxOutputTokens: parsedOut } : {}),
        ...(clearApiKey ? { clearApiKey: true } : apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
      },
    })
    if (res.status === 'error') {
      setAgentError(res.message)
      onLog(res.message)
      return
    }
    setApiKeyDraft('')
    if (!clearApiKey) setSettingsOpen(false)
    onLog(t('agent.settingsSaved'))
  }

  async function reconcileStateAfterFailure() {
    if (!bridge?.agent) return
    try {
      const stateRes = await bridge.agent({ kind: 'getState' })
      if (stateRes.status === 'ok') {
        setView(stateRes.value as AgentSessionView)
        return
      }
    } catch {
      // fall back to local running-state release below
    }
    updateLiveState(prev =>
      prev.view && prev.view.state === 'running'
        ? { ...prev, view: { ...prev.view, state: 'idle', activeRunId: null }, streamingText: '', streamingCalls: [] }
        : prev,
    )
  }

  async function sendMessage(textToSend = draft) {
    const trimmed = textToSend.trim()
    if (!bridge?.agent || !trimmed || isRunning) return
    if (view && !view.provider.ready) {
      setSettingsOpen(true)
      setAgentError(t('agent.needConfig'))
      return
    }
    setDraft('')
    updateLiveState(prev => ({ ...prev, agentError: null, streamingText: '', streamingCalls: [] }))
    setSubmitting(true)
    try {
      const res = await bridge.agent({ kind: 'send', message: trimmed, context: uiContextPayload })
      if (res.status === 'error') {
        setAgentError(res.message)
        setDraft(trimmed)
        onLog(res.message)
        await reconcileStateAfterFailure()
      } else {
        setView(res.value as AgentSessionView)
      }
    } catch {
      setAgentError(t('app.operationFailed'))
      await reconcileStateAfterFailure()
    } finally {
      setSubmitting(false)
      updateLiveState(prev => ({ ...prev, streamingText: '', streamingCalls: [] }))
    }
  }

  async function handleApproval(decision: 'allow' | 'deny') {
    if (!bridge?.agent || !view?.pendingApproval || isRunning) return
    setAgentError(null)
    setSubmitting(true)
    try {
      const res = await bridge.agent({
        kind: 'resolveApproval',
        toolCallId: view.pendingApproval.toolCallId,
        decision,
        context: uiContextPayload,
      })
      if (res.status === 'error') {
        setAgentError(res.message)
        onLog(res.message)
        await reconcileStateAfterFailure()
      } else {
        setView(res.value as AgentSessionView)
      }
    } catch {
      setAgentError(t('app.operationFailed'))
      await reconcileStateAfterFailure()
    } finally {
      setSubmitting(false)
      updateLiveState(prev => ({ ...prev, streamingText: '', streamingCalls: [] }))
    }
  }

  async function handleResume() {
    if (!bridge?.agent || !view?.resumableRunId || isRunning) return
    setAgentError(null)
    setSubmitting(true)
    try {
      const res = await bridge.agent({
        kind: 'resume',
        runId: view.resumableRunId,
        context: uiContextPayload,
      })
      if (res.status === 'error') {
        setAgentError(res.message)
        onLog(res.message)
        await reconcileStateAfterFailure()
      } else {
        setView(res.value as AgentSessionView)
      }
    } catch {
      setAgentError(t('app.operationFailed'))
      await reconcileStateAfterFailure()
    } finally {
      setSubmitting(false)
      updateLiveState(prev => ({ ...prev, streamingText: '', streamingCalls: [] }))
    }
  }

  async function handleStop() {
    if (!bridge?.agent) return
    try {
      const res = await bridge.agent({ kind: 'abort' })
      if (res.status === 'ok' && res.value && typeof res.value === 'object' && 'view' in (res.value as Record<string, unknown>)) {
        const nextView = (res.value as { view?: AgentSessionView }).view
        if (nextView) {
          setView(nextView)
          return
        }
      }
    } catch {
      // fall through to stale-state reconciliation if no request is in flight
    }
    if (!submitting) {
      await reconcileStateAfterFailure()
    }
  }

  async function handleNewChat() {
    if (!bridge?.agent || isRunning) return
    setAgentError(null)
    const res = await bridge.agent({ kind: 'newSession' })
    if (res.status === 'ok') setView(res.value as AgentSessionView)
    else setAgentError(res.message)
  }

  async function handleSelectSession(sessionId: string) {
    if (!bridge?.agent || isRunning) return
    setAgentError(null)
    const res = await bridge.agent({ kind: 'selectSession', sessionId })
    if (res.status === 'ok') setView(res.value as AgentSessionView)
    else setAgentError(res.message)
  }

  async function handleToggleAutoApprove() {
    if (!bridge?.agent || isRunning) return
    setAgentError(null)
    const next = !(view?.autoApprove ?? true)
    const res = await bridge.agent({ kind: 'setAutoApprove', autoApprove: next })
    if (res.status === 'ok') setView(res.value as AgentSessionView)
    else setAgentError(res.message)
  }

  async function handleCompactContext() {
    if (!bridge?.agent || isRunning) return
    setAgentError(null)
    const res = await bridge.agent({ kind: 'compact' })
    if (res.status === 'ok') setView(res.value as AgentSessionView)
    else setAgentError(res.message)
  }

  function formatCompactTokenCount(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`
    if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`
    return String(n)
  }

  const pinnedResource = agentContext.pinnedResource

  const renderedHistoryItems = useMemo(
    () =>
      view?.items.map(item => {
        if (item.kind === 'user') {
          return (
            <article key={item.id} className="agent-msg agent-msg-user">
              <header>{t('agent.roleUser')}</header>
              <div className="agent-msg-body"><RichTextWithJsonFold text={item.content} /></div>
            </article>
          )
        }
        if (item.kind === 'assistant') {
          return (
            <article key={item.id} className="agent-msg agent-msg-assistant">
              <header>{t('agent.roleAssistant')}</header>
              {item.content && <div className="agent-msg-body"><RichTextWithJsonFold text={item.content} /></div>}
              {item.toolCalls && item.toolCalls.length > 0 && (
                <div className="agent-tool-chips">
                  {item.toolCalls.map(tc => (
                    <JsonFold
                      key={tc.id}
                      compact
                      className="agent-tool-chip"
                      label={`⚙ ${tc.name}`}
                      rawText={tc.arguments}
                      prettifyRaw
                    />
                  ))}
                </div>
              )}
            </article>
          )
        }
        if (item.kind === 'tool_result') {
          return (
            <details key={item.id} className={`agent-tool-result ${item.success ? 'ok' : 'err'}`}>
              <summary>
                <span>{item.success ? '✓' : '✕'} {item.toolName}</span>
              </summary>
              <div className="agent-tool-result-body"><RichTextWithJsonFold text={item.message} /></div>
            </details>
          )
        }
        return (
          <div key={item.id} className={`agent-note agent-note-${item.tone}`}>
            <RichTextWithJsonFold text={item.text} />
          </div>
        )
      }) ?? null,
    [view?.items, t],
  )

  return (
    <div className="inspector-content agent-dock" data-agent-dock="ready">
      <div className="agent-topbar">
        <select
          aria-label={t('agent.sessionSelect')}
          className="agent-session-select"
          disabled={isRunning || !view?.sessions.length}
          value={view?.sessionId ?? ''}
          onChange={e => void handleSelectSession(e.target.value)}
        >
          {view?.sessions.length ? (
            view.sessions.map(s => (
              <option key={s.sessionId} value={s.sessionId}>
                {s.title} ({s.entryCount})
              </option>
            ))
          ) : (
            <option value="">{projectName ?? 'Workbench'}</option>
          )}
        </select>
        <button type="button" className="agent-icon-btn" disabled={isRunning} onClick={() => void handleNewChat()}>
          + {t('agent.newChat')}
        </button>
        <button
          type="button"
          className="agent-icon-btn"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen(open => !open)}
        >
          ⚙ {t('agent.settings')}
        </button>
      </div>

      <div className="agent-meta-strip">
        <span className="badge">
          {view?.scopeMode === 'project' ? t('agent.scopeProject') : t('agent.scopeWorkbench')}
        </span>
        <button
          type="button"
          className={`agent-provider-pill ${(view?.autoApprove ?? true) ? 'ready' : 'warn'}`}
          disabled={isRunning}
          title={t('agent.autoApproveTitle')}
          onClick={() => void handleToggleAutoApprove()}
        >
          {(view?.autoApprove ?? true) ? `⚡ ${t('agent.autoApproveOn')}` : `🛡 ${t('agent.autoApproveOff')}`}
        </button>
        <button
          type="button"
          className={`agent-provider-pill ${view?.provider.ready ? 'ready' : 'warn'}`}
          onClick={() => setSettingsOpen(open => !open)}
        >
          {view?.provider.ready
            ? `${view.provider.provider === 'anthropic' ? 'Anthropic' : view.provider.provider === 'ollama' ? 'Ollama' : 'OpenAI'} · ${view.provider.model}`
            : t('agent.needConfig')}
        </button>
        {view?.contextStatus && (
          <button
            type="button"
            className="agent-provider-pill ready"
            disabled={isRunning || view.items.length === 0}
            title={t('agent.compactContextTitle')}
            onClick={() => void handleCompactContext()}
          >
            {`${formatCompactTokenCount(view.contextStatus.estimatedUsedTokens)} / ${formatCompactTokenCount(view.contextStatus.contextTokens)}${view.contextStatus.compactionCount > 0 ? ` · ${t('agent.contextCompactedBadge', { count: view.contextStatus.compactionCount })}` : ''} · ${t('agent.compactContext')}`}
          </button>
        )}
      </div>

      {settingsOpen && (
        <div className="agent-settings-card">
          <label>
            {t('agent.providerLabel')}
            <select
              value={providerKind}
              disabled={isRunning}
              onChange={e => switchProviderTab(e.target.value as AgentProviderKind)}
            >
              <option value="openai_compatible">{t('agent.provider.openai_compatible')}</option>
              <option value="anthropic">{t('agent.provider.anthropic')}</option>
              <option value="ollama">{t('agent.provider.ollama')}</option>
            </select>
          </label>
          <label>
            {t('agent.baseUrl')}
            <input
              type="url"
              value={baseUrl}
              disabled={isRunning}
              onChange={e => setBaseUrl(e.target.value)}
            />
          </label>
          <label>
            {t('agent.model')}
            <input
              type="text"
              value={model}
              disabled={isRunning}
              onChange={e => setModel(e.target.value)}
            />
          </label>
          <label>
            {t('agent.contextTokens')}
            <input
              type="text"
              inputMode="numeric"
              placeholder="1000000"
              value={contextTokens}
              disabled={isRunning}
              onChange={e => setContextTokens(e.target.value)}
            />
            <div className="agent-settings-actions">
              <button type="button" className="agent-mini-btn" disabled={isRunning} onClick={() => setContextTokens('128000')}>128K</button>
              <button type="button" className="agent-mini-btn" disabled={isRunning} onClick={() => setContextTokens('256000')}>256K</button>
              <button type="button" className="agent-mini-btn" disabled={isRunning} onClick={() => setContextTokens('1000000')}>1M</button>
            </div>
          </label>
          <label>
            {t('agent.maxOutputTokens')}
            <input
              type="text"
              inputMode="numeric"
              placeholder="32768"
              value={maxOutputTokens}
              disabled={isRunning}
              onChange={e => setMaxOutputTokens(e.target.value)}
            />
          </label>
          <label>
            {t('agent.apiKey')}
            <input
              type="password"
              autoComplete="off"
              placeholder={providerKind === 'ollama' ? t('agent.apiKeyOllamaHint') : t('agent.apiKeyPlaceholder')}
              value={apiKeyDraft}
              disabled={isRunning}
              onChange={e => setApiKeyDraft(e.target.value)}
            />
          </label>
          {activeProfile?.hasApiKey && (
            <small className="agent-key-hint">
              {t('agent.keySavedMask', { mask: activeProfile.maskedApiKey })}
            </small>
          )}
          {view && !view.provider.encryptionAvailable && (
            <small className="agent-key-hint warning">{t('agent.keyMemoryOnly')}</small>
          )}
          <div className="agent-settings-actions">
            <button type="button" className="primary" disabled={isRunning} onClick={() => void saveProvider(false)}>
              {t('agent.saveSettings')}
            </button>
            {activeProfile?.hasApiKey && (
              <button type="button" disabled={isRunning} onClick={() => void saveProvider(true)}>
                {t('agent.clearKey')}
              </button>
            )}
          </div>
        </div>
      )}

      <details className="agent-context-drawer">
        <summary>
          <span>{t('agent.contextDrawer')}</span>
          <strong>{projectName ?? t('common.none')}</strong>
        </summary>
        <div className="agent-context-body">
          <div className="inspector-row"><span>{t('agent.ctxProject')}</span><strong>{projectName ?? t('common.none')}</strong></div>
          <div className="inspector-row"><span>{t('agent.ctxSelected')}</span><strong>{agentContext.activeProject?.selectedEntityId ?? t('common.none')}</strong></div>
          <div className="inspector-row">
            <span>{t('agent.ctxResource')}</span>
            <strong>{pinnedResource ? `${pinnedResource.id} (${pinnedResource.title})` : t('common.none')}</strong>
          </div>
          {pinnedResource && (
            <button type="button" className="agent-mini-btn" onClick={onUnpinResource}>{t('agent.unpin')}</button>
          )}
          <div className="inspector-row"><span>{t('agent.ctxRun')}</span><strong>{agentContext.latestRun ? `exit ${agentContext.latestRun.exitCode ?? '?'}` : t('common.none')}</strong></div>
          <div className="agent-actions">
            <button type="button" disabled={busy || isRunning} onClick={onOpenBriefWizard}>{t('agent.editBrief')}</button>
            <button type="button" disabled={busy || isRunning} onClick={onMatchBrief}>{t('agent.matchBrief')}</button>
            <button type="button" onClick={onCopyPrompt}>{t('agent.copyBrief')}</button>
          </div>
          <div className="agent-prompt-preview"><RichTextWithJsonFold text={agentPromptText} /></div>
        </div>
      </details>

      <div className="agent-chat-stream" role="log" aria-live="polite">
        {(!view || view.items.length === 0) && !isRunning ? (
          <div className="agent-empty">
            <h2>{t('agent.title')}</h2>
            <p className="inspector-callout">{t('agent.emptyHint')}</p>
            <div className="agent-starters">
              <button type="button" disabled={busy} onClick={() => void sendMessage(t('agent.quickInspect'))}>
                {t('agent.quickInspect')}
              </button>
              <button type="button" disabled={busy} onClick={() => void sendMessage(t('agent.quickSearch'))}>
                {t('agent.quickSearch')}
              </button>
              <button type="button" disabled={busy} onClick={() => void sendMessage(t('agent.quickSimulate'))}>
                {t('agent.quickSimulate')}
              </button>
            </div>
          </div>
        ) : (
          renderedHistoryItems
        )}

        {isRunning && (
          <article className="agent-msg agent-msg-assistant streaming">
            <header>{t('agent.roleAssistant')}</header>
            {streamingText ? (
              <div className="agent-msg-body"><RichTextWithJsonFold text={streamingText} isStreaming /></div>
            ) : streamingCalls.length === 0 ? (
              <div className="agent-thinking">{t('agent.thinking')}</div>
            ) : null}
            {streamingCalls.length > 0 && (
              <div className="agent-tool-chips">
                {streamingCalls.map(tc => (
                  <div key={tc.id} className="agent-tool-running">
                    {t('agent.toolCalling', { name: tc.name })}
                  </div>
                ))}
              </div>
            )}
          </article>
        )}

        {view?.pendingApproval && (
          <section
            className="agent-approval-card"
            aria-label={t(
              view.pendingApproval.proposal?.kind === 'prepare_runtime'
                ? 'agent.approvalRuntimeTitle'
                : view.pendingApproval.proposal?.kind === 'load_resource' || view.pendingApproval.proposal?.kind === 'apply_design'
                  ? 'agent.approvalDesignTitle'
                  : 'agent.approvalTitle',
            )}
          >
            <div className="agent-approval-head">
              <strong>
                {t(
                  view.pendingApproval.proposal?.kind === 'prepare_runtime'
                    ? 'agent.approvalRuntimeTitle'
                    : view.pendingApproval.proposal?.kind === 'load_resource' || view.pendingApproval.proposal?.kind === 'apply_design'
                      ? 'agent.approvalDesignTitle'
                      : 'agent.approvalTitle',
                )}
              </strong>
              <code>{view.pendingApproval.toolName}</code>
            </div>
            <p className="agent-approval-summary">
              {view.pendingApproval.proposal?.summary ?? view.pendingApproval.reason}
            </p>
            {view.pendingApproval.proposal?.scopeNote && (
              <p className="agent-approval-scope">{view.pendingApproval.proposal.scopeNote}</p>
            )}
            {view.pendingApproval.proposal?.fields && view.pendingApproval.proposal.fields.length > 0 && (
              <table className="agent-diff-table">
                <thead>
                  <tr>
                    <th>{t('agent.approvalField')}</th>
                    <th>{t('agent.approvalBefore')}</th>
                    <th>{t('agent.approvalAfter')}</th>
                  </tr>
                </thead>
                <tbody>
                  {view.pendingApproval.proposal.fields.map((f, idx) => (
                    <tr key={idx}>
                      <td>{f.label}</td>
                      <td>
                        {isCollapsibleJsonString(f.before, 32) ? (
                          <JsonFold compact label={t('json.blockLabel')} rawText={f.before} prettifyRaw />
                        ) : (
                          <code>{f.before}</code>
                        )}
                      </td>
                      <td>
                        {isCollapsibleJsonString(f.after, 32) ? (
                          <JsonFold compact label={t('json.blockLabel')} rawText={f.after} prettifyRaw />
                        ) : (
                          <code>{f.after}</code>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {view.pendingApproval.proposal?.warning && (
              <p className="agent-approval-warn">{view.pendingApproval.proposal.warning}</p>
            )}
            {view.pendingApproval.proposal?.auditDetails && (
              <JsonFold
                compact
                className="agent-audit-details"
                label={t('agent.approvalAuditToggle')}
                rawText={view.pendingApproval.proposal.auditDetails}
                verbatim
                resetKey={view.pendingApproval.toolCallId}
              />
            )}
            {view.staleBindingConflict && (
              <p className="agent-approval-warn">{t('agent.approvalStale')}</p>
            )}
            <div className="agent-approval-actions">
              <button
                type="button"
                className="primary"
                disabled={isRunning || view.staleBindingConflict}
                onClick={() => void handleApproval('allow')}
              >
                {t(
                  view.pendingApproval.proposal?.kind === 'prepare_runtime'
                    ? 'agent.approveRuntime'
                    : !projectName && (view.pendingApproval.proposal?.kind === 'load_resource' || view.pendingApproval.proposal?.kind === 'apply_design')
                      ? 'agent.approveNewProject'
                      : 'agent.approve',
                )}
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => void handleApproval('deny')}
              >
                {t('agent.deny')}
              </button>
            </div>
          </section>
        )}

        {view?.resumableRunId && !view.pendingApproval && !isRunning && (
          <div className="agent-resume-banner">
            <span>{t('agent.interruptedBanner')}</span>
            <button type="button" onClick={() => void handleResume()}>{t('agent.resume')}</button>
          </div>
        )}

        {view?.state === 'interrupted' && view.staleBindingConflict && !view.pendingApproval && !isRunning && (
          <div className="agent-note agent-note-warning">
            {t('agent.interruptedStaleBanner')}
          </div>
        )}

        {agentError && <div className="agent-note agent-note-error">{agentError}</div>}
        <div ref={streamEndRef} />
      </div>

      <form
        className="agent-composer"
        onSubmit={e => {
          e.preventDefault()
          void sendMessage()
        }}
      >
        <textarea
          rows={2}
          placeholder={t('agent.inputPlaceholder')}
          value={draft}
          disabled={isRunning}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void sendMessage()
            }
          }}
        />
        {isRunning ? (
          <button type="button" className="agent-stop-btn" onClick={() => void handleStop()}>
            ■ {t('agent.stop')}
          </button>
        ) : (
          <button type="submit" className="primary" disabled={!draft.trim() || busy}>
            {t('agent.send')}
          </button>
        )}
      </form>
    </div>
  )
}
