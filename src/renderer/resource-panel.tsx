import { ResourcePreview, type ResourcePreviewTab } from './resource-preview'
import { JsonFold } from './json-fold'
import { LensCompareMatrix, ScientificInteropAndAssemblyWorkbench } from './interop-modulator-view'
import { useI18n } from './i18n'
import type { MessageKey } from '../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import type { ProjectBridge, ProjectResult, ServiceResult } from '../shared/contracts'
import type { InteropRequest, LensRangeFilter, LensSearchRequest, LensSortOrder } from '../shared/interop'
import type { PinnedResourceRef, VisualLensCriteriaPatch } from '../shared/agent-context'

export interface ResourcePanelState {
  discovery: any
  answer: any
  preview: any
  selectedCandidate: any
  previewTab: ResourcePreviewTab
  keyword: string
  designType: string
  imageFormat: string
  structure: string
  application: string
  band: string
  eflMin: string
  eflMax: string
  targetEfl: string
  fNumberMax: string
  ttlMax: string
  sort: LensSortOrder
  includeUnconfirmed: boolean
  filters: string
  where: string
  cursorHistory: (string | null)[]
  caseQuery: string
  caseCategory: 'all' | 'lens' | 'free-space'
}

export function createInitialResourceState(): ResourcePanelState {
  return {
    discovery: null,
    answer: null,
    preview: null,
    selectedCandidate: null,
    previewTab: 'native',
    keyword: '',
    designType: '',
    imageFormat: '',
    structure: '',
    application: '',
    band: '',
    eflMin: '',
    eflMax: '',
    targetEfl: '',
    fNumberMax: '',
    ttlMax: '',
    sort: 'relevance',
    includeUnconfirmed: false,
    filters: '',
    where: '',
    cursorHistory: [null],
    caseQuery: '',
    caseCategory: 'all',
  }
}

export function projectConfigurations(text?: string): { configurations: { configuration_id: string }[]; state: Extract<MessageKey, 'resources.noConfigurations'> | null } {
  try {
    const value = text ? JSON.parse(text) : null
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.configurations)) return { configurations: [], state: 'resources.noConfigurations' }
    const configurations = value.configurations.filter((entry: any) => entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.configuration_id === 'string')
    return { configurations, state: configurations.length ? null : 'resources.noConfigurations' }
  } catch { return { configurations: [], state: 'resources.noConfigurations' } }
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : undefined
}

export function buildLensSearchRequest(state: ResourcePanelState, cursor: string | null = null): LensSearchRequest {
  const facetFilters: string[] = []
  if (state.designType) facetFilters.push(`design_type=${state.designType}`)
  if (state.imageFormat) facetFilters.push(`image_format=${state.imageFormat}`)
  if (state.structure) facetFilters.push(`structure=${state.structure}`)
  if (state.application) facetFilters.push(`application=${state.application}`)
  if (state.band) facetFilters.push(`band=${state.band}`)
  for (const extra of state.filters.split('\n').map(s => s.trim()).filter(Boolean)) {
    if (!facetFilters.includes(extra)) facetFilters.push(extra)
  }

  const ranges: LensRangeFilter[] = []
  const eflMin = parseOptionalNumber(state.eflMin)
  const eflMax = parseOptionalNumber(state.eflMax)
  if (eflMin !== undefined || eflMax !== undefined) {
    const lo = eflMin !== undefined && eflMax !== undefined && eflMin > eflMax ? eflMax : eflMin
    const hi = eflMin !== undefined && eflMax !== undefined && eflMin > eflMax ? eflMin : eflMax
    ranges.push({ fact: 'first_order.effective_focal_length_mm', ...(lo !== undefined ? { min: lo } : {}), ...(hi !== undefined ? { max: hi } : {}) })
  }
  const fMax = parseOptionalNumber(state.fNumberMax)
  if (fMax !== undefined && fMax > 0) ranges.push({ fact: 'aperture.entrance_pupil_f_number', max: fMax })
  const ttlMax = parseOptionalNumber(state.ttlMax)
  if (ttlMax !== undefined && ttlMax > 0) ranges.push({ fact: 'first_order.total_track_mm', max: ttlMax })

  const targetVal = parseOptionalNumber(state.targetEfl)
  const targetEfl = targetVal !== undefined && targetVal > 0 ? { value: targetVal, tolerance: Math.max(1, Number((targetVal * 0.15).toFixed(2))) } : null
  const where = state.where.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 8)

  return {
    kind: 'search',
    filters: facetFilters.slice(0, 8),
    where,
    ...(state.keyword.trim() ? { query: state.keyword.trim().slice(0, 200) } : {}),
    ...(ranges.length ? { ranges } : {}),
    ...(targetEfl ? { targetEfl } : {}),
    ...(state.sort !== 'relevance' ? { sort: state.sort } : {}),
    includeUnconfirmed: state.includeUnconfirmed,
    ...(cursor ? { cursor } : {}),
  }
}

