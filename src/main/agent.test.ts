import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractAgentErrorMessage,
  validateAgentRequest,
  type AgentProposalPayload,
  type AgentSessionView,
  type AgentStreamPacket,
} from '../shared/agent'
import type { ProjectResult } from '../shared/contracts'
import {
  AgentProviderConfigStore,
  RimeOpticsLLMBackend,
  normalizeAnthropicMessagesUrl,
  normalizeOpenAICompatibleUrl,
  type SecretCipher,
} from './agent-backend'
import { AgentService, summarizeCompactedContext } from './agent-service'
import { ensureSafeAgentDirectory, MAX_AGENT_FILE_BYTES, openProjectAgentStores, writeSafeJson } from './agent-store'
import { createOpticalApprovalGate, createOpticalTools, formatFixedDecimal, scaleNativeProjectGeometry } from './agent-tools'
import { Engine } from './engine'
import { Interop } from './interop'
import { OperationHistory } from './operation-history'
import { ProjectStore } from './project-store'
import { noticeBytes, readNotices } from './resource-notices'
import { Workspace } from './workspace'

function sseResponse(lines: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${line}\n`))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

const xorCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: plain => Buffer.from(`enc:${plain}`, 'utf8').toString('base64'),
  decrypt: b64 => {
    const decoded = Buffer.from(b64, 'base64').toString('utf8')
    if (!decoded.startsWith('enc:')) throw new Error('Bad cipher')
    return decoded.slice(4)
  },
}

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rimeoptics-agent-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('Agent request schema & provider URL normalization', () => {
  it('validates discriminated requests strictly and rejects embedded URL credentials or unknown keys', () => {
    expect(() => validateAgentRequest({ kind: 'getState', extra: 1 })).toThrow()
    expect(() => validateAgentRequest({
      kind: 'setProvider',
      config: {
        provider: 'openai_compatible',
        baseUrl: 'https://user:secret@api.openai.com/v1',
        model: 'gpt-4.1',
      },
    })).toThrow(/credentials/)
    expect(() => validateAgentRequest({
      kind: 'setProvider',
      config: {
        provider: 'openai_compatible',
        baseUrl: 'file:///etc/passwd',
        model: 'gpt-4.1',
      },
    })).toThrow(/protocol/)

    const validOllama = validateAgentRequest({
      kind: 'setProvider',
      config: {
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:11434/',
        model: 'qwen2.5:14b',
      },
    })
    expect(validOllama.kind).toBe('setProvider')
    if (validOllama.kind === 'setProvider') {
      expect(normalizeOpenAICompatibleUrl(validOllama.config.baseUrl, 'ollama')).toBe('http://127.0.0.1:11434/v1/chat/completions')
    }
    expect(normalizeAnthropicMessagesUrl('https://api.anthropic.com')).toBe('https://api.anthropic.com/v1/messages')
    expect(normalizeAnthropicMessagesUrl('https://gateway.example.com/v1')).toBe('https://gateway.example.com/v1/messages')
  })
})

describe('BYOK provider store & dual-protocol SSE backend', () => {
  it('encrypts API keys on disk, masks views, and supports Ollama without an API key', async () => {
    const dir = await makeTempDir()
    const cfgFile = join(dir, 'agent-providers.json')
    const store = new AgentProviderConfigStore(cfgFile, xorCipher)

    const initial = await store.getView()
    expect(initial.ready).toBe(false)
    expect(initial.profiles.ollama.ready).toBe(true)

    const updated = await store.update({
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-20250514',
      apiKey: 'sk-ant-super-secret-9876',
    })
    expect(updated.ready).toBe(true)
    expect(updated.hasApiKey).toBe(true)
    expect(updated.maskedApiKey).toBe('sk-••••9876')
    expect(JSON.stringify(updated)).not.toContain('sk-ant-super-secret-9876')

    const onDisk = await readFile(cfgFile, 'utf8')
    expect(onDisk).not.toContain('sk-ant-super-secret-9876')

    const reloaded = new AgentProviderConfigStore(cfgFile, xorCipher)
    const resolved = await reloaded.resolveRuntimeLLMConfig()
    expect(resolved.kind).toBe('anthropic')
    expect(resolved.llmConfig.apiKey).toBe('sk-ant-super-secret-9876')
  })

  it('streams Anthropic Messages SSE including tool_use input_json_delta chunks', async () => {
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}
    const backend = new RimeOpticsLLMBackend(async (input, init) => {
      capturedUrl = String(input)
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      return sseResponse([
        'event: content_block_start',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking project..."}}',
        '',
        'event: content_block_start',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"inspect_project"}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}',
        '',
        'event: message_delta',
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":100,"output_tokens":25}}',
        '',
      ])
    })

    const cfg = backend.bindKind({
      baseUrl: 'https://gateway.example.com/v1',
      apiKey: 'ant-key-123',
      model: 'claude-sonnet-4-20250514',
      provider: 'anthropic',
      directMode: true,
    }, 'anthropic')

    const chunks = []
    for await (const chunk of backend.streamChat(cfg, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }])) {
      chunks.push(chunk)
    }

    expect(capturedUrl).toBe('https://gateway.example.com/v1/messages')
    expect(capturedHeaders['x-api-key']).toBe('ant-key-123')
    expect(chunks.some(c => c.type === 'content_delta' && c.delta === 'Checking project...')).toBe(true)
    const tcChunk = chunks.find(c => c.type === 'tool_calls_complete')
    expect(tcChunk && tcChunk.type === 'tool_calls_complete' ? tcChunk.toolCalls[0]?.function.name : '').toBe('inspect_project')
  })
})

describe('.rimeoptics/agent sidecar stores & AgentService durable lifecycle', { timeout: 30_000 }, () => {
  it('isolates sibling projects in the same directory and refuses persisting raw API secrets', async () => {
    const dir = await makeTempDir()
    const projA = join(dir, 'expander.json')
    const projB = join(dir, 'imaging.json')
    await writeFile(projA, '{}')
    await writeFile(projB, '{}')

    const secret = 'sk-live-do-not-persist-me-12345'
    const storesA = await openProjectAgentStores(projA, () => secret)
    const storesB = await openProjectAgentStores(projB, () => secret)
    expect(storesA.scopeId).not.toEqual(storesB.scopeId)

    const sessionA = storesA.getActiveSessionId()
    await storesA.sessionStore.append(sessionA, {
      id: 'entry_1',
      ts: Date.now(),
      kind: 'user_message',
      content: 'Analyze beam expander',
    })

    await expect(storesA.sessionStore.append(sessionA, {
      id: 'entry_leak',
      ts: Date.now(),
      kind: 'user_message',
      content: `Leaked key ${secret}`,
    })).rejects.toThrow(/credential/)

    const reopenedA = await openProjectAgentStores(projA, () => secret)
    expect(reopenedA.scopeId).toBe(storesA.scopeId)
    const loadedA = await reopenedA.sessionStore.load(sessionA)
    expect(loadedA?.entries.length).toBe(1)
    expect(await storesB.sessionStore.load(storesB.getActiveSessionId())).toBeNull()
  })

  it('auto-executes simulation tools, suspends mutating edits with diff proposal, survives reload, and fails closed on external edit', async () => {
    const dir = await makeTempDir()
    const projectPath = join(dir, 'beam_expander.json')
    const initialDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        { instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } },
        { instance_id: 'L2', nominal_pose: { position_mm: [150, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } },
      ],
      optical_models: [],
      observations: [],
    }
    await writeFile(projectPath, JSON.stringify(initialDoc, null, 2))

    const projectStore = new ProjectStore()
    await projectStore.load(projectPath)

    let simCount = 0
    const changedEvents: ProjectResult[] = []
    const streamPackets: AgentStreamPacket[] = []

    const mockWorkspace: any = {
      store: projectStore,
      engine: {
        activeEnvironment: async () => ({ envId: 'env-01', root: dir }),
      },
      async run() {
        simCount++
        return {
          taskId: '11111111-1111-4111-8111-111111111111',
          inputSha256: 'a'.repeat(64),
          command: { exitCode: 0 },
          summary: { ok: true },
          science: { 'simulation_result.json': { status: 'COMPLETE' } },
          scienceErrors: [],
          artifacts: [],
        }
      },
      async edit(editReq: { instanceId: string; position: [number, number, number] }) {
        const doc = JSON.parse(projectStore.snapshot().text)
        const target = doc.components.find((c: any) => c.instance_id === editReq.instanceId)
        target.nominal_pose.position_mm = editReq.position
        return projectStore.replaceFromEngine(JSON.stringify(doc, null, 2))
      },
      async history() { return [] },
    }
    const mockOperations: any = {
      activeId: () => null,
      cancel: async () => ({ id: '', state: 'cancelling' }),
      current: async () => ({ list: () => [] }),
      run: async (_type: string, fn: () => Promise<unknown>) => fn(),
    }
    const mockInterop: any = {}
    const mockOptimization: any = {}

    let modelTurn = 0
    let poseSeq = 0
    const mockFetch = async () => {
      modelTurn++
      if (modelTurn === 1) {
        // Turn 1: auto-run simulation (no approval required)
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_sim_1","type":"function","function":{"name":"run_simulation","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      if (modelTurn === 2) {
        const callId = `call_pose_${++poseSeq}`
        // Turn 2: after simulation result, propose pose edit on L2 (requires approval!)
        return sseResponse([
          `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"${callId}","type":"function","function":{"name":"edit_component_pose","arguments":"{\\"instanceId\\":\\"L2\\",\\"position\\":[155,0,0]}"}}]},"finish_reason":"tool_calls"}]}`,
          'data: [DONE]',
        ])
      }
      // Turn 3: after user approves pose edit, respond with final summary
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"L2 X updated to 155 mm and verified."},"finish_reason":null}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":14,"total_tokens":134}}',
        'data: [DONE]',
      ])
    }

    let busyFlag = false
    const makeService = () => new AgentService({
      workspace: mockWorkspace,
      operations: mockOperations,
      interop: mockInterop,
      optimization: mockOptimization,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: xorCipher,
      fetchImpl: mockFetch,
      getLocale: () => 'zh-CN',
      acquireBusy: () => { if (busyFlag) return false; busyFlag = true; return true },
      releaseBusy: () => { busyFlag = false },
      emitPacket: p => streamPackets.push(p),
      emitProjectChanged: r => changedEvents.push(r),
      emitProgress: () => {},
    })

    const service1 = makeService()
    await service1.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })
    // Opt into manual approval mode to test diff proposal cards, reload persistence, and stale binding fail-closed behavior
    await service1.handle({ kind: 'setAutoApprove', autoApprove: false })

    const suspendedView = (await service1.handle({
      kind: 'send',
      message: '先仿真，再把 L2 移到 X=155 mm',
    })) as AgentSessionView

    // run_simulation executed automatically, then edit_component_pose suspended for approval!
    expect(simCount).toBe(1)
    expect(streamPackets.some(p => p.kind === 'calculation_completed')).toBe(true)
    expect(suspendedView.state).toBe('awaiting_approval')
    expect(suspendedView.pendingApproval?.toolName).toBe('edit_component_pose')
    expect(suspendedView.pendingApproval?.proposal?.fields[0]).toEqual({
      label: 'L2 X (mm)',
      before: '150',
      after: '155',
    })
    // Project file is NOT mutated before approval!
    expect(JSON.parse(projectStore.snapshot().text).components[1].nominal_pose.position_mm[0]).toBe(150)
    service1.dispose()

    // Reload a brand-new AgentService instance from .rimeoptics/agent/ sidecar (simulating app restart)
    const service2 = makeService()
    const reloadedView = await service2.getState()
    expect(reloadedView.state).toBe('awaiting_approval')
    expect(reloadedView.pendingApproval?.toolCallId).toBe('call_pose_1')
    expect(reloadedView.staleBindingConflict).toBe(false)

    // Approve & resume -> applies edit, emits project changed, and completes run!
    const completedView = (await service2.handle({
      kind: 'resolveApproval',
      toolCallId: 'call_pose_1',
      decision: 'allow',
    })) as AgentSessionView

    expect(completedView.state).toBe('settled')
    expect(completedView.pendingApproval).toBeNull()
    expect(JSON.parse(projectStore.snapshot().text).components[1].nominal_pose.position_mm[0]).toBe(155)
    expect(changedEvents.length).toBe(1)
    expect(completedView.items.some(i => i.kind === 'assistant' && i.content.includes('155 mm'))).toBe(true)

    // Verify fail-closed when project bytes change externally while awaiting approval
    modelTurn = 1 // next call will jump to modelTurn === 2 (propose edit_component_pose)
    const suspendedAgain = (await service2.handle({
      kind: 'send',
      message: '再调整一次 L2',
    })) as AgentSessionView
    expect(suspendedAgain.state).toBe('awaiting_approval')

    // Simulate manual GUI edit changing project bytes behind the suspended proposal
    const manualDoc = JSON.parse(projectStore.snapshot().text)
    manualDoc.components[1].nominal_pose.position_mm[0] = 162
    await projectStore.replaceFromEngine(JSON.stringify(manualDoc, null, 2))

    const staleState = await service2.getState()
    expect(staleState.staleBindingConflict).toBe(true)
    await expect(service2.handle({
      kind: 'resolveApproval',
      toolCallId: suspendedAgain.pendingApproval!.toolCallId,
      decision: 'allow',
    })).rejects.toThrow()
    // Manual edit (162 mm) stays intact!
    expect(JSON.parse(projectStore.snapshot().text).components[1].nominal_pose.position_mm[0]).toBe(162)
    service2.dispose()
  })
})

describe('search_lens_library and inspect_library_resource upstream Interop wiring', { timeout: 60_000 }, () => {
  it('maps Interop.search result.candidates, numeric ranges, UNCONFIRMED hints, and Interop.discover cases/fields', async () => {
    let capturedSearchReq: any = null
    const stubHost: any = {
      workspace: { store: new ProjectStore() },
      operations: {},
      optimization: {},
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
      interop: {
        async search(req: unknown) {
          capturedSearchReq = req
          return {
            ok: true,
            snapshot: { id: 'snap-2803', records: 2803 },
            result: {
              mode: 'starting_point',
              total: { evaluated: 18, MATCH: 2, UNCONFIRMED: 5, DOES_NOT_MATCH: 11, listed: 2 },
              candidates: [
                { record_id: 'us2021001', configuration_id: 'cfg1', title: '2.6mm Fisheye Objective', outcome: 'MATCH' },
                { record_id: 'us2022002', configuration_id: null, title: 'Wide Fisheye Lens', outcome: 'MATCH' },
              ],
              page: { limit: 20, offset: 0, returned: 2, next_cursor: 'cursor_abc' },
            },
          }
        },
        async discover() {
          return {
            info: { ok: true, result: { package: { version: '0.4.0' }, records: 2803 } },
            facets: { ok: true, result: { facets: { design_type: ['camera_lens'] } } },
            fields: {
              ok: true,
              result: {
                fields: {
                  'first_order.effective_focal_length_mm': { unit: 'mm', records: 2803, min: 0.4, max: 2500 },
                  'field.half_field_deg': { unit: 'deg', records: 1900, min: 1, max: 115 },
                },
              },
            },
            cases: { ok: true, cases: [{ name: 'achromatic-imaging', title: 'Achromatic doublet' }] },
          }
        },
      },
    }

    const tools = createOpticalTools(stubHost)
    const searchTool = tools.find(t => t.name === 'search_lens_library')!
    const inspectTool = tools.find(t => t.name === 'inspect_library_resource')!

    const searchExec = await searchTool.execute({
      query: '鱼眼',
      eflMinMm: 1.5,
      eflMaxMm: 4.5,
      targetEflMm: 2.6,
      imageCircleMinMm: 11.5,
      where: ['hfov >= 97.5'],
    })

    expect(searchExec.result.success).toBe(true)
    expect(capturedSearchReq.ranges).toEqual([
      { fact: 'first_order.effective_focal_length_mm', min: 1.5, max: 4.5 },
      { fact: 'image_format.image_circle_diameter_mm', min: 11.5 },
    ])
    expect(capturedSearchReq.targetEfl).toEqual({ value: 2.6 })
    expect((searchExec.result.data as any).listed).toBe(2)
    expect((searchExec.result.data as any).returned).toBe(2)
    expect((searchExec.result.data as any).nextCursor).toBe('cursor_abc')
    expect((searchExec.result.data as any).candidates).toHaveLength(2)
    expect((searchExec.result.data as any).candidates[0].record_id).toBe('us2021001')

    const discoverExec = await inspectTool.execute({ action: 'discover' })
    expect(discoverExec.result.success).toBe(true)
    expect((discoverExec.result.data as any).cases).toHaveLength(1)
    expect((discoverExec.result.data as any).fields).toHaveLength(2)
    expect((discoverExec.result.data as any).fields[1].field).toBe('field.half_field_deg')
  })

  it('guides missing-runtime failures to prepare_private_runtime approval without requiring manual CLI bootstrap', async () => {
    const dir = await makeTempDir()
    let runtimeReady = false
    const mockWorkspace: any = {
      store: new ProjectStore(),
      engine: {
        activeEnvironment: async () => ({ envId: 'runtime-default', root: dir }),
        async setup() {
          runtimeReady = true
          return []
        },
      },
      history: async () => [],
    }
    const mockOperations: any = {
      activeId: () => null,
      cancel: async () => ({ id: '', state: 'cancelling' }),
      current: async () => ({ list: () => [] }),
      run: async (_type: string, fn: () => Promise<unknown>) => fn(),
    }
    const mockInterop: any = {
      async search() {
        if (!runtimeReady) throw new Error('Cannot start the private runtime. Open Environment and prepare it.')
        return {
          ok: true,
          snapshot: { id: 'snap-1', records: 2803 },
          result: {
            mode: 'starting_point',
            total: { evaluated: 5, MATCH: 1, UNCONFIRMED: 0, DOES_NOT_MATCH: 4, listed: 1 },
            candidates: [{ record_id: 'us2025099', configuration_id: null, title: '2.6mm Fisheye', outcome: 'MATCH' }],
            page: { limit: 20, offset: 0, returned: 1, next_cursor: null },
          },
        }
      },
    }

    let step = 0
    const mockFetch = async () => {
      step++
      if (step === 1) {
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_search_1","type":"function","function":{"name":"search_lens_library","arguments":"{\\"query\\":\\"fisheye\\",\\"targetEflMm\\":2.6}"}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      if (step === 2) {
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_prep_1","type":"function","function":{"name":"prepare_private_runtime","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      if (step === 3) {
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_search_2","type":"function","function":{"name":"search_lens_library","arguments":"{\\"query\\":\\"fisheye\\",\\"targetEflMm\\":2.6}"}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"Found 2.6mm Fisheye (us2025099)."},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ])
    }

    let busy = false
    const service = new AgentService({
      workspace: mockWorkspace,
      operations: mockOperations,
      interop: mockInterop,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: xorCipher,
      fetchImpl: mockFetch,
      getLocale: () => 'zh-CN',
      acquireBusy: () => { if (busy) return false; busy = true; return true },
      releaseBusy: () => { busy = false },
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await service.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })
    await service.handle({ kind: 'setAutoApprove', autoApprove: false })

    const suspended = (await service.handle({ kind: 'send', message: '查 2.6mm 鱼眼镜头' })) as AgentSessionView
    expect(suspended.state).toBe('awaiting_approval')
    expect(suspended.pendingApproval?.toolName).toBe('prepare_private_runtime')
    expect(suspended.pendingApproval?.proposal?.kind).toBe('prepare_runtime')
    const firstFailure = suspended.items.find(i => i.kind === 'tool_result' && !i.success)
    expect(firstFailure && firstFailure.kind === 'tool_result' ? firstFailure.message : '').not.toContain('runtime:bootstrap')
    expect(firstFailure && firstFailure.kind === 'tool_result' ? firstFailure.message : '').toContain('prepare_private_runtime')

    const finished = (await service.handle({
      kind: 'resolveApproval',
      toolCallId: 'c_prep_1',
      decision: 'allow',
    })) as AgentSessionView
    expect(runtimeReady).toBe(true)
    expect(finished.state).toBe('settled')
    expect(finished.items.some(i => i.kind === 'assistant' && i.content.includes('us2025099'))).toBe(true)
    service.dispose()
  })

  const runtimePython = existsSync(resolve('.runtime/venv/Scripts/python.exe'))
    ? process.cwd()
    : existsSync(resolve('../../.runtime/venv/Scripts/python.exe'))
      ? resolve('../..')
      : null

  it.skipIf(!runtimePython)('executes real search_lens_library ("鱼眼", targetEflMm=2.6) and inspect_library_resource against installed Python .runtime', async () => {
    const engine = new Engine(process.execPath, process.cwd(), true, runtimePython!)
    const interop = new Interop(engine)
    const tools = createOpticalTools({
      workspace: { store: new ProjectStore() } as any,
      operations: {} as any,
      interop,
      optimization: {} as any,
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })
    const searchTool = tools.find(t => t.name === 'search_lens_library')!
    const inspectTool = tools.find(t => t.name === 'inspect_library_resource')!

    const disc = await inspectTool.execute({ action: 'discover' })
    expect(disc.result.success).toBe(true)
    expect(((disc.result.data as any).cases as unknown[]).length).toBeGreaterThanOrEqual(20)
    expect(((disc.result.data as any).fields as unknown[]).length).toBeGreaterThan(10)

    const fisheye = await searchTool.execute({
      query: '鱼眼',
      targetEflMm: 2.6,
      includeUnconfirmed: true,
    })
    expect(fisheye.result.success).toBe(true)
    const candidates = (fisheye.result.data as any).candidates as any[]
    expect(candidates.length).toBeGreaterThan(0)

    const top = candidates[0]
    const inspected = await inspectTool.execute({
      action: 'lens',
      id: top.record_id,
      ...(top.configuration_id ? { configuration: top.configuration_id } : {}),
    })
    expect(inspected.result.success).toBe(true)
    expect((inspected.result.data as any).componentCount).toBeGreaterThan(0)
  })
})

describe('workspace design synchronization, geometric scaling, and workbench-to-project session migration', { timeout: 90_000 }, () => {
  it('formats fixed-point decimals without scientific notation and uniformly scales _mm & aspheric_coefficients', () => {
    expect(formatFixedDecimal(0)).toBe('0')
    expect(formatFixedDecimal(3.5 * 0.3)).toBe('1.05')
    expect(formatFixedDecimal(-0.0000835554)).toBe('-0.0000835554')
    expect(formatFixedDecimal(1.2e10)).toBe('12000000000')

    const sample = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [{ instance_id: 'L1', optical_model_id: 'M1', nominal_pose: { position_mm: [0, 0, 10], quaternion_wxyz: [1, 0, 0, 0] } }],
      optical_models: [{
        model_id: 'M1',
        model: {
          model_kind: 'SURFACE_SEQUENCE',
          surfaces: [{
            surface_id: 'S1',
            vertex_z_mm: '2.0',
            radius_mm: '10.0',
            clear_radius_mm: '4.0',
            aspheric_coefficients: ['0.001', '-0.00002'],
          }],
        },
      }],
      model_materials: [{ material_id: 'G1', absorption_coefficient_per_mm: '0.005' }],
    }
    const scaled = scaleNativeProjectGeometry(sample, 0.5)
    expect(scaled.components[0].nominal_pose.position_mm).toEqual([0, 0, 5])
    expect(scaled.optical_models[0].model.surfaces[0].vertex_z_mm).toBe('1')
    expect(scaled.optical_models[0].model.surfaces[0].radius_mm).toBe('5')
    expect(scaled.optical_models[0].model.surfaces[0].clear_radius_mm).toBe('2')
    // A4 scales by 0.5^-3 = 8; A6 scales by 0.5^-5 = 32
    expect(scaled.optical_models[0].model.surfaces[0].aspheric_coefficients).toEqual(['0.008', '-0.00064'])
    // Intrinsic bulk material constant is preserved
    expect(scaled.model_materials[0].absorption_coefficient_per_mm).toBe('0.005')
  })

  it('materializes a design from an empty workbench, runs simulation + analysis in the same turn, emits UI sync events, and migrates chat history to .rimeoptics/agent/', async () => {
    const dir = await makeTempDir()
    const newProjectPath = join(dir, 'fisheye-2p6mm.json')
    const projectStore = new ProjectStore()
    const streamPackets: AgentStreamPacket[] = []
    const changedEvents: any[] = []
    const taskId = '22222222-2222-4222-8222-222222222222'
    const analysisId = '33333333-3333-4333-8333-333333333333'

    const mockWorkspace: any = {
      store: projectStore,
      engine: {
        root: dir,
        activeEnvironment: async () => ({ envId: 'runtime-default', root: dir }),
        doctor: async () => ({ exitCode: 0, stdout: '{}', stderr: '', truncated: false }),
        command: async () => ({
          executable: 'python',
          args: ['project', 'check'],
          cwd: dir,
          exitCode: 0,
          stdout: JSON.stringify({ status: 'ACCEPTED', project_hash: 'deadbeef'.repeat(8) }),
          stderr: '',
          truncated: false,
        }),
      },
      async run() {
        return {
          taskId,
          inputSha256: createHash('sha256').update(projectStore.bytes()).digest('hex'),
          command: { executable: 'python', args: ['project', 'run'], cwd: dir, exitCode: 0, stdout: '{}', stderr: '', truncated: false },
          summary: { status: 'PASS' },
          science: { 'optical_scene.json': { schema: 'opensci.optical_simulation_scene', schema_version: '3.0', elements: [], observation_planes: [], beam_paths: [] } },
          scienceErrors: [],
          artifacts: [],
        }
      },
      async analyze(req: any) {
        return {
          analysisId,
          taskId: req.taskId,
          inputSha256: createHash('sha256').update(projectStore.bytes()).digest('hex'),
          environment: null,
          request: req,
          settings: req,
          command: { executable: 'python', args: ['results', req.kind], cwd: dir, exitCode: 0, stdout: '{}', stderr: '', truncated: false },
          data: { focal_length_mm: 2.6, fov_deg: 200 },
          error: null,
        }
      },
      history: async () => [],
    }
    const mockOperations: any = {
      activeId: () => null,
      cancel: async () => ({ id: '', state: 'cancelling' }),
      current: async () => ({ list: () => [] }),
      run: async (_type: string, fn: () => Promise<unknown>) => fn(),
    }

    const fisheyeDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [{ instance_id: 'FISHEYE', optical_model_id: 'M_FISH', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } }],
      optical_models: [{ model_id: 'M_FISH', model: { model_kind: 'SURFACE_SEQUENCE', surfaces: [{ surface_id: 'S1', vertex_z_mm: '0', radius_mm: '12', clear_radius_mm: '6' }], media: [] } }],
      observations: [{ observation_id: 'sensor', pose: { position_mm: [0, 0, 12], quaternion_wxyz: [1, 0, 0, 0] }, aperture: { shape: 'rectangle', half_width_mm: 4.8, half_height_mm: 3.6 } }],
    }

    let turn = 0
    const mockFetch = async () => {
      turn++
      if (turn === 1) {
        const argsStr = JSON.stringify({
          summary: '2.6mm 1/1.3" 200° Fisheye Design',
          projectJson: fisheyeDoc,
          suggestedFilename: 'fisheye-2p6mm.json',
        })
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_apply_1', type: 'function', function: { name: 'apply_native_project_design', arguments: argsStr } }] }, finish_reason: 'tool_calls' }] })}`,
          'data: [DONE]',
        ])
      }
      if (turn === 2) {
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_sim_fish","type":"function","function":{"name":"run_simulation","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      if (turn === 3) {
        const argsStr = JSON.stringify({ taskId, kind: 'describe' })
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_ana_fish', type: 'function', function: { name: 'analyze_simulation', arguments: argsStr } }] }, finish_reason: 'tool_calls' }] })}`,
          'data: [DONE]',
        ])
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"已完成 2.6mm 1/1.3 靶面鱼眼镜头设计并同步至左侧设计页面、光路与分析面板。"},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ])
    }

    let busy = false
    const service = new AgentService({
      workspace: mockWorkspace,
      operations: mockOperations,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: xorCipher,
      fetchImpl: mockFetch,
      getLocale: () => 'zh-CN',
      acquireBusy: () => { if (busy) return false; busy = true; return true },
      releaseBusy: () => { busy = false },
      emitPacket: p => streamPackets.push(p),
      emitProjectChanged: r => changedEvents.push(r),
      emitProgress: () => {},
      promptNewProjectPath: async () => newProjectPath,
    })
    await service.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })
    await service.handle({ kind: 'setAutoApprove', autoApprove: false })

    // Start from blank workbench (!projectStore.loaded)
    expect(projectStore.loaded).toBe(false)
    const awaitingView = (await service.handle({
      kind: 'send',
      message: '设计一枚1/1.3靶面，焦距是2.6mm的鱼眼镜头，fov在195°-210°之间',
    })) as AgentSessionView

    expect(awaitingView.scopeMode).toBe('workbench')
    expect(awaitingView.state).toBe('awaiting_approval')
    expect(awaitingView.pendingApproval?.toolName).toBe('apply_native_project_design')
    expect(awaitingView.pendingApproval?.proposal?.kind).toBe('apply_design')

    // Approve -> saves & loads fisheye-2p6mm.json, runs simulation, runs describe analysis, and migrates history to project sidecar!
    const doneView = (await service.handle({
      kind: 'resolveApproval',
      toolCallId: 'call_apply_1',
      decision: 'allow',
    })) as AgentSessionView

    expect(projectStore.loaded).toBe(true)
    expect(projectStore.snapshot().name).toBe('fisheye-2p6mm.json')
    expect(changedEvents).toHaveLength(1)
    expect(changedEvents[0].action).toBe('opened')
    expect(streamPackets.some(p => p.kind === 'calculation_completed')).toBe(true)
    expect(streamPackets.some(p => p.kind === 'analysis_completed')).toBe(true)

    // Session automatically migrated from workbench to project sidecar without losing chat messages!
    expect(doneView.scopeMode).toBe('project')
    expect(doneView.projectName).toBe('fisheye-2p6mm.json')
    expect(doneView.state).toBe('settled')
    expect(doneView.items.some(i => i.kind === 'user' && i.content.includes('2.6mm的鱼眼镜头'))).toBe(true)
    expect(doneView.items.some(i => i.kind === 'assistant' && i.content.includes('同步至左侧设计页面'))).toBe(true)
    service.dispose()
  })

  const runtimePython = existsSync(resolve('.runtime/venv/Scripts/python.exe'))
    ? process.cwd()
    : existsSync(resolve('../../.runtime/venv/Scripts/python.exe'))
      ? resolve('../..')
      : null

  it.skipIf(!runtimePython)('materializes scaled fisheye library lens & ZMX prescription via real os-optics Engine and synchronizes simulation + analysis', async () => {
    const dir = await makeTempDir()
    const engine = new Engine(process.execPath, process.cwd(), true, runtimePython!)
    const store = new ProjectStore()
    const workspace = new Workspace(store, engine)
    const operations = new OperationHistory(store, engine)
    const interop = new Interop(engine)
    const mutated: any[] = []
    const calculations: any[] = []
    const analyses: any[] = []

    const fishDest = join(dir, 'fisheye-library-2p6mm.json')
    const tools = createOpticalTools({
      workspace,
      operations,
      interop,
      optimization: {} as any,
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: r => mutated.push(r),
      onCalculationCompleted: r => calculations.push(r),
      onAnalysisCompleted: a => analyses.push(a),
      promptNewProjectPath: async () => fishDest,
    })

    const loadResTool = tools.find(t => t.name === 'load_library_resource_to_workspace')!
    const applyDesignTool = tools.find(t => t.name === 'apply_native_project_design')!
    const runSimTool = tools.find(t => t.name === 'run_simulation')!
    const analyzeTool = tools.find(t => t.name === 'analyze_simulation')!

    // 1. Materialize real circular fisheye lens-00219ae7141e (8.15 mm) scaled to 2.6 mm for 1/1.3" sensor (9.6x7.2 mm)
    const loaded = await loadResTool.execute({
      kind: 'lens',
      id: 'lens-00219ae7141e',
      scaleFactor: 2.6 / 8.15,
      observationHalfWidthMm: 4.8,
      observationHalfHeightMm: 3.6,
      suggestedFilename: 'fisheye-library-2p6mm.json',
    })
    expect(loaded.result.success).toBe(true)
    expect(store.loaded).toBe(true)
    expect(store.snapshot().name).toBe('fisheye-library-2p6mm.json')
    expect(mutated).toHaveLength(1)
    expect(mutated[0].action).toBe('opened')
    // Verify attribution notices sidecar was written and passes hash validation
    expect(await readNotices(fishDest)).toBeDefined()

    // 2. Run real os-optics ray-trace simulation & describe analysis on the materialized 2.6mm fisheye
    const sim = await runSimTool.execute({})
    expect(sim.result.success).toBe(true)
    expect(calculations).toHaveLength(1)
    const simTaskId = String((sim.result.data as any).taskId)

    const desc = await analyzeTool.execute({ taskId: simTaskId, kind: 'describe' })
    expect(desc.result.success).toBe(true)
    expect(analyses).toHaveLength(1)
    expect(analyses[0].analysisId).toBe((desc.result.data as any).analysisId)

    // 3. Invalid ZMX prescription is refused cleanly without corrupting the loaded fisheye project
    const beforeBytes = store.bytes()
    const badZmx = await applyDesignTool.execute({
      zmxPrescription: [
        'VERS 140124 258 36214',
        'MODE SEQ',
        'UNIT MM X W X CM MR CPMM',
        'ENPD 1.3',
        'FTYP 0 0 1 1 0 0 0',
        'XFLN 0',
        'YFLN 0',
        'FWGN 1',
        'WAVM 1 0.5875618 1',
        'PWAV 1',
        'SURF 0',
        '  TYPE STANDARD',
        '  CURV 0.0',
        '  DISZ INFINITY',
        'SURF 1',
        '  STOP',
        '  TYPE STANDARD',
        '  CURV 0.5', // radius 2.0 mm < DIAM 5.0 mm -> SURFACE_INVALID!
        '  DISZ 2.0',
        '  GLAS ___BLANK 1 0 1.5168 64.17 0 0 0 0 0 0',
        '  DIAM 5.0',
        'SURF 2',
        '  TYPE STANDARD',
        '  CURV 0.0',
        '  DISZ 5.0',
        '  DIAM 5.0',
        'SURF 3',
        '  TYPE STANDARD',
        '  CURV 0.0',
        '  DISZ 0.0',
        '  DIAM 5.0',
      ].join('\n'),
    })
    expect(badZmx.result.success).toBe(false)
    expect(badZmx.result.message).toContain('PRESCRIPTION_IMPORT_INVALID')
    expect(badZmx.result.message).toContain('SURFACE_INVALID')
    expect(store.bytes().equals(beforeBytes)).toBe(true)

    // 4. Valid ZMX sequential prescription compiles to opensci.project 2.0, updates active project with Undo backup!
    const validZmx = await applyDesignTool.execute({
      summary: 'Compile custom 2-group wide-angle ZMX into active project',
      zmxPrescription: [
        'VERS 140124 258 36214',
        'MODE SEQ',
        'UNIT MM X W X CM MR CPMM',
        'ENPD 1.3',
        'FTYP 0 0 3 3 0 0 0',
        'XFLN 0 0 0',
        'YFLN 0 30 60',
        'FWGN 1 1 1',
        'WAVM 1 0.4861327 1',
        'WAVM 2 0.5875618 1',
        'WAVM 3 0.6562725 1',
        'PWAV 2',
        'SURF 0',
        '  TYPE STANDARD',
        '  CURV 0.0',
        '  DISZ INFINITY',
        'SURF 1',
        '  TYPE STANDARD',
        '  CURV 0.08',
        '  DISZ 1.2',
        '  GLAS ___BLANK 1 0 1.8042 46.5 0 0 0 0 0 0',
        '  DIAM 6.0',
        'SURF 2',
        '  TYPE STANDARD',
        '  CURV 0.20',
        '  DISZ 2.5',
        '  DIAM 3.5',
        'SURF 3',
        '  STOP',
        '  TYPE STANDARD',
        '  CURV 0.0',
        '  DISZ 1.0',
        '  DIAM 1.2',
        'SURF 4',
        '  TYPE STANDARD',
        '  CURV 0.18',
        '  DISZ 1.8',
        '  GLAS ___BLANK 1 0 1.6511 55.9 0 0 0 0 0 0',
        '  DIAM 2.5',
        'SURF 5',
        '  TYPE STANDARD',
        '  CURV -0.22',
        '  DISZ 3.2',
        '  DIAM 2.8',
        'SURF 6',
        '  TYPE STANDARD',
        '  CURV 0.0',
        '  DISZ 0.0',
        '  DIAM 4.8',
      ].join('\n'),
      observationHalfWidthMm: 4.8,
      observationHalfHeightMm: 3.6,
    })
    expect(validZmx.result.success).toBe(true)
    expect(store.snapshot().canUndo).toBe(true)
    expect(mutated).toHaveLength(2)
    expect(mutated[1].action).toBe('saved')
    expect(JSON.parse(store.snapshot().text).observations[0].aperture).toEqual({
      shape: 'rectangle',
      half_width_mm: 4.8,
      half_height_mm: 3.6,
    })

    // 5. Reader audit (including model-glass dispersion warning & source SHA-256) is surfaced in preflight AND persisted in .notices.json
    const zmxWithWarnings = [
      'VERS 140124 258 36214',
      'MODE SEQ',
      'UNIT MM X W X CM MR CPMM',
      'ENPD 1.3',
      'FTYP 0 0 2 3 0 0 0',
      'XFLN 0 0',
      'YFLN 0 30',
      'FWGN 1 1',
      'ZVDX 0 0.1',
      'WAVM 1 0.4861327 1',
      'WAVM 2 0.5875618 1',
      'WAVM 3 0.6562725 1',
      'PWAV 2',
      'SURF 0',
      '  TYPE STANDARD',
      '  CURV 0.0',
      '  DISZ INFINITY',
      'SURF 1',
      '  STOP',
      '  TYPE STANDARD',
      '  CURV 0.08',
      '  DISZ 1.5',
      '  GLAS ___BLANK 1 0 1.8042 46.5 0 0 0 0 0 0',
      '  DIAM 4.0',
      'SURF 2',
      '  TYPE STANDARD',
      '  CURV -0.08',
      '  DISZ 6.0',
      '  DIAM 4.0',
      'SURF 3',
      '  TYPE STANDARD',
      '  CURV 0.0',
      '  DISZ 0.0',
      '  DIAM 5.0',
    ].join('\n')

    const gate = createOpticalApprovalGate({
      workspace,
      operations,
      interop,
      optimization: {} as any,
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })
    const preflightDecision = await gate.preflight({
      runId: 'run_audit_1',
      toolCall: {
        id: 'tc_audit_1',
        type: 'function',
        function: {
          name: 'apply_native_project_design',
          arguments: JSON.stringify({ zmxPrescription: zmxWithWarnings }),
        },
      },
      annotations: applyDesignTool.annotations,
    })
    expect(preflightDecision.action).toBe('suspend')
    if (preflightDecision.action === 'suspend') {
      const prop = preflightDecision.proposal as unknown as AgentProposalPayload
      expect(prop.warning).toContain('VIGNETTING_NOT_MODELLED')
      expect(prop.warning).toContain('MATERIAL_DISPERSION_NOT_MODELLED')
      expect(prop.auditDetails).toContain('assumptions')
      expect(prop.auditDetails).toContain('MODEL-1.8042-46.5')
    }

    const auditedCommit = await applyDesignTool.execute({ zmxPrescription: zmxWithWarnings })
    expect(auditedCommit.result.success).toBe(true)
    const updatedNoticesBuf = await readNotices(fishDest)
    expect(updatedNoticesBuf).toBeDefined()
    const updatedNoticesText = updatedNoticesBuf!.toString('utf8')
    expect(updatedNoticesText).toContain('VIGNETTING_NOT_MODELLED')
    expect(updatedNoticesText).toContain('agent-prescription.zmx')

    // 6. Unknown glass name is strictly refused (--unknown-glass refuse), never silently substituted!
    const snapshotBeforeUnknownGlass = store.bytes()
    const unknownGlassZmx = zmxWithWarnings.replace(
      'GLAS ___BLANK 1 0 1.8042 46.5 0 0 0 0 0 0',
      'GLAS THIS_GLASS_DOES_NOT_EXIST_XYZ 0 0',
    )
    const refusedGlass = await applyDesignTool.execute({ zmxPrescription: unknownGlassZmx })
    expect(refusedGlass.result.success).toBe(false)
    expect(refusedGlass.result.message).toMatch(/GLASS_UNKNOWN|PRESCRIPTION_IMPORT_INVALID/)
    expect(store.bytes().equals(snapshotBeforeUnknownGlass)).toBe(true)
  })
})

