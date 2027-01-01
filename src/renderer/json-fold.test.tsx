import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_AGENT_PROVIDERS, type AgentSessionView } from '../shared/agent'
import { DEFAULT_DESIGN_BRIEF, buildAgentPromptBrief, type AgentWorkbenchContext } from '../shared/agent-context'
import { AgentDockPanel } from './agent-dock'
import { I18nProvider } from './i18n'
import {
  JsonFold,
  JsonTreeNode,
  RichTextWithJsonFold,
  extractJsonSegments,
  formatLosslessJson,
  isCollapsibleJsonString,
  parseLosslessJson,
} from './json-fold'
import { ModelEditor } from './model-editor'
import { OptimizationPanel } from './optimization-panel'
import { ResourcePreview } from './resource-preview'
import { ScienceAnalysis } from './science-view'
import { SensorResult } from './sensor-view'

function assertNoOpenDetails(html: string) {
  expect(html).not.toMatch(/<details\b[^>]*\bopen(?:=|[\s>])/)
}

describe('JsonFold and universal default-collapsed JSON behavior', () => {
  it('renders JsonFold collapsed by default in both zh-CN and en while preserving verbatim raw bytes', () => {
    const raw = '{\r\n  "decimal": 1.234567890123456789,\r\n  "keep": "原文"\r\n}'
    const zh = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(JsonFold, { label: '项目原始 JSON', rawText: raw, verbatim: true }),
      }),
    )
    const en = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(JsonFold, { label: 'Project raw JSON', rawText: raw, verbatim: true }),
      }),
    )

    assertNoOpenDetails(zh)
    assertNoOpenDetails(en)
    expect(zh).toContain('点击展开 JSON')
    expect(zh).toContain('2 个字段')
    expect(zh).toContain('1.234567890123456789')
    expect(en).toContain('Click to expand JSON')
    expect(en).toContain('2 keys')
    expect(en).toContain('1.234567890123456789')
  })

  it('detects fenced JSON, streaming JSON fences, and pasted raw JSON objects/arrays without false-folding short prose vectors', () => {
    expect(isCollapsibleJsonString('[153, 0, 0]', 60)).toBe(false)
    expect(isCollapsibleJsonString('{"instance_id":"L2","position_mm":[153,0,0]}', 60)).toBe(true)
    expect(isCollapsibleJsonString('[{"surface_id":"S1","radius_mm":25.4}]', 60)).toBe(true)

    const mixedMessage = [
      '已将 L2 移动至 [153, 0, 0] mm，推荐配置如下：',
      '```json',
      '{"schema":"opensci.project","project_schema_version":"2.0"}',
      '```',
      '以及补充表面参数：',
      '{\n  "surface_id": "S1",\n  "radius_mm": 51.68\n}',
      '请审阅。',
    ].join('\n')

    const segments = extractJsonSegments(mixedMessage)
    expect(segments.filter(s => s.kind === 'json')).toHaveLength(2)

    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(RichTextWithJsonFold, { text: mixedMessage }),
      }),
    )
    assertNoOpenDetails(html)
    expect((html.match(/class="json-fold json-fold-compact"/g) ?? []).length).toBe(2)
    expect(html).toContain('[153, 0, 0] mm')
    expect(html).toContain('请审阅。')

    // Unclosed ```json block during LLM streaming also stays collapsed by default
    const streaming = '正在生成配置：\n```json\n{\n  "schema": "opensci.project",'
    const streamingSegments = extractJsonSegments(streaming, { isStreaming: true })
    expect(streamingSegments.map(s => s.kind)).toEqual(['text', 'json'])
    const streamingHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(RichTextWithJsonFold, { text: streaming, isStreaming: true }),
      }),
    )
    assertNoOpenDetails(streamingHtml)
    expect(streamingHtml).toContain('class="json-fold json-fold-compact"')
  })

  it('keeps all ResourcePreview tabs (native, details, notices) collapsed by default', () => {
    const preview = {
      token: '12345678-1234-1234-1234-123456789abc',
      kind: 'lens' as const,
      native: '{"schema":"opensci.project","components":[]}',
      sha256: 'abcdef',
      details: { efl_mm: 50, outcome: 'MATCH' },
      notices: { attribution: { license: 'CC-BY-4.0' } },
    }
    for (const tab of ['native', 'details', 'notices'] as const) {
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: 'zh-CN',
          children: createElement(ResourcePreview, {
            preview,
            tab,
            setTab: () => {},
            busy: false,
            onAction: () => {},
          }),
        }),
      )
      assertNoOpenDetails(html)
      expect(html).toContain('class="json-fold"')
    }
  })

  it('keeps ModelEditor catalog product & compound model JSON, OptimizationPanel, SensorResult readings, ScienceAnalysis, and AgentDock JSON collapsed by default', () => {
    const compoundProject = JSON.stringify({
      components: [
        {
          instance_id: 'LENS_1',
          optical_model_id: 'compound-1',
          product: { vendor: 'Catalog', part_number: 'LA1131', release: '2026.1' },
        },
      ],
      optical_models: [
        {
          model_id: 'compound-1',
          model: { model_kind: 'COMPOUND', members: [{ model_id: 'sub-1' }] },
        },
      ],
      observations: [],
    })

    const modelHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(ModelEditor, { text: compoundProject, busy: false, onEdit: async () => {} }),
      }),
    )
    assertNoOpenDetails(modelHtml)
    expect((modelHtml.match(/class="json-fold"/g) ?? []).length).toBe(2)

    const optHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(OptimizationPanel, {
          projectName: 'expander.json',
          busy: false,
          onBusy: () => {},
          onProject: () => {},
        }),
      }),
    )
    assertNoOpenDetails(optHtml)
    expect(optHtml).toContain('json-editor-fold')

    const sensorDoc = {
      fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }],
      focal_length: { status: 'MODELED', value: 20, unit: 'mm' },
      f_number: { status: 'MODELED', value: 2.8, unit: '1' },
      positions: [
        {
          sensor_shift_mm: 0,
          fields: [
            {
              field_id: 'axis',
              mtf: [
                {
                  frequency_cyc_per_mm: 20,
                  meridional: { value: 0.9, numerical: { converged: true, densities: [65, 129] } },
                  sagittal: { value: 0.9, numerical: { converged: true, densities: [65, 129] } },
                },
              ],
            },
          ],
        },
      ],
    }
    const sensorHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(SensorResult, { data: sensorDoc }),
      }),
    )
    assertNoOpenDetails(sensorHtml)
    expect((sensorHtml.match(/json-fold-compact/g) ?? []).length).toBe(2)

    const scienceHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(ScienceAnalysis, {
          report: { taskId: 't1', inputSha256: 'abc', command: { exitCode: 0 } },
          externalAnalysis: {
            analysisId: 'a1',
            taskId: 't1',
            request: { kind: 'describe' },
            settings: { kind: 'describe', taskId: 't1' },
            command: { exitCode: 0 },
            data: { efl_mm: 50 },
            error: null,
          },
          busy: false,
          onBusy: () => {},
          onLog: () => {},
        }),
      }),
    )
    assertNoOpenDetails(scienceHtml)

    const context: AgentWorkbenchContext = {
      activeProject: null,
      latestRun: null,
      pinnedResource: null,
      brief: DEFAULT_DESIGN_BRIEF,
    }
    const view: AgentSessionView = {
      sessionId: 's1',
      sessions: [{ sessionId: 's1', title: 'Session 1', updatedAt: 1, entryCount: 2 }],
      scopeMode: 'workbench',
      projectName: null,
      projectScopeId: null,
      projectVersion: null,
      state: 'awaiting_approval',
      activeRunId: 'r1',
      resumableRunId: null,
      staleBindingConflict: false,
      pendingApproval: {
        runId: 'r1',
        toolCallId: 'tc1',
        toolName: 'edit_optical_model',
        argumentsJson: '{"kind":"asphere"}',
        reason: 'Update aspheric coefficients',
        proposal: {
          kind: 'model_edit',
          toolName: 'edit_optical_model',
          summary: 'Update asphere',
          fields: [
            {
              label: 'S1.aspheric_coefficients',
              before: '[0.00012, -0.000034, 0.0000056, -0.00000078]',
              after: '{"kind":"asphere","coefficients":[0.00015,-0.00003]}',
            },
          ],
          auditDetails: '{"sourceName":"test.zmx","warnings":[]}',
        },
      },
      items: [
        { kind: 'user', id: 'u1', ts: 1, content: '请检查这个 JSON：\n{"schema":"opensci.project","components":[]}' },
        {
          kind: 'assistant',
          id: 'a1',
          ts: 2,
          content: '解析结果如下：\n```json\n{"valid":true,"elementCount":4}\n```',
          toolCalls: [{ id: 'tc1', name: 'inspect_project', arguments: '{"verbose":true}' }],
        },
      ],
      provider: {
        provider: 'ollama',
        baseUrl: DEFAULT_AGENT_PROVIDERS.ollama.baseUrl,
        model: DEFAULT_AGENT_PROVIDERS.ollama.model,
        hasApiKey: false,
        maskedApiKey: '',
        ready: true,
        encryptionAvailable: true,
        profiles: {
          openai_compatible: { ...DEFAULT_AGENT_PROVIDERS.openai_compatible, provider: 'openai_compatible', hasApiKey: false, maskedApiKey: '', ready: false },
          anthropic: { ...DEFAULT_AGENT_PROVIDERS.anthropic, provider: 'anthropic', hasApiKey: false, maskedApiKey: '', ready: false },
          ollama: { ...DEFAULT_AGENT_PROVIDERS.ollama, provider: 'ollama', hasApiKey: false, maskedApiKey: '', ready: true },
        },
      },
    }

    const agentHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(AgentDockPanel, {
          bridge: undefined,
          busy: false,
          projectName: null,
          agentContext: context,
          agentPromptText: buildAgentPromptBrief(context, 'zh-CN'),
          persistedState: { view, streamingText: '', streamingCalls: [], agentError: null },
          onUnpinResource: () => {},
          onOpenBriefWizard: () => {},
          onMatchBrief: () => {},
          onCopyPrompt: () => {},
          onLog: () => {},
        }),
      }),
    )
    assertNoOpenDetails(agentHtml)
    // 1 in user msg + 1 in assistant msg + 1 tool call + 2 diff fields + 1 auditDetails = 6 collapsed JsonFolds
    expect((agentHtml.match(/json-fold-compact/g) ?? []).length).toBe(6)
  })

  it('preserves high-precision integers/decimals, key order, duplicate keys, and escapes in RichTextWithJsonFold, prettifyRaw callers, and tree nodes', () => {
    const precisionJson = '{"id":9007199254740993,"radius_mm":1.234567890123456789,"trailing":1.5000,"neg_zero":-0,"2":"second","1":"first","unit":"\\u00b5m"}'

    // 1. RichTextWithJsonFold (completed message: both inline pasted JSON and fenced ```json block)
    const chatText = [
      `Pasted inline: ${precisionJson}`,
      '```json',
      precisionJson,
      '```',
    ].join('\n')
    const chatHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(RichTextWithJsonFold, { text: chatText, isStreaming: false }),
      }),
    )
    assertNoOpenDetails(chatHtml)
    expect(chatHtml).toContain('9007199254740993')
    expect(chatHtml).not.toContain('9007199254740992')
    expect(chatHtml).toContain('1.234567890123456789')
    expect(chatHtml).toContain('1.5000')
    expect(chatHtml).toContain('-0')
    expect(chatHtml).toContain('\\u00b5m')

    // 2. Direct prettifyRaw caller + real AgentDockPanel tool-call / approval-diff prettifyRaw callers
    const prettifiedHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(JsonFold, {
          label: 'Tool args',
          rawText: precisionJson,
          prettifyRaw: true,
        }),
      }),
    )
    assertNoOpenDetails(prettifiedHtml)
    expect(prettifiedHtml).toContain('9007199254740993')
    expect(prettifiedHtml).not.toContain('9007199254740992')
    expect(prettifiedHtml).toContain('1.234567890123456789')
    expect(prettifiedHtml).toContain('1.5000')
    expect(prettifiedHtml).toContain('-0')
    expect(prettifiedHtml).toContain('\\u00b5m')
    // Ensure integer-like keys "2" and "1" are NOT reordered as JavaScript Object.keys would do
    expect(prettifiedHtml.indexOf('&quot;2&quot;: &quot;second&quot;')).toBeLessThan(
      prettifiedHtml.indexOf('&quot;1&quot;: &quot;first&quot;'),
    )

    const context: AgentWorkbenchContext = {
      activeProject: null,
      latestRun: null,
      pinnedResource: null,
      brief: DEFAULT_DESIGN_BRIEF,
    }
    const view: AgentSessionView = {
      sessionId: 's-prec',
      sessions: [{ sessionId: 's-prec', title: 'Precision', updatedAt: 1, entryCount: 1 }],
      scopeMode: 'workbench',
      projectName: null,
      projectScopeId: null,
      projectVersion: null,
      state: 'awaiting_approval',
      activeRunId: 'r-prec',
      resumableRunId: null,
      staleBindingConflict: false,
      pendingApproval: {
        runId: 'r-prec',
        toolCallId: 'tc-prec',
        toolName: 'edit_optical_model',
        argumentsJson: precisionJson,
        reason: 'Precision edit',
        proposal: {
          kind: 'model_edit',
          toolName: 'edit_optical_model',
          summary: 'Precision edit',
          fields: [{ label: 'S1', before: precisionJson, after: precisionJson }],
          auditDetails: precisionJson,
        },
      },
      items: [
        {
          kind: 'assistant',
          id: 'a-prec',
          ts: 1,
          content: precisionJson,
          toolCalls: [{ id: 'tc-prec', name: 'edit_optical_model', arguments: precisionJson }],
        },
      ],
      provider: {
        provider: 'ollama',
        baseUrl: DEFAULT_AGENT_PROVIDERS.ollama.baseUrl,
        model: DEFAULT_AGENT_PROVIDERS.ollama.model,
        hasApiKey: false,
        maskedApiKey: '',
        ready: true,
        encryptionAvailable: true,
        profiles: {
          openai_compatible: { ...DEFAULT_AGENT_PROVIDERS.openai_compatible, provider: 'openai_compatible', hasApiKey: false, maskedApiKey: '', ready: false },
          anthropic: { ...DEFAULT_AGENT_PROVIDERS.anthropic, provider: 'anthropic', hasApiKey: false, maskedApiKey: '', ready: false },
          ollama: { ...DEFAULT_AGENT_PROVIDERS.ollama, provider: 'ollama', hasApiKey: false, maskedApiKey: '', ready: true },
        },
      },
    }
    const dockPrecisionHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(AgentDockPanel, {
          bridge: undefined,
          busy: false,
          projectName: null,
          agentContext: context,
          agentPromptText: buildAgentPromptBrief(context, 'en'),
          persistedState: { view, streamingText: '', streamingCalls: [], agentError: null },
          onUnpinResource: () => {},
          onOpenBriefWizard: () => {},
          onMatchBrief: () => {},
          onCopyPrompt: () => {},
          onLog: () => {},
        }),
      }),
    )
    expect((dockPrecisionHtml.match(/9007199254740993/g) ?? []).length).toBe(5)
    expect(dockPrecisionHtml).not.toContain('9007199254740992')
    expect((dockPrecisionHtml.match(/1\.234567890123456789/g) ?? []).length).toBe(5)

    // 3. Lossless AST & Tree node rendering (including duplicate keys)
    const dupJson = '{"dup":9007199254740993,"dup":1.234567890123456789}'
    const parsed = parseLosslessJson(dupJson)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(formatLosslessJson(parsed.node, 2)).toBe(
        '{\n  "dup": 9007199254740993,\n  "dup": 1.234567890123456789\n}',
      )
      const treeHtml = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: 'en',
          children: createElement(JsonTreeNode, {
            nodeKeyLabel: null,
            node: parsed.node,
            depth: 0,
            expandAll: false,
          }),
        }),
      )
      expect(treeHtml).toContain('9007199254740993')
      expect(treeHtml).toContain('1.234567890123456789')
    }
  })
})