export const AUTO_DISCOVER_RETRY_DELAYS_MS = [400, 800, 1600, 3200, 5000] as const

export interface AutoDiscoverSchedulerOptions {
  invokeDiscover: () => Promise<ServiceResult | ProjectResult>
  onSuccess: (value: unknown) => void
  onBusyRetryScheduled?: (attempt: number, delayMs: number) => void
  onBusyExhausted?: (message: string) => void
  onError: (message: string) => void
  onInFlightChange?: (inFlight: boolean) => void
  retryDelaysMs?: readonly number[]
}

export interface AutoDiscoverScheduler {
  start(): void
  cancel(): void
}

export function createAutoDiscoverScheduler(options: AutoDiscoverSchedulerOptions): AutoDiscoverScheduler {
  const delays = options.retryDelaysMs ?? AUTO_DISCOVER_RETRY_DELAYS_MS
  let started = false
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const runAttempt = async (attempt: number): Promise<void> => {
    if (cancelled) return
    options.onInFlightChange?.(true)
    let scheduledNext = false
    try {
      const res = await options.invokeDiscover()
      if (cancelled) return
      if (res.status === 'ok' && 'value' in res) {
        clearTimer()
        options.onSuccess(res.value)
        return
      }
      if (res.status === 'error') {
        const isBusy = 'code' in res && res.code === 'BUSY'
        if (isBusy) {
          if (attempt < delays.length) {
            const delayMs = delays[attempt]!
            scheduledNext = true
            options.onBusyRetryScheduled?.(attempt + 1, delayMs)
            timer = setTimeout(() => {
              timer = null
              void runAttempt(attempt + 1)
            }, delayMs)
          } else {
            options.onBusyExhausted?.(res.message)
          }
          return
        }
        options.onError(res.message)
      }
    } catch (err) {
      if (!cancelled) {
        options.onError(err instanceof Error ? err.message : 'Resource discovery failed.')
      }
    } finally {
      if (!cancelled) {
        options.onInFlightChange?.(false)
      } else if (!scheduledNext) {
        clearTimer()
      }
    }
  }

  return {
    start() {
      if (started || cancelled) return
      started = true
      void runAttempt(0)
    },
    cancel() {
      cancelled = true
      clearTimer()
      options.onInFlightChange?.(false)
    },
  }
}

function formatFactNumber(fact: any, decimals = 2): string | null {
  const value = fact && typeof fact === 'object' ? fact.value : fact
  return typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(decimals)).toString() : null
}