describe('review regression safeguards: incremental compaction, storage byte bounds/sharding, and transactional notices rollback', { timeout: 30_000 }, () => {
  it('incrementally extracts and preserves constraints, decisions, completed/failed tools, and references across compactions', () => {
    const firstPass = summarizeCompactedContext({
      messages: [
        {
          id: 'm1',
          createdAt: 1,
          role: 'user',
          content: '设计一枚1/1.3靶面，焦距2.6mm，总长<=18mm，禁止使用含铅玻璃的鱼眼镜头',
        },
        {
          id: 'm2',
          createdAt: 2,
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'tc1',
              type: 'function',
              function: { name: 'search_lens_library', arguments: '{"query":"fisheye","targetEflMm":2.6}' },
            },
          ],
        },
        {
          id: 'm3',
          createdAt: 3,
          role: 'tool',
          toolCallId: 'tc1',
          content: JSON.stringify({
            success: true,
            message: 'Found 2 listed lens configuration(s).',
            data: { candidates: [{ record_id: 'lens-00219ae7141e' }] },
          }),
        },
        {
          id: 'm4',
          createdAt: 4,
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'tc2',
              type: 'function',
              function: { name: 'apply_native_project_design', arguments: '{"zmxPrescription":"..."}' },
            },
          ],
        },
        {
          id: 'm5',
          createdAt: 5,
          role: 'tool',
          toolCallId: 'tc2',
          content: JSON.stringify({
            success: false,
            message: 'Kit refused (PRESCRIPTION_IMPORT_INVALID): SURFACE_INVALID on S2',
          }),
        },
        {
          id: 'm6',
          createdAt: 6,
          role: 'assistant',
          content: '排除单球面负前组方案，决定采用 lens-00219ae7141e 按 0.319x 等比缩放作为起点。是否同时限制 F/# <= 2.0？',
        },
        {
          id: 'm7',
          createdAt: 7,
          role: 'user',
          content: '继续优化',
        },
      ],
    })

    // Original goal is NOT overwritten by trailing "继续优化"
    expect(firstPass.goal).toContain('焦距2.6mm')
    expect(firstPass.goal).not.toBe('继续优化')
    expect(firstPass.constraints.some(c => c.includes('总长<=18mm'))).toBe(true)
    expect(firstPass.constraints.some(c => c.includes('禁止使用含铅玻璃'))).toBe(true)
    expect(firstPass.completedWork.some(w => w.includes('[search_lens_library]'))).toBe(true)
    expect(firstPass.failedTools.some(f => f.includes('SURFACE_INVALID'))).toBe(true)
    expect(firstPass.decisions.some(d => d.includes('排除单球面负前组方案'))).toBe(true)
    expect(firstPass.references).toContain('lens-00219ae7141e')
    expect(firstPass.nextSteps.some(n => n.includes('继续优化'))).toBe(true)

    // Second incremental compaction retains earlier foundational constraints & references while merging new simulation evidence
    const secondPass = summarizeCompactedContext({
      previousSummary: firstPass,
      messages: [
        {
          id: 'm8',
          createdAt: 8,
          role: 'user',
          content: '光圈要求 F/# <= 1.8，并保存为 fisheye-final.json',
        },
        {
          id: 'm9',
          createdAt: 9,
          role: 'assistant',
          content: '已完成缩放与光圈设定，仿真验证通过。',
        },
      ],
    })

    expect(secondPass.goal).toBe(firstPass.goal)
    expect(secondPass.constraints.some(c => c.includes('禁止使用含铅玻璃'))).toBe(true)
    expect(secondPass.constraints.some(c => c.includes('F/# <= 1.8'))).toBe(true)
    expect(secondPass.references).toContain('lens-00219ae7141e')
    expect(secondPass.references).toContain('fisheye-final.json')
    expect(secondPass.decisions.some(d => d.includes('排除单球面负前组方案'))).toBe(true)
    expect(secondPass.decisions.some(d => d.includes('仿真验证通过'))).toBe(true)
  })

  it('enforces MAX_AGENT_FILE_BYTES before atomicWrite and automatically shards growing entries, checkpoints, and ledger across readable part files', async () => {
    const dir = await makeTempDir()
    const safeDir = await ensureSafeAgentDirectory(dir, ['bounds-check'])
    const targetFile = join(safeDir, 'oversized.json')

    // Seed a valid small file first, then attempt an >16 MiB write: must reject BEFORE touching disk!
    await writeSafeJson(dir, targetFile, { ok: true })
    const hugeString = 'A'.repeat(MAX_AGENT_FILE_BYTES + 256)
    await expect(writeSafeJson(dir, targetFile, { hugeString })).rejects.toThrow('16 MiB')
    expect(JSON.parse(await readFile(targetFile, 'utf8'))).toEqual({ ok: true })

    // Verify segmented sharding for entries, checkpoints, and shared project ledger at a small 1.2 KiB shard threshold
    const projPath = join(dir, 'sharded-project.json')
    await writeFile(projPath, '{"schema":"opensci.project","project_schema_version":"2.0"}', 'utf8')
    const stores1 = await openProjectAgentStores(projPath, undefined, { maxShardBytes: 1200 })
    const sid = stores1.getActiveSessionId()

    for (let i = 0; i < 8; i++) {
      await stores1.sessionStore.append(sid, {
        id: `entry_${i}`,
        ts: 1000 + i,
        kind: 'user_message',
        content: `Optical design iteration ${i}: ${'surface radius & asphere notes '.repeat(12)}`,
      })
      await stores1.sessionStore.saveCheckpoint({
        checkpointId: `cp_${i}`,
        sessionId: sid,
        ...(i > 0 ? { parentId: `cp_${i - 1}` } : {}),
        createdAt: 1000 + i,
        entrySeq: i + 1,
        contextDigest: `digest_${i}_${'f'.repeat(40)}`,
        label: `step-${i}-${'checkpoint-meta-'.repeat(8)}`,
      })
      await stores1.ledger.append({
        runId: `run_${i}`,
        seq: 1,
        ts: 2000 + i,
        event: {
          kind: 'tool_intent',
          toolCallId: `tc_shard_${i}`,
          tool: 'search_lens_library',
          argsDigest: `args_${i}_${'a'.repeat(48)}`,
        },
      })
    }

    // Confirm multiple shard files + manifest were written on disk
    const projectsRoot = join(dir, '.rimeoptics', 'agent', 'projects')
    const [projKey] = await readdir(projectsRoot)
    const ledgerDir = join(projectsRoot, projKey!)
    const ledgerFiles = await readdir(ledgerDir)
    expect(ledgerFiles).toContain('ledger.manifest.json')
    expect(ledgerFiles.filter(f => f.startsWith('ledger.part-')).length).toBeGreaterThan(1)

    const sessionFiles = await readdir(join(ledgerDir, 'sessions', sid))
    expect(sessionFiles).toContain('entries.manifest.json')
    expect(sessionFiles.filter(f => f.startsWith('entries.part-')).length).toBeGreaterThan(1)
    expect(sessionFiles).toContain('checkpoints.manifest.json')
    expect(sessionFiles.filter(f => f.startsWith('checkpoints.part-')).length).toBeGreaterThan(1)

    // Reopen fresh stores from disk (simulating app restart) -> every shard reassembles cleanly!
    const stores2 = await openProjectAgentStores(projPath, undefined, { maxShardBytes: 1200 })
    const reloadedSnap = await stores2.sessionStore.load(sid)
    expect(reloadedSnap?.entries).toHaveLength(8)
    expect((await stores2.sessionStore.listCheckpoints(sid))).toHaveLength(8)
    for (let i = 0; i < 8; i++) {
      const rec = await stores2.ledger.getToolExecution(`tc_shard_${i}`)
      expect(rec?.runId).toBe(`run_${i}`)
    }
  })

  it('rolls back project bytes and omits mutation events when notices sidecar write fails, and supports undo/redo of notices', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'atomic-notices.json')
    const initialText = JSON.stringify({ schema: 'opensci.project', project_schema_version: '2.0', components: [] }, null, 2)
    await writeFile(projPath, initialText, 'utf8')

    const store = new ProjectStore()
    await store.load(projPath)
    const originalBytes = store.bytes()

    const nextText = JSON.stringify({
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [{ instance_id: 'L1' }],
    }, null, 2)
    const validNotices = noticeBytes(Buffer.from(nextText, 'utf8'), { package: 'os-optics-lens', version: '0.4.0' })

    // Fault-inject notices write failure by placing a directory at `${projPath}.notices.json`
    // Wait: readNotices runs before write; to test write-phase failure AFTER project write, make a non-existent notices
    // fail during atomicWrite by locking or passing a directory conflict created only for rename:
    // Actually on Windows/POSIX, if `${projPath}.notices.json` does not exist during readNotices, we can test
    // ProjectStore's rollback by mocking/blocking rename target as an empty directory right or testing travel/replace:
    // Wait: readNotices checks `${projPath}.notices.json` first; let's verify BOTH:
    // (a) corrupt/directory at `${projPath}.notices.json` refuses upfront without changing bytes, AND
    // (b) a write failure inside atomicWrite(`${projPath}.notices.json`) AFTER `writeProjectAndManifest` rolls back `projPath`!
    const noticesDirConflict = `${projPath}.notices.json`
    await mkdir(noticesDirConflict)
    await expect(store.replaceFromEngine(nextText, validNotices)).rejects.toThrow()
    expect(store.bytes().equals(originalBytes)).toBe(true)
    expect((await readFile(projPath)).equals(originalBytes)).toBe(true)
    expect(store.snapshot().canUndo).toBe(false)
    await rm(noticesDirConflict, { recursive: true, force: true })

    // Now test write-phase failure AFTER writeProjectAndManifest has already written `nextText` to `projPath`:
    // Create a read-only file at `${projPath}.notices.json` with valid initial notices content!
    // readNotices() succeeds because it only reads the read-only file, writeProjectAndManifest() writes `projPath`,
    // and then atomicWrite(`${projPath}.notices.json`) fails with EPERM/EACCES on Windows rename over read-only target!
    const priorNotices = noticeBytes(originalBytes, { initial: true })
    await writeFile(noticesDirConflict, priorNotices)
    const { chmod, open: openFile } = await import('node:fs/promises')
    await chmod(noticesDirConflict, 0o444)
    const lockedReader = await openFile(noticesDirConflict, 'r')
    try {
      await expect(store.replaceFromEngine(nextText, validNotices)).rejects.toThrow()
      // Verify full rollback of BOTH project file on disk AND in-memory ProjectStore after writeProjectAndManifest ran!
      expect(store.bytes().equals(originalBytes)).toBe(true)
      expect((await readFile(projPath)).equals(originalBytes)).toBe(true)
      expect((await readFile(noticesDirConflict)).equals(priorNotices)).toBe(true)
      expect(store.snapshot().canUndo).toBe(false)
    } finally {
      await lockedReader.close().catch(() => {})
      await chmod(noticesDirConflict, 0o666).catch(() => {})
      await rm(noticesDirConflict, { force: true }).catch(() => {})
    }

    // Finally verify clean transactional commit + Undo/Redo restoring BOTH project bytes AND notices sidecar existence!
    await store.replaceFromEngine(nextText, validNotices)
    expect(store.snapshot().text).toBe(nextText)
    expect((await readNotices(projPath))?.equals(validNotices)).toBe(true)

    await store.travel('undo')
    expect(store.bytes().equals(originalBytes)).toBe(true)
    expect(await readNotices(projPath)).toBeUndefined()

    await store.travel('redo')
    expect(store.snapshot().text).toBe(nextText)
    expect((await readNotices(projPath))?.equals(validNotices)).toBe(true)
  })
})

