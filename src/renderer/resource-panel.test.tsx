import { I18nProvider } from './i18n'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  AUTO_DISCOVER_RETRY_DELAYS_MS,
  ResourcePanel,
  buildLensSearchRequest,
  createAutoDiscoverScheduler,
  createInitialResourceState,
  projectConfigurations,
} from './resource-panel'
import { ResourcePreview } from './resource-preview'
import { NewProjectModal } from './new-project-modal'
import { DEFAULT_DESIGN_BRIEF, briefToVisualCriteria, buildAgentPromptBrief } from '../shared/agent-context'

describe('resource configuration projection', () => {
  it('uses an empty unsupported state for null top-level JSON', () => {
    expect(projectConfigurations('null')).toEqual({ configurations: [], state: 'resources.noConfigurations' })
    expect(render('null')).toContain('Unsupported project or no configurations.')
  })
  it('uses an empty unsupported state when configurations is not an array', () => {
    expect(projectConfigurations('{"configurations":{}}')).toEqual({ configurations: [], state: 'resources.noConfigurations' })
    expect(render('{"configurations":{}}')).toContain('Unsupported project or no configurations.')
  })
  it('renders complete native JSON and explicit non-overwriting handoff actions in a preview', () => {
    const native='{"native":"lens-json"}'
    const preview={token:'12345678-1234-1234-1234-123456789abc',kind:'lens' as const,native,sha256:'abc',details:{evidence:'source'},notices:{license:'notice'}}
    const html=renderToStaticMarkup(createElement(I18nProvider,{initialLocale:'en',children:createElement(ResourcePreview,{preview,tab:'native',setTab:()=>{},busy:false,onAction:()=>{}})}))
    expect(html).toContain('lens-json')
    expect(html).toContain('Save JSON copy')
    expect(html).toContain('Copy and open as new project')
    expect(html).toContain('Native JSON')
  })
  it('renders explicit search, preview, and non-destructive JSON handoff copy', () => {
    const html=render('null')
    expect(html).toContain('Search results')
    expect(html).toContain('Search Lens')
    expect(html).not.toContain('copy to NEW project')
    expect(html).not.toContain('Inspect &amp; preview native project')
    expect(html).toContain('Add optional discovery filters')
  })
  it('retains valid configurations mixed with malformed entries without a render exception', () => {
    const valid = [{ configuration_id: 'wide-field' }, { configuration_id: 'telephoto' }]
    const text = JSON.stringify({ configurations: [null, 17, false, 'invalid', [], {}, { configuration_id: null }, { configuration_id: { invalid: true } }, ...valid] })
    expect(projectConfigurations(text)).toEqual({ configurations: valid, state: null })
    expect(() => render(text)).not.toThrow()
    const html = render(text)
    expect(html).toContain('value="wide-field"')
    expect(html).toContain('value="telephoto"')
    expect(html).not.toContain('Unsupported project or no configurations.')
    expect(html).not.toContain('[object Object]')
  })
  it('compiles visual controls and keyword query into a bounded LensSearchRequest with UNCONFIRMED excluded by default', () => {
    const state = {
      ...createInitialResourceState(),
      keyword: '  Sonnar 85mm ',
      designType: 'camera_lens',
      imageFormat: 'full_frame',
      eflMin: '105',
      eflMax: '75',
      targetEfl: '85',
      fNumberMax: '2.4',
      ttlMax: '140',
      sort: 'fnum_asc' as const,
    }
    const req = buildLensSearchRequest(state)
    expect(req).toEqual({
      kind: 'search',
      filters: ['design_type=camera_lens', 'image_format=full_frame'],
      where: [],
      query: 'Sonnar 85mm',
      ranges: [
        { fact: 'first_order.effective_focal_length_mm', min: 75, max: 105 },
        { fact: 'aperture.entrance_pupil_f_number', max: 2.4 },
        { fact: 'first_order.total_track_mm', max: 140 },
      ],
      targetEfl: { value: 85, tolerance: 12.75 },
      sort: 'fnum_asc',
      includeUnconfirmed: false,
    })
  })
  it('renders NewProjectModal templates and converts a DesignBrief into library search criteria and AI prompt context', () => {
    const brief = { ...DEFAULT_DESIGN_BRIEF, eflMm: '50', fNumber: '1.8', imageFormat: 'full_frame' as const, maxTtlMm: '90', notes: 'MTF@40 > 0.6' }
    const patch = briefToVisualCriteria(brief)
    expect(patch.designType).toBe('camera_lens')
    expect(patch.targetEfl).toBe('50')
    expect(patch.fNumberMax).toBe('1.8')
    const promptZh = buildAgentPromptBrief({ activeProject: null, latestRun: null, pinnedResource: { kind: 'lens', id: 'lens-771b7ff7eac9', configuration: null, title: '85 mm Sonnar' }, brief }, 'zh-CN')
    expect(promptZh).toContain('lens-771b7ff7eac9')
    expect(promptZh).toContain('EFL ≈ 50 mm')
    const modalHtml = renderToStaticMarkup(createElement(I18nProvider, {
      initialLocale: 'zh-CN',
      children: createElement(NewProjectModal, {
        open: true, busy: false, error: null, runtimeMissing: false, brief,
        onBriefChange: () => {}, onClose: () => {}, onCreateTemplate: () => {},
        onMatchLibrary: () => {}, onSaveBriefToAgent: () => {}, onJumpToResources: () => {},
        onImportZmx: () => {}, onOpenEnvironment: () => {},
      }),
    }))
    expect(modalHtml).toContain('新建光学项目')
    expect(modalHtml).toContain('relay_4f')
    expect(modalHtml).toContain('two_beam_interference')
  })
})