export function ResourcePanel({
  bridge,
  busy,
  onBusy,
  onProject,
  onLog,
  onOpenedCopy,
  projectKey,
  text,
  persistedState,
  onStateChange,
  onPinResource,
  pendingPreset,
  onPresetConsumed,
}: {
  bridge?: ProjectBridge
  busy: boolean
  onBusy: (v: boolean) => void
  onProject: (v: ProjectResult) => void
  onLog: (v: string) => void
  onOpenedCopy: () => void
  projectKey?: string | null
  text?: string
  persistedState?: ResourcePanelState
  onStateChange?: (updater: (prev: ResourcePanelState) => ResourcePanelState) => void
  onPinResource?: (ref: PinnedResourceRef) => void
  pendingPreset?: { kind: 'lenses'; patch: VisualLensCriteriaPatch } | { kind: 'cases' } | { kind: 'import' } | null
  onPresetConsumed?: () => void
}) {
  const { t } = useI18n()
  const [fallbackState, setFallbackState] = useState<ResourcePanelState>(createInitialResourceState)
  const state = persistedState ?? fallbackState
  const updateState = (updater: (prev: ResourcePanelState) => ResourcePanelState) => {
    if (onStateChange) onStateChange(updater)
    else setFallbackState(updater)
  }

  const [localStatus, setLocalStatus] = useState<string | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const [configuration, setConfiguration] = useState('')
  const [compareRefs, setCompareRefs] = useState<string[]>([])
  const [comparisonData, setComparisonData] = useState<any>(null)
  const [autoDiscovering, setAutoDiscovering] = useState(false)
  const autoDiscoverSchedulerRef = useRef<AutoDiscoverScheduler | null>(null)
  const casesSectionRef = useRef<HTMLHeadingElement>(null)
  const panelBusy = busy || autoDiscovering

  const { discovery, answer, preview, selectedCandidate, previewTab } = state
  const candidates = Array.isArray(answer?.result?.candidates) ? answer.result.candidates : []
  const pageInfo = answer?.result?.page
  const totalInfo = answer?.result?.total
  const currentPage = state.cursorHistory.length
  const nextCursor: string | null = typeof pageInfo?.next_cursor === 'string' ? pageInfo.next_cursor : null
  const { configurations, state: configurationState } = projectConfigurations(text)

  async function call(v: InteropRequest, nextCursorHistory?: (string | null)[]) {
    if (v.kind === 'inspect') {
      const candidate = candidates.find((c: any) => c.record_id === v.id && (c.configuration_id ?? null) === v.configuration)
      if (candidate) { await openPreview(candidate); return }
    }
    if (!bridge) { const message = t('resources.bridgeMissing'); setLocalError(message); onLog(message); return }
    if (panelBusy) { const message = t('resources.busy'); setLocalStatus(message); onLog(message); return }
    if (v.kind === 'discover') {
      autoDiscoverSchedulerRef.current?.cancel()
      autoDiscoverSchedulerRef.current = null
    }
    setLocalStatus(v.kind === 'search' ? t('resources.searching') : t('resources.working'))
    setLocalError(null)
    if (v.kind === 'search') {
      updateState(prev => ({ ...prev, answer: null, preview: null, selectedCandidate: null, ...(nextCursorHistory ? { cursorHistory: nextCursorHistory } : {}) }))
    }
    if (['case', 'import'].includes(v.kind)) updateState(prev => ({ ...prev, preview: null }))
    onBusy(true)
    try {
      const r = await bridge.interop(v)
      if (r.status === 'error') { setLocalStatus(null); setLocalError(r.message); onLog(r.message) }
      else if (r.status === 'cancelled') { setLocalStatus(t('resources.cancelled')) }
      else if (r.status === 'ok') {
        setLocalStatus(null)
        if ('project' in r) {
          setLocalStatus(t('resources.projectOpened'))
          onOpenedCopy()
          window.dispatchEvent(new Event('rimeoptics:project-opened'))
          onProject(r)
          updateState(prev => ({ ...prev, selectedCandidate: null, preview: null }))
        } else if (v.kind === 'discover') {
          updateState(prev => ({ ...prev, discovery: r.value }))
          setLocalStatus(t('resources.loaded'))
        } else if (v.kind === 'search') {
          const list = Array.isArray((r.value as any)?.result?.candidates) ? (r.value as any).result.candidates : []
          updateState(prev => ({ ...prev, answer: r.value }))
          setLocalStatus(t('resources.searchComplete', { count: list.length }))
        } else if (['case', 'import'].includes(v.kind)) {
          if (!(r.value as any)?.token || typeof (r.value as any)?.native !== 'string') throw new Error(t('resources.invalidPreview'))
          updateState(prev => ({ ...prev, preview: r.value, previewTab: 'native', selectedCandidate: v.kind === 'case' ? prev.selectedCandidate : null }))
          setLocalStatus(v.kind === 'import' ? t('resources.imported') : t('resources.previewLoaded'))
        } else if (v.kind === 'saveNative') {
          setLocalStatus(t('resources.savedNative'))
        } else if (v.kind === 'copy') {
          setLocalStatus(t('resources.projectOpened'))
        } else if (v.kind === 'export') {
          updateState(prev => ({ ...prev, answer: r.value }))
          setLocalStatus(t('resources.exported'))
        } else if (v.kind === 'compareLenses') {
          setComparisonData(r.value)
          setLocalStatus(t('resources.loaded'))
        } else {
          updateState(prev => ({ ...prev, answer: r.value }))
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : t('resources.failed')
      setLocalStatus(null); setLocalError(message); onLog(message)
    } finally { onBusy(false) }
  }

  const openPreview = async (candidate: any) => {
    updateState(prev => ({ ...prev, selectedCandidate: candidate, preview: null }))
    setLocalError(null); setLocalStatus(t('resources.working')); onBusy(true)
    try {
      if (!bridge) throw new Error(t('resources.bridgeMissing'))
      const response = await bridge.interop({ kind: 'inspect', id: candidate.record_id, configuration: candidate.configuration_id ?? null })
      if (response.status === 'error') throw new Error(response.message)
      if (response.status === 'cancelled') { setLocalStatus(t('resources.cancelled')); return }
      if (!('value' in response)) throw new Error(t('resources.invalidPreview'))
      const value = response.value as any
      if (!value?.token || typeof value.native !== 'string') throw new Error(t('resources.invalidPreview'))
      updateState(prev => ({ ...prev, preview: value, previewTab: 'native' }))
      setLocalStatus(t('resources.previewLoaded'))
    } catch (e) {
      const message = e instanceof Error ? e.message : t('resources.failed')
      setLocalError(message); setLocalStatus(null); onLog(message)
    } finally { onBusy(false) }
  }

  const executeSearch = (overrideState?: ResourcePanelState, cursor: string | null = null, history: (string | null)[] = [null]) => {
    const effective = overrideState ?? state
    void call(buildLensSearchRequest(effective, cursor), history)
  }

  const applyPreset = (patch: VisualLensCriteriaPatch) => {
    const base: ResourcePanelState = {
      ...state,
      keyword: patch.keyword ?? '',
      designType: patch.designType ?? '',
      imageFormat: patch.imageFormat ?? '',
      structure: patch.structure ?? '',
      application: patch.application ?? '',
      band: patch.band ?? '',
      eflMin: patch.eflMin ?? '',
      eflMax: patch.eflMax ?? '',
      targetEfl: patch.targetEfl ?? '',
      fNumberMax: patch.fNumberMax ?? '',
      ttlMax: patch.ttlMax ?? '',
      sort: patch.sort ?? 'relevance',
      filters: '',
      where: '',
      cursorHistory: [null],
    }
    updateState(() => base)
    if (bridge && !panelBusy) executeSearch(base, null, [null])
  }

  const hasDiscovery = Boolean(discovery)
  const discoveryBridgeRef = useRef({ updateState, t, onLog })
  discoveryBridgeRef.current = { updateState, t, onLog }

  useEffect(() => {
    if (!bridge || hasDiscovery) {
      autoDiscoverSchedulerRef.current?.cancel()
      autoDiscoverSchedulerRef.current = null
      return
    }
    const scheduler = createAutoDiscoverScheduler({
      invokeDiscover: () => bridge.interop({ kind: 'discover' }),
      onInFlightChange: inFlight => setAutoDiscovering(inFlight),
      onSuccess: value => {
        discoveryBridgeRef.current.updateState(prev => ({ ...prev, discovery: value }))
        setLocalError(null)
        setLocalStatus(discoveryBridgeRef.current.t('resources.loaded'))
      },
      onBusyRetryScheduled: () => {
        setLocalError(null)
        setLocalStatus(discoveryBridgeRef.current.t('resources.busy'))
      },
      onBusyExhausted: () => {
        setLocalError(null)
        setLocalStatus(discoveryBridgeRef.current.t('resources.busy'))
      },
      onError: message => {
        setLocalStatus(null)
        setLocalError(message)
        discoveryBridgeRef.current.onLog(message)
      },
    })
    autoDiscoverSchedulerRef.current = scheduler
    scheduler.start()
    return () => {
      scheduler.cancel()
      if (autoDiscoverSchedulerRef.current === scheduler) {
        autoDiscoverSchedulerRef.current = null
      }
    }
  }, [bridge, hasDiscovery])

  useEffect(() => {
    if (!pendingPreset || panelBusy) return
    const current = pendingPreset
    onPresetConsumed?.()
    if (current.kind === 'lenses') applyPreset(current.patch)
    else if (current.kind === 'cases') casesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    else if (current.kind === 'import') void call({ kind: 'import' })
  }, [pendingPreset, panelBusy])

  const fieldEntries: [string, any][] = discovery?.fields?.result?.fields ? Object.entries(discovery.fields.result.fields) : []
  const allCases: any[] = Array.isArray(discovery?.cases?.cases) ? discovery.cases.cases : []
  const filteredCases = allCases.filter(c => {
    if (state.caseCategory !== 'all' && c.class !== state.caseCategory) return false
    const q = state.caseQuery.trim().toLowerCase()
    if (!q) return true
    const hay = [c.name, c.title, c.summary, c.class, ...(c.domain ?? []), ...(c.tags ?? [])].join(' ').toLowerCase()
    return q.split(/\s+/).every(tok => hay.includes(tok))
  })

  return (
    <section className="runtime resources-panel">
      <div className="resources-top-bar">
        <div>
          <h1>{t('resources.title')}</h1>
          <p className="resources-intro">{t('resources.offline')} <strong>{t('resources.unconfirmed')}</strong>{t('resources.discoveryHelp')}</p>
        </div>
        <div className="actions">
          <button disabled={panelBusy} onClick={() => void call({ kind: 'discover' })}>{t('resources.load')}</button>
          <button disabled={panelBusy} onClick={() => void call({ kind: 'import' })}>{t('resources.import')}</button>
        </div>
      </div>

      {localStatus && <p role="status" className="resource-status">{localStatus}</p>}
      {localError && <p role="alert" className="resource-error">{t('resources.errorPrefix')} {localError}</p>}

      <div className="resource-search-box">
        <h2>{t('resources.searchTitle')}</h2>

        <div className="keyword-row">
          <label className="keyword-field">
            <span>{t('resources.keyword')}</span>
            <input
              type="search"
              aria-label={t('resources.keywordAria')}
              value={state.keyword}
              placeholder={t('resources.keywordPlaceholder')}
              onChange={e => updateState(prev => ({ ...prev, keyword: e.target.value }))}
              onKeyDown={e => { if (e.key === 'Enter' && !panelBusy) { e.preventDefault(); executeSearch(undefined, null, [null]) } }}
            />
          </label>
          <div className="keyword-actions">
            <button className="primary" disabled={panelBusy} onClick={() => executeSearch(undefined, null, [null])}>{t('resources.search')}</button>
            <button
              type="button"
              disabled={panelBusy}
              onClick={() => updateState(prev => ({
                ...prev,
                keyword: '', designType: '', imageFormat: '', structure: '', application: '', band: '',
                eflMin: '', eflMax: '', targetEfl: '', fNumberMax: '', ttlMax: '', sort: 'relevance',
                includeUnconfirmed: false, filters: '', where: '', cursorHistory: [null],
              }))}
            >
              {t('resources.reset')}
            </button>
          </div>
        </div>

        <div className="preset-bar">
          <span className="preset-label">{t('resources.presets')}</span>
          <button type="button" className="chip" disabled={panelBusy} onClick={() => applyPreset({ designType: 'camera_lens', imageFormat: 'full_frame', eflMin: '45', eflMax: '58', targetEfl: '50', fNumberMax: '2.0' })}>{t('resources.preset50')}</button>
          <button type="button" className="chip" disabled={panelBusy} onClick={() => applyPreset({ designType: 'camera_lens', eflMax: '24', sort: 'efl_asc' })}>{t('resources.presetWide')}</button>
          <button type="button" className="chip" disabled={panelBusy} onClick={() => applyPreset({ designType: 'camera_lens', structure: 'fixed_focal_length', eflMin: '75', eflMax: '105', targetEfl: '85', fNumberMax: '2.8' })}>{t('resources.preset85')}</button>
          <button type="button" className="chip" disabled={panelBusy} onClick={() => applyPreset({ designType: 'microscope_objective' })}>{t('resources.presetMicro')}</button>
          <button type="button" className="chip" disabled={panelBusy} onClick={() => applyPreset({ designType: 'endoscope_objective' })}>{t('resources.presetEndo')}</button>
          <button type="button" className="chip" disabled={panelBusy} onClick={() => applyPreset({ application: 'mobile_imaging' })}>{t('resources.presetPhone')}</button>
          <button type="button" className="chip" disabled={panelBusy} onClick={() => applyPreset({ structure: 'zoom' })}>{t('resources.presetZoom')}</button>
        </div>

        <div className="filter-grid">
          <label>{t('resources.designType')}
            <select value={state.designType} onChange={e => updateState(prev => ({ ...prev, designType: e.target.value }))}>
              <option value="">{t('resources.any')}</option>
              <option value="camera_lens">{t('resources.type.camera_lens')}</option>
              <option value="eyepiece">{t('resources.type.eyepiece')}</option>
              <option value="microscope_objective">{t('resources.type.microscope_objective')}</option>
              <option value="endoscope_objective">{t('resources.type.endoscope_objective')}</option>
              <option value="projection_lens">{t('resources.type.projection_lens')}</option>
              <option value="telescope">{t('resources.type.telescope')}</option>
            </select>
          </label>
          <label>{t('resources.imageFormat')}
            <select value={state.imageFormat} onChange={e => updateState(prev => ({ ...prev, imageFormat: e.target.value }))}>
              <option value="">{t('resources.any')}</option>
              <option value="full_frame">{t('resources.fmt.full_frame')}</option>
              <option value="aps_c">{t('resources.fmt.aps_c')}</option>
              <option value="one_inch">{t('resources.fmt.one_inch')}</option>
            </select>
          </label>
          <label>{t('resources.structure')}
            <select value={state.structure} onChange={e => updateState(prev => ({ ...prev, structure: e.target.value }))}>
              <option value="">{t('resources.any')}</option>
              <option value="fixed_focal_length">{t('resources.struct.fixed_focal_length')}</option>
              <option value="zoom">{t('resources.struct.zoom')}</option>
              <option value="aspheric">{t('resources.struct.aspheric')}</option>
              <option value="cemented_group">{t('resources.struct.cemented_group')}</option>
              <option value="retrofocus">{t('resources.struct.retrofocus')}</option>
              <option value="refractive">{t('resources.struct.refractive')}</option>
            </select>
          </label>
          <label>{t('resources.application')}
            <select value={state.application} onChange={e => updateState(prev => ({ ...prev, application: e.target.value }))}>
              <option value="">{t('resources.any')}</option>
              <option value="photography">{t('resources.app.photography')}</option>
              <option value="mobile_imaging">{t('resources.app.mobile_imaging')}</option>
              <option value="machine_vision">{t('resources.app.machine_vision')}</option>
              <option value="microscopy">{t('resources.app.microscopy')}</option>
              <option value="endoscopy">{t('resources.app.endoscopy')}</option>
              <option value="medical_imaging">{t('resources.app.medical_imaging')}</option>
              <option value="astronomy">{t('resources.app.astronomy')}</option>
              <option value="projection_display">{t('resources.app.projection_display')}</option>
            </select>
          </label>
          <label>{t('resources.band')}
            <select value={state.band} onChange={e => updateState(prev => ({ ...prev, band: e.target.value }))}>
              <option value="">{t('resources.any')}</option>
              <option value="visible">{t('resources.band.visible')}</option>
              <option value="near_infrared">{t('resources.band.near_infrared')}</option>
            </select>
          </label>
          <label>{t('resources.sort')}
            <select value={state.sort} onChange={e => updateState(prev => ({ ...prev, sort: e.target.value as LensSortOrder }))}>
              <option value="relevance">{t('resources.sort.relevance')}</option>
              <option value="efl_asc">{t('resources.sort.efl_asc')}</option>
              <option value="efl_desc">{t('resources.sort.efl_desc')}</option>
              <option value="fnum_asc">{t('resources.sort.fnum_asc')}</option>
              <option value="ttl_asc">{t('resources.sort.ttl_asc')}</option>
            </select>
          </label>
          <label>{t('resources.eflMin')}
            <input type="number" step="any" placeholder="18" value={state.eflMin} onChange={e => updateState(prev => ({ ...prev, eflMin: e.target.value }))} />
          </label>
          <label>{t('resources.eflMax')}
            <input type="number" step="any" placeholder="85" value={state.eflMax} onChange={e => updateState(prev => ({ ...prev, eflMax: e.target.value }))} />
          </label>
          <label>{t('resources.targetEfl')}
            <input type="number" step="any" placeholder="50" value={state.targetEfl} onChange={e => updateState(prev => ({ ...prev, targetEfl: e.target.value }))} />
          </label>
          <label>{t('resources.fnumMax')}
            <input type="number" step="any" placeholder="2.0" value={state.fNumberMax} onChange={e => updateState(prev => ({ ...prev, fNumberMax: e.target.value }))} />
          </label>
          <label>{t('resources.ttlMax')}
            <input type="number" step="any" placeholder="120" value={state.ttlMax} onChange={e => updateState(prev => ({ ...prev, ttlMax: e.target.value }))} />
          </label>
        </div>

        <label className="checkbox-inline">
          <input type="checkbox" checked={state.includeUnconfirmed} onChange={e => updateState(prev => ({ ...prev, includeUnconfirmed: e.target.checked }))} />
          <span>{t('resources.includeUnconfirmed')}</span>
        </label>

        <details className="advanced-criteria" open={Boolean(state.filters || state.where)}>
          <summary>{t('resources.advancedToggle')}</summary>
          <div className="advanced-grid">
            <label>{t('resources.filters')}
              <textarea aria-label={t('resources.filtersAria')} value={state.filters} onChange={e => updateState(prev => ({ ...prev, filters: e.target.value }))} placeholder="design_type=camera_lens" />
            </label>
            <label>{t('resources.criteria')}
              <textarea aria-label={t('resources.criteriaAria')} value={state.where} onChange={e => updateState(prev => ({ ...prev, where: e.target.value }))} placeholder="efl <= 50&#10;first_order.effective_focal_length_mm between_inclusive [17.1,18.9]" />
            </label>
          </div>
          {fieldEntries.length > 0 && (
            <details className="field-dictionary">
              <summary>{t('resources.facets')}</summary>
              <div className="pose-scroll">
                <table className="science-table">
                  <thead>
                    <tr>
                      <th>{t('resources.fieldKey')}</th>
                      <th>{t('resources.fieldUnit')}</th>
                      <th>{t('resources.fieldCoverage')}</th>
                      <th>{t('resources.fieldRange')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {fieldEntries.map(([key, info]: [string, any]) => (
                      <tr key={key}>
                        <td><code>{key}</code></td>
                        <td>{info.unit ?? '—'}</td>
                        <td>{info.records}</td>
                        <td>{typeof info.min === 'number' && typeof info.max === 'number' ? `${Number(info.min.toFixed(2))} .. ${Number(info.max.toFixed(2))}` : String(info.value_type)}</td>
                        <td>
                          {info.value_type === 'number' && (
                            <button
                              type="button"
                              onClick={() => {
                                const sample = typeof info.max === 'number' ? Number(info.max.toFixed(2)) : 10
                                updateState(prev => ({ ...prev, where: prev.where.trim() ? `${prev.where.trim()}\n${key} <= ${sample}` : `${key} <= ${sample}` }))
                              }}
                            >
                              {t('resources.insertField')}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </details>
      </div>

      <div className="resource-results-header">
        <h2>{t('resources.results')}</h2>
        {answer?.result && (
          <div className="pagination-bar">
            <span>{t('resources.pageSummary', { listed: totalInfo?.listed ?? candidates.length, page: currentPage, count: candidates.length })}</span>
            <button
              type="button"
              disabled={panelBusy || currentPage <= 1}
              onClick={() => {
                const prevHistory = state.cursorHistory.slice(0, -1)
                const prevCursor = prevHistory[prevHistory.length - 1] ?? null
                executeSearch(undefined, prevCursor, prevHistory)
              }}
            >
              {t('resources.prevPage')}
            </button>
            <button
              type="button"
              disabled={panelBusy || !nextCursor}
              onClick={() => {
                if (!nextCursor) return
                const nextHistory = [...state.cursorHistory, nextCursor]
                executeSearch(undefined, nextCursor, nextHistory)
              }}
            >
              {t('resources.nextPage')}
            </button>
          </div>
        )}
      </div>

      <div className="resource-results">
        {candidates.length === 0 ? (
          <p>{answer ? t('resources.noResults') : t('resources.searchHelp')}</p>
        ) : (
          candidates.map((c: any) => {
            const efl = formatFactNumber(c.facts?.['first_order.effective_focal_length_mm'], 2)
            const fno = formatFactNumber(c.facts?.['aperture.entrance_pupil_f_number'], 2)
            const stopD = formatFactNumber(c.facts?.['aperture.stop_opening_diameter_mm'], 2)
            const ttl = formatFactNumber(c.facts?.['first_order.total_track_mm'], 1)
            const bfl = formatFactNumber(c.facts?.['first_order.back_focal_length_mm'], 1)
            const wl = formatFactNumber(c.facts?.['spectrum.primary_wavelength_nm'], 1)
            const sourceText = c.source_summary || c.original_reference?.reference || ''
            const isSelected = selectedCandidate?.record_id === c.record_id && selectedCandidate?.configuration_id === c.configuration_id
            const compareRef = c.configuration_id ? `${c.record_id}@${c.configuration_id}` : String(c.record_id)
            const checkedForCompare = compareRefs.includes(compareRef)
            return (
              <article className={isSelected ? 'selected-resource' : ''} key={`${c.record_id}:${c.configuration_id}`}>
                <div className="candidate-top">
                  <h3>{c.title}</h3>
                  <span className={`badge ${c.outcome === 'MATCH' ? 'badge-match' : 'badge-unconfirmed'}`}>{c.outcome}</span>
                </div>
                <div className="spec-pills">
                  {efl && <span className="spec-pill">EFL {efl} mm</span>}
                  {fno ? <span className="spec-pill">f/{fno}</span> : stopD ? <span className="spec-pill">Stop Ø {stopD} mm</span> : null}
                  {ttl && <span className="spec-pill">TTL {ttl} mm</span>}
                  {bfl && <span className="spec-pill">BFL {bfl} mm</span>}
                  {wl && <span className="spec-pill">λ {wl} nm</span>}
                </div>
                <p className="candidate-meta">
                  {sourceText ? <><strong>{sourceText}</strong> · </> : null}
                  {t('resources.candidateIdentity', { id: c.record_id, configuration: c.configuration_id ?? t('resources.asWritten'), outcome: c.outcome })}
                </p>
                <JsonFold
                  compact
                  className="candidate-raw"
                  label={t('resources.rawEvidence')}
                  value={{ facts: c.facts, constraints: c.constraints, unknowns: c.unknowns, shortfalls: c.shortfalls }}
                />
                <div className="candidate-actions">
                  <button className="primary" disabled={panelBusy} onClick={() => void openPreview(c)}>{t('resources.inspect')}</button>
                  <button
                    type="button"
                    aria-pressed={checkedForCompare}
                    disabled={panelBusy || (!checkedForCompare && compareRefs.length >= 10)}
                    onClick={() => {
                      setCompareRefs(prev =>
                        prev.includes(compareRef) ? prev.filter(x => x !== compareRef) : [...prev, compareRef],
                      )
                    }}
                  >
                    {checkedForCompare ? t('p2.removeFromCompare') : t('p2.addToCompare')}
                  </button>
                  {onPinResource && (
                    <button
                      type="button"
                      disabled={panelBusy}
                      onClick={() => {
                        onPinResource({ kind: 'lens', id: c.record_id, configuration: c.configuration_id ?? null, title: c.title, summary: sourceText })
                        const msg = t('resources.pinnedAgent', { title: c.title })
                        setLocalStatus(msg); onLog(msg)
                      }}
                    >
                      {t('resources.pinAgent')}
                    </button>
                  )}
                </div>
              </article>
            )
          })
        )}
      </div>

      <LensCompareMatrix
        selectedRefs={compareRefs}
        comparisonData={comparisonData}
        busy={panelBusy}
        onClear={() => {
          setCompareRefs([])
          setComparisonData(null)
        }}
        onRunCompare={() => {
          if (compareRefs.length >= 2) void call({ kind: 'compareLenses', refs: compareRefs })
        }}
      />

      {preview && (
        <ResourcePreview
          preview={preview}
          tab={previewTab}
          setTab={next => updateState(prev => ({ ...prev, previewTab: next }))}
          busy={panelBusy}
          onAction={kind => void call({ kind, token: preview.token })}
        />
      )}

      <div className="cases-section">
        <h2 ref={casesSectionRef}>{t('resources.cases')}</h2>
        <p>{t('resources.caseHelp')}</p>
        <div className="cases-toolbar">
          <select
            aria-label={t('resources.caseAria')}
            value={selectedCandidate?.kind === 'case' ? selectedCandidate.id : ''}
            disabled={panelBusy || !discovery}
            onChange={e => {
              if (e.target.value) {
                const id = e.target.value
                updateState(prev => ({ ...prev, selectedCandidate: { kind: 'case', id } }))
                void call({ kind: 'case', id })
              }
            }}
          >
            <option value="">{t('resources.chooseCase')}</option>
            {allCases.map((c: any) => <option key={c.name} value={c.name}>{c.name} — {c.title ?? c.provenance}</option>)}
          </select>
          <input
            type="search"
            value={state.caseQuery}
            placeholder={t('resources.caseSearchPlaceholder')}
            onChange={e => updateState(prev => ({ ...prev, caseQuery: e.target.value }))}
          />
          <div className="case-category-tabs">
            {(['all', 'lens', 'free-space'] as const).map(cat => (
              <button
                key={cat}
                type="button"
                className={`chip ${state.caseCategory === cat ? 'chip-active' : ''}`}
                onClick={() => updateState(prev => ({ ...prev, caseCategory: cat }))}
              >
                {t(cat === 'all' ? 'resources.caseAll' : cat === 'lens' ? 'resources.caseLens' : 'resources.caseFreeSpace')}
              </button>
            ))}
          </div>
        </div>

        {filteredCases.length > 0 && (
          <div className="resource-results cases-grid">
            {filteredCases.map((c: any) => (
              <article key={c.name} className={selectedCandidate?.kind === 'case' && selectedCandidate.id === c.name ? 'selected-resource' : ''}>
                <div className="candidate-top">
                  <h3>{c.title ?? c.name}</h3>
                  <span className="badge">{c.class}</span>
                </div>
                <div className="spec-pills">
                  <span className="spec-pill"><code>{c.name}</code></span>
                  {c.scale?.elements !== undefined && <span className="spec-pill">{t('resources.elementsCount', { count: c.scale.elements })}</span>}
                  {(c.domain ?? []).slice(0, 3).map((d: string) => <span key={d} className="spec-pill">{d}</span>)}
                </div>
                {c.summary && <p className="case-summary">{c.summary}</p>}
                <div className="candidate-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={panelBusy}
                    onClick={() => {
                      updateState(prev => ({ ...prev, selectedCandidate: { kind: 'case', id: c.name } }))
                      void call({ kind: 'case', id: c.name })
                    }}
                  >
                    {t('resources.previewCase')}
                  </button>
                  {onPinResource && (
                    <button
                      type="button"
                      disabled={panelBusy}
                      onClick={() => {
                        onPinResource({ kind: 'case', id: c.name, configuration: null, title: c.title ?? c.name, summary: c.summary })
                        const msg = t('resources.pinnedAgent', { title: c.title ?? c.name })
                        setLocalStatus(msg); onLog(msg)
                      }}
                    >
                      {t('resources.pinAgent')}
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      <div className="export-section">
        <h2>{t('resources.exportTitle')}</h2>
        <p>{t('resources.exportHelp')}</p>
        <label>{t('resources.configuration')}
          <select aria-label={t('resources.exportConfiguration')} value={configuration} onChange={e => setConfiguration(e.target.value)}>
            <option value="">{t('resources.default')}</option>
            {configurations.map(c => <option key={c.configuration_id} value={c.configuration_id}>{c.configuration_id}</option>)}
          </select>
        </label>
        {configurationState && <p role="status">{t(configurationState)}</p>}
        <div className="actions">
          {(['zmx', 'manufacturing', 'tolerance-report'] as const).map(format => (
            <button key={format} type="button" disabled={panelBusy || !text} onClick={() => void call({ kind: 'export', format, configuration: configuration || null })}>
              {t(format === 'zmx' ? 'resources.exportZmx' : format === 'manufacturing' ? 'resources.exportManufacturing' : 'resources.exportToleranceReport')}
            </button>
          ))}
        </div>
      </div>

      <div className="export-section">
        <ScientificInteropAndAssemblyWorkbench
          bridge={bridge}
          hasProject={Boolean(text)}
          projectKey={projectKey}
          projectText={text}
          busy={panelBusy}
          onBusy={onBusy}
          onLog={onLog}
        />
      </div>

      <JsonFold label={t('resources.response')} value={answer} />
    </section>
  )
}