describe('interrupted session resume (继续运行), replay recovery, and tool-call ID deduplication', { timeout: 30_000 }, () => {
  const noopTestCipher: SecretCipher = {
    isAvailable: () => false,
    encrypt: s => s,
    decrypt: s => s,
  }

  it('extracts human-readable messages from plain NormalizedError objects and AggregateErrors instead of generic fallback', () => {
    expect(
      extractAgentErrorMessage({
        category: 'tool_failure',
        message: 'Tool call has an uncertain external effect',
        retryable: false,
      }),
    ).toBe('Tool call has an uncertain external effect')

    expect(
      extractAgentErrorMessage(
        new AggregateError(
          [{ category: 'tool_failure', message: 'Duplicate tool call id in state history', retryable: false }],
          'Failed to persist run failure',
        ),
      ),
    ).toContain('Duplicate tool call id in state history')

    expect(extractAgentErrorMessage(null, 'Agent request failed.')).toBe('Agent request failed.')
  })

  it('deduplicates missing or repeated "call_0" tool_call IDs across turns and app restarts and normalizes zero-arg Anthropic calls', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'dedup-calls.json')
    await writeFile(
      projPath,
      JSON.stringify(
        {
          schema: 'opensci.project',
          project_schema_version: '2.0',
          components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
          optical_models: [],
          observations: [],
        },
        null,
        2,
      ),
      'utf8',
    )
    const projectStore = new ProjectStore()
    await projectStore.load(projPath)

    let simRuns = 0
    const mockWorkspace: any = {
      store: projectStore,
      engine: {
        activeEnvironment: async () => ({ envId: 'env-dedup' }),
      },
      history: async () => [],
      run: async () => {
        simRuns++
        const sha = createHash('sha256').update(projectStore.bytes()).digest('hex')
        return {
          taskId: `11111111-2222-4333-8444-${String(simRuns).padStart(12, '0')}`,
          inputSha256: sha,
          command: { exitCode: 0, cancelled: false },
          summary: { ok: true },
          science: {},
          scienceErrors: {},
          artifacts: [],
        }
      },
    }
    const mockOperations: any = {
      activeId: () => null,
      cancel: async () => ({ id: '', state: 'cancelling' }),
      current: async () => ({ list: () => [] }),
      run: async (_type: string, fn: () => Promise<unknown>) => fn(),
    }

    // Gateway always emits colliding id="call_0" (or empty id="") and empty arguments="" across multiple turns AND across service restarts!
    let turn = 0
    const collidingFetch = async () => {
      turn++
      if (turn === 1) {
        // Missing id + empty arguments string
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"type":"function","function":{"name":"inspect_project","arguments":""}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      if (turn === 2) {
        // Explicit "call_0"
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_0","type":"function","function":{"name":"run_simulation","arguments":""}}]},"finish_reason":"stop"}]}',
          'data: [DONE]',
        ])
      }
      if (turn === 3) {
        return sseResponse([
          'data: {"choices":[{"delta":{"content":"First run done."},"finish_reason":"stop"}]}',
          'data: [DONE]',
        ])
      }
      if (turn === 4) {
        // Reuses "call_0" again in a second run (and after service restart sharing FileAgentLedger on disk)!
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_0","type":"function","function":{"name":"run_simulation","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"Second run after restart done."},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ])
    }

    let busy = false
    const createSvc = () =>
      new AgentService({
        workspace: mockWorkspace,
        operations: mockOperations,
        interop: {} as any,
        optimization: {} as any,
        providerConfigPath: join(dir, 'providers.json'),
        cipher: noopTestCipher,
        fetchImpl: collidingFetch,
        getLocale: () => 'zh-CN',
        acquireBusy: () => {
          if (busy) return false
          busy = true
          return true
        },
        releaseBusy: () => {
          busy = false
        },
        emitPacket: () => {},
        emitProjectChanged: () => {},
        emitProgress: () => {},
      })

    const svc1 = createSvc()
    await svc1.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })
    const view1 = (await svc1.handle({ kind: 'send', message: '检查并仿真' })) as AgentSessionView
    expect(view1.state).toBe('settled')
    expect(simRuns).toBe(1)

    // Restart service from persisted .rimeoptics/agent/ sidecar and send another prompt that emits "call_0" again
    const svc2 = createSvc()
    const view2 = (await svc2.handle({ kind: 'send', message: '再跑一次仿真' })) as AgentSessionView
    expect(view2.state).toBe('settled')
    expect(simRuns).toBe(2)
    expect(view2.items.some(i => i.kind === 'assistant' && i.content.includes('Second run after restart done.'))).toBe(true)

    // Also verify Anthropic zero-arg tool_use (no input_json_delta) & pre-populated content_block.input fallback
    const anthropicBackend = new RimeOpticsLLMBackend(async () =>
      sseResponse([
        'event: content_block_start',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_zero","name":"run_simulation","input":{}}}',
        '',
        'event: content_block_start',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"","name":"inspect_library_resource","input":{"action":"discover"}}}',
        '',
        'event: message_delta',
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":20,"output_tokens":10}}',
        '',
      ]),
    )
    const antCfg = anthropicBackend.bindKind(
      {
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant',
        model: 'claude-sonnet-4-20250514',
        provider: 'anthropic',
        directMode: true,
      },
      'anthropic',
    )
    const antChunks = []
    for await (const chunk of anthropicBackend.streamChat(antCfg, [{ role: 'user', content: 'run' }])) {
      antChunks.push(chunk)
    }
    const antToolChunk = antChunks.find(c => c.type === 'tool_calls_complete')
    expect(antToolChunk?.type).toBe('tool_calls_complete')
    if (antToolChunk?.type === 'tool_calls_complete') {
      expect(antToolChunk.toolCalls[0]?.function.arguments).toBe('{}')
      expect(antToolChunk.toolCalls[1]?.id).toMatch(/^call_/)
      expect(JSON.parse(antToolChunk.toolCalls[1]!.function.arguments)).toEqual({ action: 'discover' })
    }
  })

  it('natively resumes (继续运行) an interrupted run_simulation when uncommitted tool_intent is in ledger', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'resume-sim.json')
    await writeFile(
      projPath,
      JSON.stringify(
        {
          schema: 'opensci.project',
          project_schema_version: '2.0',
          components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
          optical_models: [],
          observations: [],
        },
        null,
        2,
      ),
      'utf8',
    )
    const projectStore = new ProjectStore()
    await projectStore.load(projPath)

    let interruptFirstSimAttempt = true
    let completedSimCount = 0

    const mockWorkspace: any = {
      store: projectStore,
      engine: {
        activeEnvironment: async () => ({ envId: 'env-resume-sim' }),
      },
      history: async () => [],
      run: async () => {
        if (interruptFirstSimAttempt) {
          interruptFirstSimAttempt = false
          // Simulate an unexpected engine/subprocess termination during run_simulation while user/timeout aborts the run
          svc.abort()
          throw new Error('Subprocess interrupted mid-simulation')
        }
        completedSimCount++
        const sha = createHash('sha256').update(projectStore.bytes()).digest('hex')
        return {
          taskId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          inputSha256: sha,
          command: { exitCode: 0, cancelled: false },
          summary: { rays: 1024 },
          science: {},
          scienceErrors: {},
          artifacts: [],
        }
      },
    }
    const mockOperations: any = {
      activeId: () => null,
      cancel: async () => ({ id: '', state: 'cancelling' }),
      current: async () => ({ list: () => [] }),
      run: async (_type: string, fn: () => Promise<unknown>) => fn(),
    }

    let llmCalls = 0
    const mockFetch = async () => {
      llmCalls++
      if (llmCalls === 1) {
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_sim_interrupt","type":"function","function":{"name":"run_simulation","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      // After resume: if previous attempt recorded cancelled failure or re-ran directly, ensure simulation finishes and summarize
      if (completedSimCount === 0) {
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_sim_retry","type":"function","function":{"name":"run_simulation","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}',
          'data: [DONE]',
        ])
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"恢复运行后仿真已完成（1024 条光线）。"},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ])
    }

    let busy = false
    const svc = new AgentService({
      workspace: mockWorkspace,
      operations: mockOperations,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: noopTestCipher,
      fetchImpl: mockFetch,
      getLocale: () => 'zh-CN',
      acquireBusy: () => {
        if (busy) return false
        busy = true
        return true
      },
      releaseBusy: () => {
        busy = false
      },
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })

    const interruptedView = (await svc.handle({ kind: 'send', message: '运行当前项目仿真' })) as AgentSessionView
    expect(interruptedView.state).toBe('interrupted')
    expect(interruptedView.staleBindingConflict).toBe(false)
    expect(interruptedView.resumableRunId).toBeTruthy()
    const originalSessionId = interruptedView.sessionId

    // Also test the exact crash-before-tool_exec scenario by inspecting/resuming directly:
    const resumedView = (await svc.handle({
      kind: 'resume',
      runId: interruptedView.resumableRunId!,
    })) as AgentSessionView

    expect(resumedView.sessionId).toBe(originalSessionId)
    expect(resumedView.state).toBe('settled')
    expect(completedSimCount).toBe(1)
    expect(resumedView.items.some(i => i.kind === 'assistant' && i.content.includes('恢复运行后仿真已完成'))).toBe(true)
  })

  it('seamlessly falls back to a seeded continuation session on resume (继续运行) when strict replay is blocked by an uncommitted non-idempotent tool_intent or legacy duplicate tool_call IDs', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'fallback-resume.json')
    await writeFile(
      projPath,
      JSON.stringify(
        {
          schema: 'opensci.project',
          project_schema_version: '2.0',
          components: [{ instance_id: 'L1', nominal_pose: { position_mm: [10, 0, 0] } }],
          optical_models: [],
          observations: [],
        },
        null,
        2,
      ),
      'utf8',
    )
    const projectStore = new ProjectStore()
    await projectStore.load(projPath)

    const { computeContextDigest } = await import('rimeagent')
    const stores = await openProjectAgentStores(projPath)
    const brokenSessionId = stores.getActiveSessionId()
    const sha = createHash('sha256').update(projectStore.bytes()).digest('hex')
    const binding = { scopeId: stores.scopeId!, version: `${sha}@env-fb` }

    // Seed a realistic crash state on disk:
    // Turn 1 completed inspect_project, Turn 2 approved edit_component_pose and crashed right AFTER writing tool_intent to ledger
    // (before tool_exec committed and before project bytes changed -> RimeAgent throws replayError("Tool call has an uncertain external effect")!)
    const runId = 'run_uncertain_crash_1'
    const tcRead = {
      id: 'call_0',
      type: 'function' as const,
      function: { name: 'inspect_project', arguments: '{}' },
    }
    const tcMutate = {
      id: 'call_mut_crash',
      type: 'function' as const,
      function: { name: 'edit_component_pose', arguments: '{"instanceId":"L1","position":[20,0,0]}' },
    }
    const readResult = { success: true, message: 'Inspected active project fallback-resume.json (1 component).' }

    await stores.sessionStore.append(brokenSessionId, { id: 'e1', ts: 100, kind: 'run_started', runId })
    await stores.sessionStore.append(brokenSessionId, {
      id: 'e2',
      ts: 101,
      kind: 'user_message',
      content: '先检查项目，然后汇报当前 L1 坐标',
    })
    await stores.sessionStore.append(brokenSessionId, {
      id: 'e3',
      ts: 102,
      kind: 'assistant_message',
      content: '正在检查项目结构…',
      toolCalls: [tcRead],
    })
    await stores.artifactStore.put({
      artifactId: 'art_read_1',
      sessionId: brokenSessionId,
      contentType: 'application/json',
      value: readResult,
    })
    const readArgsDigest = computeContextDigest([
      { id: 'digest', createdAt: 0, role: 'assistant', content: '', toolCalls: [tcRead] },
    ])
    const msgBytes = new TextEncoder().encode(JSON.stringify(readResult.message))
    let fnv = 0x811c9dc5
    for (const b of msgBytes) fnv = Math.imul(fnv ^ b, 0x01000193) >>> 0
    const msgDigest = fnv.toString(16).padStart(8, '0')

    await stores.ledger.append({
      runId,
      seq: 1,
      ts: 103,
      event: { kind: 'tool_intent', toolCallId: tcRead.id, tool: 'inspect_project', argsDigest: readArgsDigest },
    })
    await stores.ledger.append({
      runId,
      seq: 2,
      ts: 104,
      event: {
        kind: 'tool_exec',
        toolCallId: tcRead.id,
        tool: 'inspect_project',
        argsDigest: readArgsDigest,
        outcome: 'success',
        messageDigest: msgDigest,
        artifactId: 'art_read_1',
      },
    })
    await stores.sessionStore.append(brokenSessionId, {
      id: 'e4',
      ts: 105,
      kind: 'tool_result',
      toolCallId: tcRead.id,
      result: readResult,
      artifactId: 'art_read_1',
    })
    await stores.sessionStore.append(brokenSessionId, {
      id: 'e5',
      ts: 106,
      kind: 'assistant_message',
      content: '',
      toolCalls: [tcMutate],
    })
    const mutArgsDigest = computeContextDigest([
      { id: 'digest', createdAt: 0, role: 'assistant', content: '', toolCalls: [tcMutate] },
    ])
    await stores.sessionStore.append(brokenSessionId, {
      id: 'e_req',
      ts: 107,
      kind: 'approval_requested',
      runId,
      toolCallId: tcMutate.id,
      reason: 'Update L1 pose',
      argsDigest: mutArgsDigest,
      externalStateBinding: binding,
    })
    await stores.sessionStore.append(brokenSessionId, {
      id: 'e_res',
      ts: 108,
      kind: 'approval_resolved',
      runId,
      toolCallId: tcMutate.id,
      decision: 'allow',
      by: 'user',
    })
    // Uncommitted non-idempotent tool_intent in ledger after user approval!
    await stores.ledger.append({
      runId,
      seq: 3,
      ts: 109,
      event: {
        kind: 'tool_intent',
        toolCallId: tcMutate.id,
        tool: 'edit_component_pose',
        argsDigest: mutArgsDigest,
      },
    })
    const projectedSoFar = [
      { id: 'e2', createdAt: 101, role: 'user' as const, content: '先检查项目，然后汇报当前 L1 坐标' },
      { id: 'e3', createdAt: 102, role: 'assistant' as const, content: '正在检查项目结构…', toolCalls: [tcRead] },
      { id: 'e4', createdAt: 105, role: 'tool' as const, toolCallId: tcRead.id, content: JSON.stringify(readResult) },
      { id: 'e5', createdAt: 106, role: 'assistant' as const, content: '', toolCalls: [tcMutate] },
    ]
    await stores.sessionStore.saveCheckpoint({
      checkpointId: 'cp_crash_1',
      sessionId: brokenSessionId,
      createdAt: 110,
      entrySeq: 7,
      contextDigest: computeContextDigest(projectedSoFar),
      runId,
      seq: 4,
      externalStateBinding: binding,
    })
    await stores.sessionStore.append(brokenSessionId, {
      id: 'e6',
      ts: 111,
      kind: 'run_state',
      runId,
      seq: 4,
      iteration: 1,
      phase: 'tools',
      activeRoleId: 'optics-engineer',
      checkpointId: 'cp_crash_1',
    })

    let receivedHistoryMessages: any[] = []
    const mockFetch = async (_url: unknown, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body ?? '{}'))
      receivedHistoryMessages = parsedBody.messages ?? []
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"已从中断处无缝继续：当前 L1 位于 X=10 mm，未写入未确认的变更。"},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ])
    }

    let busy = false
    const svc = new AgentService({
      workspace: {
        store: projectStore,
        engine: { activeEnvironment: async () => ({ envId: 'env-fb' }) },
        history: async () => [],
      } as any,
      operations: {
        activeId: () => null,
        cancel: async () => ({ id: '', state: 'cancelling' }),
        current: async () => ({ list: () => [] }),
        run: async (_t: string, fn: () => Promise<unknown>) => fn(),
      } as any,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: noopTestCipher,
      fetchImpl: mockFetch,
      getLocale: () => 'zh-CN',
      acquireBusy: () => {
        if (busy) return false
        busy = true
        return true
      },
      releaseBusy: () => {
        busy = false
      },
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })

    const stateBeforeResume = await svc.getState()
    expect(stateBeforeResume.state).toBe('interrupted')
    expect(stateBeforeResume.staleBindingConflict).toBe(false)
    expect(stateBeforeResume.resumableRunId).toBe(runId)

    // Clicking "继续运行" triggers replayError("Tool call has an uncertain external effect") internally
    // and seamlessly recovers via a continuation session seeded with prior completed turns!
    const recoveredView = (await svc.handle({
      kind: 'resume',
      runId,
    })) as AgentSessionView

    expect(recoveredView.state).toBe('settled')
    expect(recoveredView.sessionId).not.toBe(brokenSessionId)
    // Prior completed user + inspect_project tool turn AND final assistant response are ALL preserved in the UI!
    expect(recoveredView.items.some(i => i.kind === 'user' && i.content.includes('先检查项目'))).toBe(true)
    expect(recoveredView.items.some(i => i.kind === 'tool_result' && i.message.includes('Inspected active project'))).toBe(true)
    expect(recoveredView.items.some(i => i.kind === 'assistant' && i.content.includes('已从中断处无缝继续'))).toBe(true)
    // LLM received the prior inspect_project result in messages so it didn't lose context!
    expect(
      receivedHistoryMessages.some(
        m => m.role === 'tool' && typeof m.content === 'string' && m.content.includes('Inspected active project'),
      ),
    ).toBe(true)

    // Sub-case B: Legacy persisted session on disk containing duplicate "call_0" tool_call IDs
    // (loadResumeState throws rejectRecovery("Duplicate tool call id in state history") BEFORE validated=true)
    const dupSessionId = await stores.createNewSession('Legacy duplicate call_0 session')
    const dupRunId = 'run_legacy_dup_call0'
    const dupCall1 = { id: 'call_0', type: 'function' as const, function: { name: 'inspect_project', arguments: '{}' } }
    const dupCall2 = { id: 'call_0', type: 'function' as const, function: { name: 'list_project_tasks', arguments: '{}' } }
    await stores.sessionStore.append(dupSessionId, { id: 'd1', ts: 200, kind: 'run_started', runId: dupRunId })
    await stores.sessionStore.append(dupSessionId, { id: 'd2', ts: 201, kind: 'user_message', content: '查看项目与历史任务' })
    await stores.sessionStore.append(dupSessionId, { id: 'd3', ts: 202, kind: 'assistant_message', content: '', toolCalls: [dupCall1] })
    await stores.sessionStore.append(dupSessionId, { id: 'd4', ts: 203, kind: 'tool_result', toolCallId: 'call_0', result: readResult })
    await stores.sessionStore.append(dupSessionId, { id: 'd5', ts: 204, kind: 'assistant_message', content: '', toolCalls: [dupCall2] })
    const dupProjected = [
      { id: 'd2', createdAt: 201, role: 'user' as const, content: '查看项目与历史任务' },
      { id: 'd3', createdAt: 202, role: 'assistant' as const, content: '', toolCalls: [dupCall1] },
      { id: 'd4', createdAt: 203, role: 'tool' as const, toolCallId: 'call_0', content: JSON.stringify(readResult) },
      { id: 'd5', createdAt: 204, role: 'assistant' as const, content: '', toolCalls: [dupCall2] },
    ]
    await stores.sessionStore.saveCheckpoint({
      checkpointId: 'cp_dup_1',
      sessionId: dupSessionId,
      createdAt: 205,
      entrySeq: 5,
      contextDigest: computeContextDigest(dupProjected),
      runId: dupRunId,
      seq: 1,
      externalStateBinding: binding,
    })
    await stores.sessionStore.append(dupSessionId, {
      id: 'd6',
      ts: 206,
      kind: 'run_state',
      runId: dupRunId,
      seq: 1,
      iteration: 1,
      phase: 'tools',
      activeRoleId: 'optics-engineer',
      checkpointId: 'cp_dup_1',
    })

    // Reload a fresh AgentService seeing dupSessionId as active
    const svcDup = new AgentService({
      workspace: {
        store: projectStore,
        engine: { activeEnvironment: async () => ({ envId: 'env-fb' }) },
        history: async () => [],
      } as any,
      operations: {
        activeId: () => null,
        cancel: async () => ({ id: '', state: 'cancelling' }),
        current: async () => ({ list: () => [] }),
        run: async (_t: string, fn: () => Promise<unknown>) => fn(),
      } as any,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: noopTestCipher,
      fetchImpl: mockFetch,
      getLocale: () => 'zh-CN',
      acquireBusy: () => {
        if (busy) return false
        busy = true
        return true
      },
      releaseBusy: () => {
        busy = false
      },
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })

    const dupBefore = await svcDup.getState()
    expect(dupBefore.sessionId).toBe(dupSessionId)
    expect(dupBefore.state).toBe('interrupted')
    expect(dupBefore.resumableRunId).toBe(dupRunId)

    const dupRecovered = (await svcDup.handle({ kind: 'resume', runId: dupRunId })) as AgentSessionView
    expect(dupRecovered.state).toBe('settled')
    expect(dupRecovered.sessionId).not.toBe(dupSessionId)
    expect(dupRecovered.items.some(i => i.kind === 'user' && i.content === '查看项目与历史任务')).toBe(true)
    expect(dupRecovered.items.some(i => i.kind === 'assistant' && i.content.includes('已从中断处无缝继续'))).toBe(true)
  })

  it('tracks post-checkpoint committed stateChange receipts in projectEntriesToView and rejects external stale conflicts clearly', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'state-chain.json')
    const v1Text = JSON.stringify(
      {
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [10, 0, 0] } }],
      },
      null,
      2,
    )
    const v2Text = JSON.stringify(
      {
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [25, 0, 0] } }],
      },
      null,
      2,
    )
    await writeFile(projPath, v1Text, 'utf8')
    const projectStore = new ProjectStore()
    await projectStore.load(projPath)

    const { computeContextDigest } = await import('rimeagent')
    const stores = await openProjectAgentStores(projPath)
    const sid = stores.getActiveSessionId()
    const v1Sha = createHash('sha256').update(Buffer.from(v1Text, 'utf8')).digest('hex')
    const v2Sha = createHash('sha256').update(Buffer.from(v2Text, 'utf8')).digest('hex')
    const b1 = { scopeId: stores.scopeId!, version: `${v1Sha}@env-sc` }
    const b2 = { scopeId: stores.scopeId!, version: `${v2Sha}@env-sc` }

    const runId = 'run_state_chain_1'
    const tcMut = {
      id: 'call_sc_1',
      type: 'function' as const,
      function: { name: 'edit_component_pose', arguments: '{"instanceId":"L1","position":[25,0,0]}' },
    }
    await stores.sessionStore.append(sid, { id: 'sc1', ts: 10, kind: 'run_started', runId })
    await stores.sessionStore.append(sid, { id: 'sc2', ts: 11, kind: 'user_message', content: 'Move L1 to 25mm' })
    await stores.sessionStore.append(sid, { id: 'sc3', ts: 12, kind: 'assistant_message', content: '', toolCalls: [tcMut] })
    const projected = [
      { id: 'sc2', createdAt: 11, role: 'user' as const, content: 'Move L1 to 25mm' },
      { id: 'sc3', createdAt: 12, role: 'assistant' as const, content: '', toolCalls: [tcMut] },
    ]
    // Checkpoint saved at seq=2 BEFORE tool_exec committed stateChange to b2 at seq=4!
    await stores.sessionStore.saveCheckpoint({
      checkpointId: 'cp_sc_1',
      sessionId: sid,
      createdAt: 13,
      entrySeq: 3,
      contextDigest: computeContextDigest(projected),
      runId,
      seq: 2,
      externalStateBinding: b1,
    })
    const argsDigest = computeContextDigest([{ id: 'digest', createdAt: 0, role: 'assistant', content: '', toolCalls: [tcMut] }])
    const execResult = { success: true, message: 'Updated L1 to 25 mm.' }
    await stores.artifactStore.put({
      artifactId: 'art_sc_1',
      sessionId: sid,
      contentType: 'application/json',
      value: execResult,
    })
    const msgBytes = new TextEncoder().encode(JSON.stringify(execResult.message))
    let fnv = 0x811c9dc5
    for (const b of msgBytes) fnv = Math.imul(fnv ^ b, 0x01000193) >>> 0
    await stores.ledger.append({
      runId,
      seq: 3,
      ts: 14,
      event: { kind: 'tool_intent', toolCallId: tcMut.id, tool: 'edit_component_pose', argsDigest },
    })
    await stores.ledger.append({
      runId,
      seq: 4,
      ts: 15,
      event: {
        kind: 'tool_exec',
        toolCallId: tcMut.id,
        tool: 'edit_component_pose',
        argsDigest,
        outcome: 'success',
        messageDigest: fnv.toString(16).padStart(8, '0'),
        artifactId: 'art_sc_1',
        receipt: { stateChange: { before: b1, after: b2 } },
      },
    })
    await stores.sessionStore.append(sid, {
      id: 'sc4',
      ts: 16,
      kind: 'run_state',
      runId,
      seq: 2,
      iteration: 0,
      phase: 'tools',
      activeRoleId: 'optics-engineer',
      checkpointId: 'cp_sc_1',
    })

    // Advance ProjectStore to V2 (matching committed receipt.stateChange.after)
    await projectStore.replaceFromEngine(v2Text)

    let busy = false
    const svc = new AgentService({
      workspace: {
        store: projectStore,
        engine: { activeEnvironment: async () => ({ envId: 'env-sc' }) },
        history: async () => [],
      } as any,
      operations: {
        activeId: () => null,
        cancel: async () => ({ id: '', state: 'cancelling' }),
        current: async () => ({ list: () => [] }),
        run: async (_t: string, fn: () => Promise<unknown>) => fn(),
      } as any,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: noopTestCipher,
      fetchImpl: async () =>
        sseResponse([
          'data: {"choices":[{"delta":{"content":"Done after V2 state chain."},"finish_reason":"stop"}]}',
          'data: [DONE]',
        ]),
      getLocale: () => 'zh-CN',
      acquireBusy: () => {
        if (busy) return false
        busy = true
        return true
      },
      releaseBusy: () => {
        busy = false
      },
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })

    // Because ledger committed b1 -> b2 after cp_sc_1, V2 on disk is NOT a stale conflict!
    const validChainView = await svc.getState()
    expect(validChainView.staleBindingConflict).toBe(false)
    expect(validChainView.resumableRunId).toBe(runId)

    // Now manually modify project externally to V3 -> must detect staleBindingConflict and reject resume clearly!
    const v3Text = JSON.stringify(
      {
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [99, 0, 0] } }],
      },
      null,
      2,
    )
    await projectStore.replaceFromEngine(v3Text)
    const staleView = await svc.getState()
    expect(staleView.staleBindingConflict).toBe(true)
    expect(staleView.resumableRunId).toBeNull()
    await expect(svc.handle({ kind: 'resume', runId })).rejects.toThrow(/外部修改|快照不一致/)
  })
})
