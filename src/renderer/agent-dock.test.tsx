import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DESIGN_BRIEF, buildAgentPromptBrief, type AgentWorkbenchContext } from '../shared/agent-context'
import type { AgentSessionView } from '../shared/agent'
import {
  AgentDockPanel,
  applyAgentStreamPacket,
  createInitialAgentLiveDockState,
  createRafTextDeltaBatcher,
  parseTokenCountInput,
} from './agent-dock'
import { I18nProvider } from './i18n'

describe('AgentDockPanel bilingual rendering', () => {
  const context: AgentWorkbenchContext = {
    activeProject: {
      sessionId: 'sess-1',
      name: 'beam_expander.json',
      schemaVersion: '2.0',
      componentCount: 3,
      modelCount: 2,
      observationCount: 1,
      configurations: [],
      selectedEntityId: 'L2',
    },
    latestRun: {
      taskId: '11111111-1111-4111-8111-111111111111',
      exitCode: 0,
      inputSha256: 'abcdef1234567890',
    },
    pinnedResource: {
      kind: 'lens',
      id: 'us2025001',
      configuration: null,
      title: '50mm f/1.8 Prime',
    },
    brief: { ...DEFAULT_DESIGN_BRIEF, eflMm: '50', fNumber: '1.8' },
  }
  const noop = () => {}

  it('renders starter actions, bound context drawer, and composer in both zh-CN and en', () => {
    const zh = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(AgentDockPanel, {
          bridge: undefined,
          busy: false,
          projectName: 'beam_expander.json',
          agentContext: context,
          agentPromptText: buildAgentPromptBrief(context, 'zh-CN'),
          onUnpinResource: noop,
          onOpenBriefWizard: noop,
          onMatchBrief: noop,
          onCopyPrompt: noop,
          onCalculationReport: noop,
          onLog: noop,
        }),
      }),
    )
    const en = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(AgentDockPanel, {
          bridge: undefined,
          busy: false,
          projectName: 'beam_expander.json',
          agentContext: context,
          agentPromptText: buildAgentPromptBrief(context, 'en'),
          onUnpinResource: noop,
          onOpenBriefWizard: noop,
          onMatchBrief: noop,
          onCopyPrompt: noop,
          onCalculationReport: noop,
          onLog: noop,
        }),
      }),
    )

    expect(zh).toContain('data-agent-dock="ready"')
    expect(en).toContain('data-agent-dock="ready"')
    expect(zh).toContain('新建会话')
    expect(en).toContain('New chat')
    expect(zh).toContain('模型配置')
    expect(en).toContain('LLM settings')
    expect(zh).toContain('beam_expander.json')
    expect(en).toContain('beam_expander.json')
    expect(zh).toContain('us2025001 (50mm f/1.8 Prime)')
    expect(en).toContain('us2025001 (50mm f/1.8 Prime)')
    expect(zh).not.toContain('undefined')
    expect(en).not.toContain('undefined')
  })

  it('preserves live tool statuses and tool results across multi-turn auto-approved streaming runs', () => {
    const baseView = (items: AgentSessionView['items'], state: AgentSessionView['state']): AgentSessionView => ({
      sessionId: 'sess-live',
      sessions: [{ sessionId: 'sess-live', title: 'Live Run', updatedAt: 1, entryCount: items.length }],
      scopeMode: 'project',
      projectName: 'lens.json',
      projectScopeId: 'scope-1',
      projectVersion: 'v1',
      state,
      activeRunId: state === 'running' ? 'run-1' : null,
      resumableRunId: null,
      staleBindingConflict: false,
      pendingApproval: null,
      autoApprove: true,
      items,
      provider: {
        provider: 'openai_compatible',
        baseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o',
        hasApiKey: true,
        maskedApiKey: 'sk-***',
        ready: true,
        encryptionAvailable: true,
        profiles: {
          openai_compatible: { provider: 'openai_compatible', baseUrl: 'https://api.example.com/v1', model: 'gpt-4o', hasApiKey: true, maskedApiKey: 'sk-***', ready: true },
          anthropic: { provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude', hasApiKey: false, maskedApiKey: '', ready: false },
          ollama: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen', hasApiKey: false, maskedApiKey: '', ready: true },
        },
      },
    })

    let s = createInitialAgentLiveDockState()
    s = applyAgentStreamPacket(s, { kind: 'run_started', sessionId: 'sess-live', runId: 'run-1', resumed: false })
    s = applyAgentStreamPacket(s, {
      kind: 'state',
      view: baseView([{ kind: 'user', id: 'u1', ts: 1, content: '优化镜头' }], 'running'),
    })
    s = applyAgentStreamPacket(s, { kind: 'text_delta', sessionId: 'sess-live', runId: 'run-1', delta: '先检查结构' })
    s = applyAgentStreamPacket(s, {
      kind: 'tool_calls',
      sessionId: 'sess-live',
      runId: 'run-1',
      calls: [{ id: 'tc1', name: 'inspect_project', arguments: '{}' }],
    })
    expect(s.streamingText).toBe('先检查结构')
    expect(s.streamingCalls.map(c => c.name)).toEqual(['inspect_project'])

    // message_end commits assistant message + toolCalls chip: streamingText clears, streamingCalls keeps running tool
    s = applyAgentStreamPacket(s, {
      kind: 'state',
      view: baseView(
        [
          { kind: 'user', id: 'u1', ts: 1, content: '优化镜头' },
          { kind: 'assistant', id: 'a1', ts: 2, content: '先检查结构', toolCalls: [{ id: 'tc1', name: 'inspect_project', arguments: '{}' }] },
        ],
        'running',
      ),
    })
    expect(s.streamingText).toBe('')
    expect(s.streamingCalls.map(c => c.id)).toEqual(['tc1'])

    // tool_result immediately removes tc1 from streamingCalls and shows ✓ inspect_project before/with state snapshot
    s = applyAgentStreamPacket(s, {
      kind: 'tool_result',
      sessionId: 'sess-live',
      runId: 'run-1',
      toolCallId: 'tc1',
      toolName: 'inspect_project',
      success: true,
      message: 'Inspected 8 components.',
    })
    expect(s.streamingCalls).toEqual([])
    expect(s.view?.items.some(i => i.kind === 'tool_result' && i.toolCallId === 'tc1' && i.success)).toBe(true)

    // Authoritative mid-run state snapshot after tool_result replaces optimistic entry with zero duplicates
    s = applyAgentStreamPacket(s, {
      kind: 'state',
      view: baseView(
        [
          { kind: 'user', id: 'u1', ts: 1, content: '优化镜头' },
          { kind: 'assistant', id: 'a1', ts: 2, content: '先检查结构', toolCalls: [{ id: 'tc1', name: 'inspect_project', arguments: '{}' }] },
          { kind: 'tool_result', id: 'tr1', ts: 3, toolCallId: 'tc1', toolName: 'inspect_project', success: true, message: 'Inspected 8 components.' },
        ],
        'running',
      ),
    })
    expect(s.view?.items.filter(i => i.kind === 'tool_result')).toHaveLength(1)

    // Turn 2 starts another tool call: Turn 1's assistant + tool_result remain intact in view.items!
    s = applyAgentStreamPacket(s, {
      kind: 'tool_calls',
      sessionId: 'sess-live',
      runId: 'run-1',
      calls: [{ id: 'tc2', name: 'edit_optical_model', arguments: '{"edit":{"kind":"surface"}}' }],
    })
    expect(s.streamingCalls.map(c => c.name)).toEqual(['edit_optical_model'])
    expect(s.view?.items.some(i => i.kind === 'tool_result' && i.toolName === 'inspect_project')).toBe(true)

    const liveHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(AgentDockPanel, {
          bridge: undefined,
          busy: false,
          projectName: 'lens.json',
          agentContext: context,
          agentPromptText: buildAgentPromptBrief(context, 'zh-CN'),
          persistedState: s,
          streamManagedByHost: true,
          onUnpinResource: noop,
          onOpenBriefWizard: noop,
          onMatchBrief: noop,
          onCopyPrompt: noop,
          onLog: noop,
        }),
      }),
    )
    expect(liveHtml).toContain('✓ inspect_project')
    expect(liveHtml).toContain('Inspected 8 components.')
    expect(liveHtml).toContain('edit_optical_model')
  })

  it('parses manual context window & max output token inputs including K/M shorthand and comma separators', () => {
    expect(parseTokenCountInput('1000000')).toBe(1_000_000)
    expect(parseTokenCountInput('1,048,576')).toBe(1_048_576)
    expect(parseTokenCountInput('1M')).toBe(1_000_000)
    expect(parseTokenCountInput('128k')).toBe(128_000)
    expect(parseTokenCountInput('256K')).toBe(256_000)
    expect(parseTokenCountInput('32768')).toBe(32_768)
    expect(parseTokenCountInput('')).toBeNull()
    expect(Number.isNaN(parseTokenCountInput('abc')!)).toBe(true)
    expect(Number.isNaN(parseTokenCountInput('-100')!)).toBe(true)
  })

  it('batches high-frequency text_delta packets per animation frame and flushes in strict order before structural packets', () => {
    const delivered: import('../shared/agent').AgentStreamPacket[] = []
    let scheduledCb: (() => void) | null = null
    let cancelledHandles: number[] = []
    let nextHandle = 1

    const batcher = createRafTextDeltaBatcher(packet => delivered.push(packet), {
      schedule: cb => {
        scheduledCb = cb
        return nextHandle++
      },
      cancel: h => {
        cancelledHandles.push(h)
        scheduledCb = null
      },
    })

    // 1. 100 consecutive text_delta packets coalesce into a single rAF delivery
    for (let i = 0; i < 100; i++) {
      batcher.push({ kind: 'text_delta', sessionId: 's1', runId: 'r1', delta: `w${i} ` })
    }
    expect(delivered).toHaveLength(0)
    expect(scheduledCb).not.toBeNull()
    scheduledCb!()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({ kind: 'text_delta', sessionId: 's1', runId: 'r1' })
    expect((delivered[0] as any).delta).toContain('w0 ')
    expect((delivered[0] as any).delta).toContain('w99 ')

    // 2. Structural packet (tool_calls) immediately flushes pending text_delta BEFORE itself
    batcher.push({ kind: 'text_delta', sessionId: 's1', runId: 'r1', delta: 'before ' })
    batcher.push({ kind: 'text_delta', sessionId: 's1', runId: 'r1', delta: 'tool' })
    batcher.push({ kind: 'tool_calls', sessionId: 's1', runId: 'r1', calls: [{ id: 'c1', name: 'inspect_project', arguments: '{}' }] })
    expect(delivered).toHaveLength(3)
    expect(delivered[1]).toEqual({ kind: 'text_delta', sessionId: 's1', runId: 'r1', delta: 'before tool' })
    expect(delivered[2]?.kind).toBe('tool_calls')
    expect(cancelledHandles.length).toBeGreaterThanOrEqual(1)

    // 3. dispose() cancels pending frame without delivering stale text
    batcher.push({ kind: 'text_delta', sessionId: 's1', runId: 'r1', delta: 'dropped' })
    batcher.dispose()
    expect(delivered).toHaveLength(3)
  })
})