describe('automatic resource discovery BUSY backoff scheduler', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('schedules delayed bounded retries on BUSY without immediate retry loops, and recovers once BUSY clears', async () => {
    vi.useFakeTimers()
    let calls = 0
    const scheduled: Array<{ attempt: number; delayMs: number }> = []
    let discovered: unknown = null
    const errors: string[] = []

    const scheduler = createAutoDiscoverScheduler({
      retryDelaysMs: [400, 800, 1600],
      invokeDiscover: async () => {
        calls++
        if (calls <= 2) {
          return { status: 'error', code: 'BUSY', message: 'Another operation is in progress.' }
        }
        return { status: 'ok', value: { cases: { cases: [{ name: 'achromatic-imaging' }] } } }
      },
      onSuccess: value => { discovered = value },
      onBusyRetryScheduled: (attempt, delayMs) => scheduled.push({ attempt, delayMs }),
      onError: msg => errors.push(msg),
    })

    scheduler.start()
    // Flush microtasks: only 1 initial probe, NO tight retry loop while timer has not elapsed!
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(1)
    expect(scheduled).toEqual([{ attempt: 1, delayMs: 400 }])
    expect(errors).toEqual([])

    await vi.advanceTimersByTimeAsync(399)
    expect(calls).toBe(1)

    // First retry at 400ms still hits BUSY -> schedules second retry at 800ms
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(2)
    expect(scheduled).toEqual([
      { attempt: 1, delayMs: 400 },
      { attempt: 2, delayMs: 800 },
    ])

    // Second retry at +800ms succeeds -> populates discovery and schedules nothing further
    await vi.advanceTimersByTimeAsync(800)
    expect(calls).toBe(3)
    expect(discovered).toEqual({ cases: { cases: [{ name: 'achromatic-imaging' }] } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toBe(3)
  })

  it('stops retrying after explicit policy exhaustion and cancels pending timers on unmount', async () => {
    vi.useFakeTimers()
    let calls = 0
    let exhausted = 0

    const scheduler = createAutoDiscoverScheduler({
      retryDelaysMs: AUTO_DISCOVER_RETRY_DELAYS_MS,
      invokeDiscover: async () => {
        calls++
        return { status: 'error', code: 'BUSY', message: 'Another operation is in progress.' }
      },
      onSuccess: () => {},
      onBusyExhausted: () => { exhausted++ },
      onError: () => {},
    })

    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(1)

    for (const delay of AUTO_DISCOVER_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay)
    }
    expect(calls).toBe(1 + AUTO_DISCOVER_RETRY_DELAYS_MS.length)
    expect(exhausted).toBe(1)

    // No more calls after policy exhaustion
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toBe(1 + AUTO_DISCOVER_RETRY_DELAYS_MS.length)

    // Verify unmount cancellation prevents scheduled timer from firing
    let cancelCalls = 0
    const cancelledScheduler = createAutoDiscoverScheduler({
      retryDelaysMs: [400, 800],
      invokeDiscover: async () => {
        cancelCalls++
        return { status: 'error', code: 'BUSY', message: 'Another operation is in progress.' }
      },
      onSuccess: () => {},
      onError: () => {},
    })
    cancelledScheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(cancelCalls).toBe(1)
    cancelledScheduler.cancel()
    await vi.advanceTimersByTimeAsync(5000)
    expect(cancelCalls).toBe(1)
  })
})
function render(text: string) {
  return renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'en', children: createElement(ResourcePanel, { busy: false, onBusy: () => {}, onProject: () => {}, onLog: () => {}, onOpenedCopy: () => {}, text }) }))
}
