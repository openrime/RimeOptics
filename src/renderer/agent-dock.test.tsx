import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DESIGN_BRIEF, buildAgentPromptBrief, type AgentWorkbenchContext } from '../shared/agent-context'
import { AgentDockPanel } from './agent-dock'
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
})
