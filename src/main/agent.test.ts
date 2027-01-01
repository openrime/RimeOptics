import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  validateAgentRequest,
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
import { AgentService } from './agent-service'
import { openProjectAgentStores } from './agent-store'
import { createOpticalTools } from './agent-tools'
import { Engine } from './engine'
import { Interop } from './interop'
import { ProjectStore } from './project-store'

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
