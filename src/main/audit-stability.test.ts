import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AgentProviderConfigStore,
  RimeOpticsLLMBackend,
  convertToAnthropicPayload,
  createResilientElectronFetch,
  isProviderContextOverflowError,
  isRetryableTransportError,
  nodeOpenSSLFetch,
  parseElectronProxyRules,
  sanitizeOpenAIMessages,
  type SecretCipher,
} from './agent-backend'
import { AGENT_MAX_ITERATIONS, AgentService, buildContinuationSeedFromEntries } from './agent-service'
import {
  buildMutatingToolProposal,
  createOpticalApprovalGate,
  createOpticalTools,
  extractQualifiedTrainFaces,
  normalizeAgentAnalysisRequest,
  normalizeAgentModelEdit,
  normalizeKitEditOps,
  resolveStopSurfaceId,
} from './agent-tools'
import { DesignTreeService } from './design-tree'
import { EngineeringSuiteService, resolveUniqueSkillPageAlias, suggestSkillPages } from './engineering-suite'
import { Interop } from './interop'
import { validateAnalysis } from './science'
import { planModelEdit } from './model-editor'
import { Engine, activeProcessCount, execute, terminateActiveProcesses, type ProcessControlOps } from './engine'
import { OperationHistory } from './operation-history'
import { Optimization } from './optimization'
import { ProjectStore } from './project-store'
import { createQuitCoordinator } from './quit-coordinator'
import { Workspace } from './workspace'
import {
  compileCustomOptimizeSpec,
  discoverProjectTunableParameters,
  validateCustomOptimizeConfig,
} from '../shared/engineering-ledger'
import { DEFAULT_DESIGN_BRIEF, buildAgentPromptBrief, type AgentWorkbenchContext } from '../shared/agent-context'
import { AgentDockPanel } from '../renderer/agent-dock'
import { I18nProvider } from '../renderer/i18n'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rimeoptics-audit-stability-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

const noopCipher: SecretCipher = {
  isAvailable: () => false,
  encrypt: s => s,
  decrypt: s => s,
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

function forceKillPidBestEffort(pid: number): void {
  if (!isPidAlive(pid)) return
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    try { process.kill(pid) } catch {}
  }
}

describe('LLM streaming resilience, timeouts, retries, and protocol sanitization', () => {
  it('retries transient network errors and HTTP 502/429 before first stream chunk, then succeeds', async () => {
    let attempts = 0
    const backend = new RimeOpticsLLMBackend(
      async () => {
        attempts++
        if (attempts === 1) {
          throw new Error('fetch failed: ECONNRESET')
        }
        if (attempts === 2) {
          return new Response('Bad Gateway', {
            status: 502,
            headers: { 'Retry-After': '0.05' },
          })
        }
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            // Deliberately omit trailing newline on final SSE event to test EOF buffer flush too!
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Recovered!"},"finish_reason":null}]}\n'))
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      },
      { maxRetries: 2, retryBaseDelayMs: 10, connectTimeoutMs: 2000, idleTimeoutMs: 2000 },
    )

    const cfg = backend.bindKind({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4.1',
      provider: 'openai',
      directMode: true,
    }, 'openai_compatible')

    const chunks = []
    for await (const chunk of backend.streamChat(cfg, [{ role: 'user', content: 'ping' }])) {
      chunks.push(chunk)
    }

    expect(attempts).toBe(3)
    expect(chunks.some(c => c.type === 'content_delta' && c.delta === 'Recovered!')).toBe(true)
    expect(chunks.at(-1)?.type).toBe('done')
  })

  it('times out and cancels stalled HTTP 502/429 error bodies that never close, allowing retry and error exit without hanging', async () => {
    let attempts = 0
    let errorStreamCancelled = 0
    const backend = new RimeOpticsLLMBackend(
      async () => {
        attempts++
        if (attempts === 1) {
          const encoder = new TextEncoder()
          const stalledErrorBody = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('upstream gateway timeout...'))
              // Deliberately never close or error the 502 response body!
            },
            cancel() {
              errorStreamCancelled++
            },
          })
          return new Response(stalledErrorBody, { status: 502 })
        }
        const encoder = new TextEncoder()
        const okBody = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Retry succeeded"},"finish_reason":"stop"}]}\n'))
            controller.close()
          },
        })
        return new Response(okBody, { status: 200 })
      },
      { maxRetries: 1, retryBaseDelayMs: 10, errorBodyTimeoutMs: 50, connectTimeoutMs: 1000, idleTimeoutMs: 1000 },
    )

    const cfg = backend.bindKind({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4.1',
      provider: 'openai',
      directMode: true,
    }, 'openai_compatible')

    const chunks = []
    for await (const chunk of backend.streamChat(cfg, [{ role: 'user', content: 'hello' }])) {
      chunks.push(chunk)
    }
    expect(attempts).toBe(2)
    expect(errorStreamCancelled).toBe(1)
    expect(chunks.some(c => c.type === 'content_delta' && c.delta === 'Retry succeeded')).toBe(true)

    // Also verify non-retryable stalled error body exits promptly with bounded size/timeout
    let nonRetryCancelled = 0
    const failBackend = new RimeOpticsLLMBackend(
      async () => {
        const neverClosing400 = new ReadableStream<Uint8Array>({
          start() {
            // Sends headers only, body hangs forever
          },
          cancel() {
            nonRetryCancelled++
          },
        })
        return new Response(neverClosing400, { status: 400 })
      },
      { maxRetries: 0, errorBodyTimeoutMs: 40 },
    )
    const failCfg = failBackend.bindKind({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4.1',
      provider: 'openai',
      directMode: true,
    }, 'openai_compatible')
    const failChunks = []
    for await (const chunk of failBackend.streamChat(failCfg, [{ role: 'user', content: 'hello' }])) {
      failChunks.push(chunk)
    }
    expect(nonRetryCancelled).toBe(1)
    expect(failChunks).toHaveLength(1)
    expect(failChunks[0]?.type).toBe('error')
    expect(failChunks[0]?.type === 'error' ? failChunks[0].message : '').toContain('API error 400')
  })

  it('does not retry non-retryable HTTP 401 errors', async () => {
    let attempts = 0
    const backend = new RimeOpticsLLMBackend(
      async () => {
        attempts++
        return new Response('Unauthorized', { status: 401 })
      },
      { maxRetries: 2, retryBaseDelayMs: 10 },
    )
    const cfg = backend.bindKind({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'bad-key',
      model: 'gpt-4.1',
      provider: 'openai',
      directMode: true,
    }, 'openai_compatible')

    const chunks = []
    for await (const chunk of backend.streamChat(cfg, [{ role: 'user', content: 'ping' }])) {
      chunks.push(chunk)
    }
    expect(attempts).toBe(1)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.type).toBe('error')
  })

  it('aborts stalled half-open SSE streams via idleTimeoutMs instead of hanging forever', async () => {
    const backend = new RimeOpticsLLMBackend(
      async () => {
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Partial..."}}]}\n'))
            // Never close or enqueue again — simulates a silently dropped NAT/proxy TCP connection
          },
        })
        return new Response(stream, { status: 200 })
      },
      { maxRetries: 0, connectTimeoutMs: 500, idleTimeoutMs: 60 },
    )
    const cfg = backend.bindKind({
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: 'qwen2.5:14b',
      provider: 'openai',
      directMode: true,
    }, 'ollama')

    const chunks = []
    for await (const chunk of backend.streamChat(cfg, [{ role: 'user', content: 'design' }])) {
      chunks.push(chunk)
    }
    expect(chunks[0]).toEqual({ type: 'content_delta', delta: 'Partial...' })
    expect(chunks[1]?.type).toBe('error')
    expect(chunks[1]?.type === 'error' ? chunks[1].message : '').toContain('stalled')
  })

  it('cancels reader and aborts request controller non-blockingly when SSE streams emit terminal events or exit without closing HTTP body', async () => {
    const encoder = new TextEncoder()

    // 1. OpenAI-compatible terminal events (finish_reason="stop", [DONE], SSE error) + never-closing body & hanging cancel()
    for (const ssePayload of [
      'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":"stop"}]}\n',
      'data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\ndata: [DONE]\n',
      'data: {"error":{"message":"Gateway quota exceeded"}}\n',
    ]) {
      let cancelCalls = 0
      let requestSignal: AbortSignal | undefined
      const backend = new RimeOpticsLLMBackend(
        async (_url, init) => {
          requestSignal = init?.signal ?? undefined
          const stream = new ReadableStream<Uint8Array>({
            start(ctrl) {
              ctrl.enqueue(encoder.encode(ssePayload))
              // Deliberately leave HTTP body open after terminal SSE event!
            },
            cancel() {
              cancelCalls++
              // Return a never-resolving promise to verify teardownSSEStream is non-blocking!
              return new Promise<void>(() => {})
            },
          })
          return new Response(stream, { status: 200 })
        },
        { idleTimeoutMs: 5000 },
      )
      const cfg = backend.bindKind({
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        model: 'gpt-4.1',
        provider: 'openai',
        directMode: true,
      }, 'openai_compatible')

      const callerController = new AbortController()
      const chunks = []
      for await (const chunk of backend.streamChat(cfg, [{ role: 'user', content: 'hi' }], callerController.signal)) {
        chunks.push(chunk)
      }
      expect(chunks.length).toBeGreaterThan(0)
      expect(cancelCalls).toBe(1)
      expect(requestSignal?.aborted).toBe(true)
    }

    // 2. Anthropic terminal events (message_delta stop_reason, message_stop, error) on open HTTP body
    for (const ssePayload of [
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Optics"}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":10,"output_tokens":5}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Optics"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
      'event: error\ndata: {"type":"error","error":{"message":"Overloaded"}}\n\n',
    ]) {
      let cancelCalls = 0
      let requestSignal: AbortSignal | undefined
      const backend = new RimeOpticsLLMBackend(
        async (_url, init) => {
          requestSignal = init?.signal ?? undefined
          const stream = new ReadableStream<Uint8Array>({
            start(ctrl) {
              ctrl.enqueue(encoder.encode(ssePayload))
              // Deliberately leave HTTP body open!
            },
            cancel() {
              cancelCalls++
              return new Promise<void>(() => {})
            },
          })
          return new Response(stream, { status: 200 })
        },
        { idleTimeoutMs: 5000 },
      )
      const cfg = backend.bindKind({
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant-test',
        model: 'claude-3-7-sonnet',
        provider: 'anthropic',
        directMode: true,
      }, 'anthropic')

      const chunks = []
      for await (const chunk of backend.streamChat(cfg, [{ role: 'user', content: 'hi' }])) {
        chunks.push(chunk)
      }
      expect(chunks.length).toBeGreaterThan(0)
      expect(cancelCalls).toBe(1)
      expect(requestSignal?.aborted).toBe(true)
    }

    // 3. Consumer early break from streamChat on a still-open stream also cancels reader & aborts request immediately
    let breakCancelCalls = 0
    let breakRequestSignal: AbortSignal | undefined
    const breakBackend = new RimeOpticsLLMBackend(async (_url, init) => {
      breakRequestSignal = init?.signal ?? undefined
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"First chunk"},"finish_reason":null}]}\n'))
        },
        cancel() {
          breakCancelCalls++
        },
      })
      return new Response(stream, { status: 200 })
    })
    const breakCfg = breakBackend.bindKind({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4.1',
      provider: 'openai',
      directMode: true,
    }, 'openai_compatible')
    for await (const chunk of breakBackend.streamChat(breakCfg, [{ role: 'user', content: 'hi' }])) {
      expect(chunk).toEqual({ type: 'content_delta', delta: 'First chunk' })
      break
    }
    expect(breakCancelCalls).toBe(1)
    expect(breakRequestSignal?.aborted).toBe(true)
  })

  it('preserves parallel unindexed tool_calls and flushes them even when gateway emits finish_reason="stop"', async () => {
    const backend = new RimeOpticsLLMBackend(async () => {
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const payload = JSON.stringify({
            choices: [{
              delta: {
                tool_calls: [
                  { id: 'call_a', type: 'function', function: { name: 'inspect_project', arguments: '{}' } },
                  { id: 'call_b', type: 'function', function: { name: 'list_project_tasks', arguments: '{"limit":5}' } },
                ],
              },
              finish_reason: 'stop',
            }],
          })
          controller.enqueue(encoder.encode(`data: ${payload}\n`))
          controller.close()
        },
      })
      return new Response(stream, { status: 200 })
    })

    const cfg = backend.bindKind({
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: 'qwen2.5:14b',
      provider: 'openai',
      directMode: true,
    }, 'ollama')

    const chunks = []
    for await (const chunk of backend.streamChat(cfg, [{ role: 'user', content: 'check' }])) {
      chunks.push(chunk)
    }
    const tcChunk = chunks.find(c => c.type === 'tool_calls_complete')
    expect(tcChunk?.type).toBe('tool_calls_complete')
    if (tcChunk?.type === 'tool_calls_complete') {
      expect(tcChunk.toolCalls).toHaveLength(2)
      expect(tcChunk.toolCalls[0]).toMatchObject({ id: 'call_a', function: { name: 'inspect_project', arguments: '{}' } })
      expect(tcChunk.toolCalls[1]).toMatchObject({ id: 'call_b', function: { name: 'list_project_tasks', arguments: '{"limit":5}' } })
    }
  })

  it('sanitizes orphaned/unanswered tool messages for OpenAI and merges consecutive roles for Anthropic', () => {
    const brokenHistory: any[] = [
      { role: 'system', content: 'Optics system prompt' },
      // Orphaned leading tool result (e.g. compaction slice started right after assistant tool_calls)
      { role: 'tool', tool_call_id: 'orphan_call', content: '{"ok":true}' },
      { role: 'user', content: 'Summary context' },
      { role: 'user', content: 'Design a 50mm lens' },
      {
        role: 'assistant',
        content: 'Calling two tools...',
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'inspect_project', arguments: '{}' } },
          { id: 'call_2', type: 'function', function: { name: 'run_simulation', arguments: '{}' } },
        ],
      },
      // Only call_1 answered before interruption; call_2 missing!
      { role: 'tool', tool_call_id: 'call_1', content: '{"success":true}' },
      { role: 'user', content: 'Continue please' },
    ]

    const sanitized = sanitizeOpenAIMessages(brokenHistory)
    expect(sanitized.some(m => m.role === 'tool' && m.tool_call_id === 'orphan_call')).toBe(false)
    const toolResponses = sanitized.filter(m => m.role === 'tool')
    expect(toolResponses.map(m => m.tool_call_id)).toEqual(['call_1', 'call_2'])
    expect(JSON.parse(String(toolResponses[1]!.content)).success).toBe(false)

    const anthropic = convertToAnthropicPayload(brokenHistory)
    expect(anthropic.system).toBe('Optics system prompt')
    // Verify strict user -> assistant -> user alternation (zero consecutive same-role messages!)
    expect(anthropic.messages[0]?.role).toBe('user')
    for (let i = 1; i < anthropic.messages.length; i++) {
      expect(anthropic.messages[i]!.role).not.toBe(anthropic.messages[i - 1]!.role)
    }
    // Final user message merged both tool_results AND trailing 'Continue please' text block!
    const lastUser = anthropic.messages.at(-1)!
    expect(lastUser.role).toBe('user')
    expect(Array.isArray(lastUser.content)).toBe(true)
    expect((lastUser.content as any[]).filter(b => b.type === 'tool_result')).toHaveLength(2)
    expect((lastUser.content as any[]).some(b => b.type === 'text' && b.text === 'Continue please')).toBe(true)
  })
})

describe('Task cancel-vs-completion race & Engine crash classification', () => {
  it('lets a completed operation transition cancelling -> succeeded cleanly on late cancel race', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'race.json')
    await writeFile(projPath, '{"schema":"opensci.project","project_schema_version":"2.0"}')
    const store = new ProjectStore()
    await store.load(projPath)
    const engine: any = {
      baseRoot: dir,
      activeEnvironment: async () => ({ envId: 'runtime-default', root: dir }),
    }
    const operations = new OperationHistory(store, engine)

    let releaseFinish!: () => void
    const gate = new Promise<void>(r => { releaseFinish = r })

    const runPromise = operations.run('analyze', async () => {
      await gate
      return { analysisId: '11111111-1111-4111-8111-111111111111', data: { ok: true }, error: null }
    })

    // Wait until operation is active and transition it to 'cancelling' before it finishes cleanly
    while (!operations.activeId()) {
      await new Promise(r => setTimeout(r, 5))
    }
    const activeId = operations.activeId()!
    await operations.cancel(activeId)
    releaseFinish()

    const value = await runPromise
    expect(value.error).toBeNull()
    const record = (await operations.current()).get(activeId)
    expect(record.status).toBe('succeeded')
  })

  it('marks crashed os-optics project run (exit 65) as failed rather than succeeded', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'crash.json')
    await writeFile(projPath, '{"schema":"opensci.project","project_schema_version":"2.0"}')
    const store = new ProjectStore()
    await store.load(projPath)
    const engine: any = {
      baseRoot: dir,
      activeEnvironment: async () => ({ envId: 'runtime-default', root: dir }),
    }
    const operations = new OperationHistory(store, engine)

    const report = await operations.run('run', async () => ({
      taskId: '22222222-2222-4222-8222-222222222222',
      command: { executable: 'python', args: ['project', 'run'], cwd: dir, exitCode: 65, stdout: '', stderr: 'DATAERR', truncated: false },
      summary: { error: 'Engine refused invalid input' },
      artifacts: [],
    }))
    expect(report.command.exitCode).toBe(65)
    const latestTask = (await operations.current()).list()[0]!
    expect(latestTask.status).toBe('failed')
  })

  it('prevents premature quit, aborts active work synchronously before persistence, and kills parent + SIGTERM-resistant worker trees before guarded final quit', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'quit-cleanup.json')
    const workerPidFile = join(dir, 'worker.pid')
    const workerScript = join(dir, 'worker.js')
    const parentScript = join(dir, 'parent.js')

    await writeFile(projPath, '{"schema":"opensci.project","project_schema_version":"2.0"}')
    await writeFile(
      workerScript,
      [
        "const fs = require('node:fs');",
        "process.on('SIGTERM', () => {});",
        "process.on('SIGINT', () => {});",
        'fs.writeFileSync(process.argv[2], String(process.pid));',
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    )
    // Keep worker in parent's POSIX process group (-parentPid) on Linux/macOS while detaching from conhost only on Windows
    await writeFile(
      parentScript,
      [
        "const { spawn } = require('node:child_process');",
        "const os = require('node:os');",
        'const child = spawn(process.execPath, [process.argv[2], process.argv[3]], { cwd: os.tmpdir(), detached: process.platform === "win32", windowsHide: true, stdio: ["ignore", 1, 2] });',
        'child.unref();',
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    )

    const store = new ProjectStore()
    await store.load(projPath)
    const engine: any = {
      baseRoot: dir,
      activeEnvironment: async () => ({ envId: 'runtime-default', root: dir }),
    }
    const operations = new OperationHistory(store, engine)

    let observedSignalAbortedSynchronously = false
    let quitRequests = 0
    const events: boolean[] = []

    const coordinator = createQuitCoordinator({
      abortImmediate: () => {
        operations.abortActiveImmediate()
      },
      cleanupAsync: async () => {
        await Promise.allSettled([
          operations.shutdown(2200),
          terminateActiveProcesses({ graceMs: 200, totalTimeoutMs: 2000 }),
        ])
      },
      requestQuit: () => {
        quitRequests++
        let prevented = false
        coordinator.handleBeforeQuit({ preventDefault: () => { prevented = true } })
        events.push(prevented)
      },
      timeoutMs: 2800,
    })

    let childSignalRef: AbortSignal | undefined
    let workerPid = 0
    try {
      const opPromise = operations.run(
        'setup',
        async () => {
          const { executionContext } = await import('./task-execution')
          childSignalRef = executionContext()?.signal
          const rec = await execute(process.execPath, [parentScript, workerScript, workerPidFile], dir)
          if (rec.cancelled) {
            throw Object.assign(new Error('Setup aborted during shutdown'), { name: 'AbortError' })
          }
          return [rec]
        },
        false,
      )

      // Wait until both parent and SIGTERM-resistant worker child are alive
      const spawnDeadline = Date.now() + 5000
      while ((!existsSync(workerPidFile) || activeProcessCount() === 0) && Date.now() < spawnDeadline) {
        await new Promise(r => setTimeout(r, 15))
      }
      workerPid = Number((await readFile(workerPidFile, 'utf8')).trim())
      expect(activeProcessCount()).toBe(1)
      expect(isPidAlive(workerPid)).toBe(true)

      // Trigger initial before-quit
      let initialPrevented = false
      coordinator.handleBeforeQuit({ preventDefault: () => { initialPrevented = true } })
      observedSignalAbortedSynchronously = Boolean(childSignalRef?.aborted)

      // 1. Initial quit MUST be prevented synchronously, and abort MUST fire synchronously before any async disk write!
      expect(initialPrevented).toBe(true)
      expect(observedSignalAbortedSynchronously).toBe(true)

      // Duplicate before-quit while shutting down is also prevented without double-running cleanup
      let duplicatePrevented = false
      coordinator.handleBeforeQuit({ preventDefault: () => { duplicatePrevented = true } })
      expect(duplicatePrevented).toBe(true)

      await expect(opPromise).rejects.toThrow(/aborted/i)

      // Wait for coordinator final requestQuit callback
      const quitDeadline = Date.now() + 4000
      while (quitRequests === 0 && Date.now() < quitDeadline) {
        await new Promise(r => setTimeout(r, 15))
      }

      // 2. Both tracked parent handle AND SIGTERM-resistant descendant worker process are completely terminated!
      expect(activeProcessCount()).toBe(0)
      expect(isPidAlive(workerPid)).toBe(false)
      expect(quitRequests).toBe(1)
      expect(events).toEqual([false])

      // 3. Task record finished persisting terminal cancelled state on disk
      const savedRecord = (await operations.current()).list()[0]!
      expect(savedRecord.status).toBe('cancelled')
    } finally {
      if (workerPid > 0) forceKillPidBestEffort(workerPid)
    }
  })

  it.each(['inherited-open-pipes', 'closed-pipes'] as const)(
    'POSIX process-group tracking escalates SIGKILL to surviving SIGTERM-resistant workers after parent exits (%s)',
    async pipeMode => {
      const dir = await makeTempDir()
      const workerPidFile = join(dir, `posix-worker-${pipeMode}.pid`)
      const workerScript = join(dir, `posix-worker-${pipeMode}.js`)
      const parentScript = join(dir, `posix-parent-${pipeMode}.js`)

      await writeFile(
        workerScript,
        [
          "const fs = require('node:fs');",
          "process.on('SIGTERM', () => {});",
          "process.on('SIGINT', () => {});",
          'fs.writeFileSync(process.argv[2], String(process.pid));',
          'setInterval(() => {}, 1000);',
        ].join('\n'),
        'utf8',
      )
      const childStdio = pipeMode === 'inherited-open-pipes' ? '["ignore", 1, 2]' : '"ignore"'
      await writeFile(
        parentScript,
        [
          "const { spawn } = require('node:child_process');",
          "const os = require('node:os');",
          `const child = spawn(process.execPath, [process.argv[2], process.argv[3]], { cwd: os.tmpdir(), detached: process.platform === "win32", windowsHide: true, stdio: ${childStdio} });`,
          'child.unref();',
          'setInterval(() => {}, 1000);',
        ].join('\n'),
        'utf8',
      )

      let workerPid = 0
      const groupSignals: Array<{ pgid: number; signal: NodeJS.Signals | 0 }> = []

      // Emulates POSIX process-group (-pgid) semantics across platforms using two real OS processes:
      // - SIGTERM kills the direct parent (setting child.exitCode / child.signalCode, and emitting 'close' early if pipes are closed),
      //   while the SIGTERM-resistant worker remains genuinely alive in the OS (holding inherited pipes open in 'inherited-open-pipes' mode!).
      // - kill(-pgid, 0) stays alive (no ESRCH) until BOTH parent and worker have exited.
      // - SIGKILL terminates all surviving members of the process group (including the worker).
      const posixGroupOps: ProcessControlOps = {
        platform: 'linux',
        killProcessGroup(pgid, sig) {
          groupSignals.push({ pgid, signal: sig })
          const parentAlive = isPidAlive(pgid)
          const workerAlive = workerPid > 0 && isPidAlive(workerPid)
          if (sig === 0) {
            if (!parentAlive && !workerAlive) {
              throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
            }
            return
          }
          if (sig === 'SIGTERM') {
            if (parentAlive) {
              // Parent does not ignore SIGTERM -> terminates immediately, leaving worker alive!
              forceKillPidBestEffort(pgid)
            }
            return
          }
          if (sig === 'SIGKILL') {
            if (parentAlive) forceKillPidBestEffort(pgid)
            if (workerAlive) forceKillPidBestEffort(workerPid)
          }
        },
        killProcess(pid, sig) {
          if (sig === 0) {
            if (!isPidAlive(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
            return
          }
          forceKillPidBestEffort(pid)
        },
      }

      try {
        const execPromise = execute(
          process.execPath,
          [parentScript, workerScript, workerPidFile],
          dir,
          process.env,
          undefined,
          undefined,
          { ops: posixGroupOps, escalationDelayMs: 500, reapPollIntervalMs: 15 },
        )

        const spawnDeadline = Date.now() + 5000
        while (!existsSync(workerPidFile) && Date.now() < spawnDeadline) {
          await new Promise(r => setTimeout(r, 15))
        }
        workerPid = Number((await readFile(workerPidFile, 'utf8')).trim())
        expect(isPidAlive(workerPid)).toBe(true)
        expect(activeProcessCount()).toBe(1)

        // Run bounded shutdown cleanup: graceMs=120ms sends SIGTERM (killing parent immediately while worker survives),
        // then escalates to SIGKILL on the surviving process group!
        await terminateActiveProcesses({ graceMs: 120, totalTimeoutMs: 2000 })

        const rec = await execPromise
        expect(rec.cancelled).toBe(true)
        expect(groupSignals.some(s => s.signal === 'SIGTERM')).toBe(true)
        expect(groupSignals.some(s => s.signal === 'SIGKILL')).toBe(true)
        expect(isPidAlive(workerPid)).toBe(false)
        expect(activeProcessCount()).toBe(0)
      } finally {
        if (workerPid > 0) forceKillPidBestEffort(workerPid)
      }
    },
  )

  it('retains POSIX escalation timer after direct child closes pipes early, killing surviving SIGTERM-resistant workers on normal abort', async () => {
    const dir = await makeTempDir()
    const workerPidFile = join(dir, 'abort-closed-pipes-worker.pid')
    const workerScript = join(dir, 'abort-closed-pipes-worker.js')
    const parentScript = join(dir, 'abort-closed-pipes-parent.js')

    await writeFile(
      workerScript,
      [
        "const fs = require('node:fs');",
        "process.on('SIGTERM', () => {});",
        'fs.writeFileSync(process.argv[2], String(process.pid));',
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      parentScript,
      [
        "const { spawn } = require('node:child_process');",
        "const os = require('node:os');",
        'const child = spawn(process.execPath, [process.argv[2], process.argv[3]], { cwd: os.tmpdir(), detached: process.platform === "win32", windowsHide: true, stdio: "ignore" });',
        'child.unref();',
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    )

    let workerPid = 0
    const groupSignals: Array<NodeJS.Signals | 0> = []
    const posixGroupOps: ProcessControlOps = {
      platform: 'linux',
      killProcessGroup(pgid, sig) {
        groupSignals.push(sig)
        const parentAlive = isPidAlive(pgid)
        const workerAlive = workerPid > 0 && isPidAlive(workerPid)
        if (sig === 0) {
          if (!parentAlive && !workerAlive) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
          return
        }
        if (sig === 'SIGTERM') {
          if (parentAlive) forceKillPidBestEffort(pgid)
          return
        }
        if (sig === 'SIGKILL') {
          if (parentAlive) forceKillPidBestEffort(pgid)
          if (workerAlive) forceKillPidBestEffort(workerPid)
        }
      },
      killProcess(pid, sig) {
        if (sig === 0) {
          if (!isPidAlive(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
          return
        }
        forceKillPidBestEffort(pid)
      },
    }

    const abortController = new AbortController()
    try {
      const execPromise = execute(
        process.execPath,
        [parentScript, workerScript, workerPidFile],
        dir,
        process.env,
        undefined,
        abortController.signal,
        { ops: posixGroupOps, escalationDelayMs: 90, reapPollIntervalMs: 15 },
      )

      const spawnDeadline = Date.now() + 5000
      while (!existsSync(workerPidFile) && Date.now() < spawnDeadline) {
        await new Promise(r => setTimeout(r, 15))
      }
      workerPid = Number((await readFile(workerPidFile, 'utf8')).trim())
      expect(isPidAlive(workerPid)).toBe(true)

      // Normal task abort (without terminateActiveProcesses): parent dies & emits 'close' immediately,
      // handle and escalation timer must remain active until SIGKILL reaps the worker!
      abortController.abort()
      const rec = await execPromise
      expect(rec.cancelled).toBe(true)

      const reapDeadline = Date.now() + 2000
      while ((isPidAlive(workerPid) || activeProcessCount() > 0) && Date.now() < reapDeadline) {
        await new Promise(r => setTimeout(r, 15))
      }
      expect(groupSignals).toContain('SIGTERM')
      expect(groupSignals).toContain('SIGKILL')
      expect(isPidAlive(workerPid)).toBe(false)
      expect(activeProcessCount()).toBe(0)
    } finally {
      if (workerPid > 0) forceKillPidBestEffort(workerPid)
    }
  })
})

describe('Agent tool wiring, system_aperture, run failure isolation, and cross-project scoping', () => {
  it('exposes system_aperture in inspect_project and resolves configuration overlays in proposal diffs', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'configured.json')
    const doc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      system_aperture: { kind: 'entrance_pupil_diameter', value: 12.5, primary_wavelength_nm: 587.56 },
      components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 10], quaternion_wxyz: [1, 0, 0, 0] } }],
      optical_models: [],
      observations: [],
      configurations: [
        {
          configuration_id: 'Tele',
          system_aperture: { kind: 'entrance_pupil_diameter', value: 25.0, primary_wavelength_nm: 587.56 },
          component_poses: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 42], quaternion_wxyz: [1, 0, 0, 0] } }],
        },
      ],
    }
    await writeFile(projPath, JSON.stringify(doc, null, 2))
    const store = new ProjectStore()
    await store.load(projPath)

    const host: any = {
      workspace: { store },
      operations: {},
      interop: {},
      optimization: {},
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    }

    const tools = createOpticalTools(host)
    const inspectTool = tools.find(t => t.name === 'inspect_project')!
    const res = await inspectTool.execute({})
    expect(res.result.success).toBe(true)
    expect((res.result.data as any).systemAperture).toEqual(doc.system_aperture)
    expect((res.result.data as any).aperture).toEqual(doc.system_aperture)

    const baseApProposal = buildMutatingToolProposal(host, 'edit_optical_model', {
      edit: { kind: 'aperture', field: 'value', value: '15' },
    })
    expect(baseApProposal.fields[0]).toEqual({
      label: 'system_aperture.value',
      before: '12.5',
      after: '15',
    })

    const cfgApProposal = buildMutatingToolProposal(host, 'edit_optical_model', {
      edit: { kind: 'aperture', field: 'value', value: '30', configurationId: 'Tele' },
    })
    expect(cfgApProposal.fields[0]).toEqual({
      label: 'system_aperture.value',
      before: '25',
      after: '30',
    })
    expect(cfgApProposal.scopeNote).toContain('Tele')
  })

  it('prevents failed or cancelled run_simulation from emitting calculation_completed or claiming success', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'sim-fail.json')
    await writeFile(projPath, '{"schema":"opensci.project","project_schema_version":"2.0"}')
    const store = new ProjectStore()
    await store.load(projPath)

    let emittedCalculations = 0
    let simulatedReport: any = {
      taskId: '33333333-3333-4333-8333-333333333333',
      inputSha256: 'a'.repeat(64),
      command: { exitCode: null, cancelled: true, stdout: '', stderr: '' },
      summary: { error: 'Aborted' },
      science: {},
      scienceErrors: [],
      artifacts: [],
    }

    const tools = createOpticalTools({
      workspace: { store, run: async () => simulatedReport } as any,
      operations: { run: async (_t: string, fn: () => Promise<unknown>) => fn() } as any,
      interop: {} as any,
      optimization: {} as any,
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => { emittedCalculations++ },
    })
    const runTool = tools.find(t => t.name === 'run_simulation')!

    const cancelledExec = await runTool.execute({})
    expect(cancelledExec.result.success).toBe(false)
    expect(cancelledExec.result.message).toContain('cancelled')
    expect(emittedCalculations).toBe(0)

    simulatedReport = {
      taskId: '44444444-4444-4444-8444-444444444444',
      inputSha256: 'b'.repeat(64),
      command: { exitCode: 65, stdout: '', stderr: 'Missing FILE pattern.npy' },
      summary: { error: 'Missing FILE pattern.npy' },
      science: {},
      scienceErrors: ['optical_scene.json unavailable'],
      artifacts: [],
    }
    const crashedExec = await runTool.execute({})
    expect(crashedExec.result.success).toBe(false)
    expect(crashedExec.result.message).toContain('exit 65')
    expect(crashedExec.result.message).toContain('Missing FILE pattern.npy')
    expect(emittedCalculations).toBe(0)
  })

  it('isolates latestRunSummary and Workspace.analyze across different project directories even with identical bytes', async () => {
    const root = await makeTempDir()
    const dirA = join(root, 'proj-a')
    const dirB = join(root, 'proj-b')
    await mkdir(dirA, { recursive: true })
    await mkdir(dirB, { recursive: true })
    const identicalJson = JSON.stringify({ schema: 'opensci.project', project_schema_version: '2.0', components: [] }, null, 2)
    const pathA = join(dirA, 'same.json')
    const pathB = join(dirB, 'same.json')
    await writeFile(pathA, identicalJson)
    await writeFile(pathB, identicalJson)
    const sha = createHash('sha256').update(Buffer.from(identicalJson)).digest('hex')

    const store = new ProjectStore()
    await store.load(pathA)
    const engine = new Engine(process.execPath, root, true, root)
    const workspace = new Workspace(store, engine)
    const taskIdA = '55555555-5555-4555-8555-555555555555'
    ;(workspace as any).runs.set(taskIdA, {
      directory: join(dirA, '.rimeoptics', 'tasks', taskIdA, 'run'),
      resources: dirA,
      inputSha256: sha,
      envId: 'runtime-default',
      root,
    })

    const service = new AgentService({
      workspace,
      operations: { activeId: () => null, cancel: async () => ({ id: '', state: '' }) } as any,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(root, 'providers.json'),
      cipher: noopCipher,
      getLocale: () => 'en',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })

    service.recordLatestRun({
      taskId: taskIdA,
      inputSha256: sha,
      command: { exitCode: 0 },
    })
    expect((service as any).buildAuthoritativePromptText()).toContain(taskIdA)
    expect((service as any).buildAuthoritativePromptText()).toContain('CURRENT')

    // Switch to Project B in a different directory with identical bytes!
    await store.load(pathB)
    await service.onExternalProjectSwitch()
    expect((service as any).buildAuthoritativePromptText()).not.toContain(taskIdA)
    await expect(workspace.analyze({ taskId: taskIdA, kind: 'describe' })).rejects.toThrow(/another project directory/)
    service.dispose()
  })
})

describe('AgentDockPanel persisted live streaming state across tab remounts', () => {
  it('renders accumulated streamingText and active tool call indicators immediately upon remount', () => {
    const context: AgentWorkbenchContext = {
      activeProject: null,
      latestRun: null,
      pinnedResource: null,
      brief: { ...DEFAULT_DESIGN_BRIEF },
    }
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(AgentDockPanel, {
          bridge: undefined,
          busy: true,
          projectName: null,
          agentContext: context,
          agentPromptText: buildAgentPromptBrief(context, 'zh-CN'),
          persistedState: {
            view: {
              sessionId: 'wb_1',
              sessions: [{ sessionId: 'wb_1', title: 'Workbench', updatedAt: 1, entryCount: 1 }],
              scopeMode: 'workbench',
              projectName: null,
              projectScopeId: null,
              projectVersion: null,
              state: 'running',
              activeRunId: 'run_1',
              resumableRunId: null,
              staleBindingConflict: false,
              pendingApproval: null,
              items: [{ kind: 'user', id: 'u1', ts: 1, content: '设计扩束器' }],
              provider: {
                provider: 'ollama',
                baseUrl: 'http://127.0.0.1:11434/v1',
                model: 'qwen2.5:14b',
                hasApiKey: false,
                maskedApiKey: '',
                ready: true,
                encryptionAvailable: true,
                profiles: {
                  openai_compatible: { provider: 'openai_compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1', hasApiKey: false, maskedApiKey: '', ready: false },
                  anthropic: { provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-20250514', hasApiKey: false, maskedApiKey: '', ready: false },
                  ollama: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b', hasApiKey: false, maskedApiKey: '', ready: true },
                },
              },
            },
            streamingText: '正在检索离线镜头库并生成扩束方案…',
            streamingCalls: [{ id: 'tc_1', name: 'search_lens_library', arguments: '{}' }],
            agentError: null,
          },
          contextSyncedByHost: true,
          streamManagedByHost: true,
          onUnpinResource: () => {},
          onOpenBriefWizard: () => {},
          onMatchBrief: () => {},
          onCopyPrompt: () => {},
          onLog: () => {},
        }),
      }),
    )

    expect(html).toContain('正在检索离线镜头库并生成扩束方案…')
    expect(html).toContain('search_lens_library')
  })
})

describe('ERR_CONNECTION_CLOSED resilience, Node OpenSSL proxy fallback, 999 iterations, and ModelEdit normalization', { timeout: 60_000 }, () => {
  it('retries mid-stream net::ERR_CONNECTION_CLOSED before content_delta (including truncated tool calls & empty EOF) and emits SSE headers', async () => {
    const capturedHeaders: Record<string, string>[] = []
    let openaiAttempts = 0
    const retryReasons: string[] = []
    const openaiBackend = new RimeOpticsLLMBackend(
      async (_input, init) => {
        openaiAttempts++
        capturedHeaders.push((init?.headers ?? {}) as Record<string, string>)
        const encoder = new TextEncoder()
        if (openaiAttempts === 1) {
          // 200 OK headers arrive, partial tool_calls JSON is read on pull #1, then net::ERR_CONNECTION_CLOSED hits on pull #2!
          let pulls = 0
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              pulls++
              if (pulls === 1) {
                controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"inspect_project","arguments":"{\\"incomp"}}]}}]}\n'))
                return
              }
              controller.error(new Error('net::ERR_CONNECTION_CLOSED'))
            },
          })
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        if (openaiAttempts === 2) {
          // Premature clean EOF with only SSE keepalive comments and zero content/tool calls
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(': keepalive\n\n'))
              controller.close()
            },
          })
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        // Third attempt succeeds cleanly
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"inspect_project","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n'))
            controller.enqueue(encoder.encode('data: [DONE]\n'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      },
      { maxRetries: 3, retryBaseDelayMs: 5, onRetry: ev => retryReasons.push(ev.reason) },
    )
    const openaiCfg = openaiBackend.bindKind({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4.1',
      provider: 'openai',
      directMode: true,
    }, 'openai_compatible')

    const openaiChunks = []
    for await (const chunk of openaiBackend.streamChat(openaiCfg, [{ role: 'user', content: 'inspect' }])) {
      openaiChunks.push(chunk)
    }
    expect(openaiAttempts).toBe(3)
    expect(retryReasons).toHaveLength(2)
    expect(capturedHeaders[0]?.Accept).toBe('text/event-stream')
    expect(capturedHeaders[0]?.['Cache-Control']).toBe('no-cache')
    const tcChunk = openaiChunks.find(c => c.type === 'tool_calls_complete')
    expect(tcChunk?.type).toBe('tool_calls_complete')
    expect(openaiChunks.at(-1)?.type).toBe('done')

    // Also verify Anthropic stream retries mid-stream ERR_CONNECTION_CLOSED before text_delta and normalizes exhausted error as retryable
    let anthropicAttempts = 0
    const antBackend = new RimeOpticsLLMBackend(
      async () => {
        anthropicAttempts++
        const encoder = new TextEncoder()
        if (anthropicAttempts === 1) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"inspect_project"}}\n\n'))
              controller.error(new Error('net::ERR_CONNECTION_CLOSED'))
            },
          })
          return new Response(stream, { status: 200 })
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Anthropic recovered"}}\n\n'))
            controller.enqueue(encoder.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      },
      { maxRetries: 2, retryBaseDelayMs: 5 },
    )
    const antCfg = antBackend.bindKind({
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant',
      model: 'claude-sonnet-4-20250514',
      provider: 'anthropic',
      directMode: true,
    }, 'anthropic')
    const antChunks = []
    for await (const chunk of antBackend.streamChat(antCfg, [{ role: 'user', content: 'hi' }])) {
      antChunks.push(chunk)
    }
    expect(anthropicAttempts).toBe(2)
    expect(antChunks.some(c => c.type === 'content_delta' && c.delta === 'Anthropic recovered')).toBe(true)

    expect(isRetryableTransportError(new Error('net::ERR_CONNECTION_CLOSED'))).toBe(true)
    expect(isRetryableTransportError(new Error('net::ERR_HTTP2_PROTOCOL_ERROR'))).toBe(true)
    expect(isRetryableTransportError(Object.assign(new Error('Aborted'), { name: 'AbortError' }))).toBe(false)
    expect(isRetryableTransportError({ status: 401, message: 'Unauthorized' })).toBe(false)
  })

  it('falls back to Node OpenSSL transport (with PAC proxy parsing & origin caching) when primary Electron net.fetch hits ERR_CONNECTION_CLOSED', async () => {
    expect(parseElectronProxyRules('PROXY 127.0.0.1:7890; DIRECT')).toEqual([
      { kind: 'http_proxy', host: '127.0.0.1', port: 7890 },
      { kind: 'direct' },
    ])

    // Spin up a real local HTTP SSE endpoint to test nodeOpenSSLFetch end-to-end
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `ok:${body.length}` }, finish_reason: 'stop' }] })}\n`)
        res.end('data: [DONE]\n')
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }
    try {
      let primaryCalls = 0
      const resilientFetch = createResilientElectronFetch({
        primaryFetch: async () => {
          primaryCalls++
          throw new TypeError('net::ERR_CONNECTION_CLOSED')
        },
        resolveProxy: async () => 'DIRECT',
        originCacheTtlMs: 60_000,
      })

      const url = `http://127.0.0.1:${addr.port}/v1/chat/completions`
      const r1 = await resilientFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: '{"hello":"world"}',
      })
      expect(r1.status).toBe(200)
      expect(await r1.text()).toContain('ok:17')
      expect(primaryCalls).toBe(1)

      // Second call to the same origin uses cached Node transport directly without wasting another 5s BoringSSL failure!
      const r2 = await resilientFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      expect(r2.status).toBe(200)
      expect(await r2.text()).toContain('ok:2')
      expect(primaryCalls).toBe(1)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('supports async SecretCipher (Electron 45 safeStorage.*Async) without dropping stored API keys', async () => {
    const dir = await makeTempDir()
    const cfgFile = join(dir, 'async-providers.json')
    const asyncCipher: SecretCipher = {
      isAvailable: async () => true,
      encrypt: async plain => Buffer.from(`async:${plain}`, 'utf8').toString('base64'),
      decrypt: async b64 => {
        const raw = Buffer.from(b64, 'base64').toString('utf8')
        if (!raw.startsWith('async:')) throw new Error('Bad async cipher')
        return raw.slice(6)
      },
    }
    const store1 = new AgentProviderConfigStore(cfgFile, asyncCipher)
    const view = await store1.update({
      provider: 'openai_compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4.1',
      apiKey: 'sk-async-key-9999',
    })
    expect(view.encryptionAvailable).toBe(true)
    expect(view.hasApiKey).toBe(true)

    const store2 = new AgentProviderConfigStore(cfgFile, asyncCipher)
    const resolved = await store2.resolveRuntimeLLMConfig()
    expect(resolved.llmConfig.apiKey).toBe('sk-async-key-9999')
  })

  it('configures AGENT_MAX_ITERATIONS=999 (allowing >25 tool iterations), auto-recovers post-content mid-stream ERR_CONNECTION_CLOSED, and exposes one-click resume if exhausted', async () => {
    expect(AGENT_MAX_ITERATIONS).toBe(999)
    expect(Number.isSafeInteger(AGENT_MAX_ITERATIONS)).toBe(true)

    const dir = await makeTempDir()
    // Run the 28-iteration + mid-stream recovery check against workbench in-memory stores so CI doesn't spend >30s on 200+ NTFS atomic renames
    const workbenchStore = new ProjectStore()

    let turn = 0
    const totalToolTurns = 28 // exceeds the previous 25-iteration limit!
    const progressMessages: string[] = []
    let midStreamDropInjected = false
    const mockFetch = async () => {
      turn++
      const encoder = new TextEncoder()
      // On turn 3, yield a real content_delta on pull #1 AND THEN crash mid-stream on pull #2 with net::ERR_CONNECTION_CLOSED!
      if (turn === 3 && !midStreamDropInjected) {
        midStreamDropInjected = true
        let pullCount = 0
        const brokenStream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pullCount++
            if (pullCount === 1) {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Partial analysis before drop..."}}]}\n'))
              return
            }
            controller.error(new Error('net::ERR_CONNECTION_CLOSED'))
          },
        })
        return new Response(brokenStream, { status: 200 })
      }
      const effectiveStep = midStreamDropInjected ? turn - 1 : turn
      if (effectiveStep <= totalToolTurns) {
        const payload = JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: `call_iter_${effectiveStep}`,
                type: 'function',
                function: { name: 'inspect_project', arguments: '{}' },
              }],
            },
            finish_reason: 'tool_calls',
          }],
        })
        const okStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${payload}\n`))
            controller.enqueue(encoder.encode('data: [DONE]\n'))
            controller.close()
          },
        })
        return new Response(okStream, { status: 200 })
      }
      const finalStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Completed 28 iterations after auto-recovery!"},"finish_reason":"stop"}]}\n'))
          controller.enqueue(encoder.encode('data: [DONE]\n'))
          controller.close()
        },
      })
      return new Response(finalStream, { status: 200 })
    }

    let busy = false
    const svc = new AgentService({
      workspace: {
        store: workbenchStore,
        engine: { activeEnvironment: async () => ({ envId: 'env-999' }) },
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
      cipher: noopCipher,
      fetchImpl: mockFetch,
      llmBackendOptions: { maxRetries: 1, retryBaseDelayMs: 5 },
      maxMidStreamRecoveries: 2,
      midStreamRecoveryDelayMs: 10,
      getLocale: () => 'zh-CN',
      acquireBusy: () => { if (busy) return false; busy = true; return true },
      releaseBusy: () => { busy = false },
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: text => progressMessages.push(text),
    })

    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })

    const completed = (await svc.handle({ kind: 'send', message: '连续多轮检查项目' })) as any
    expect(completed.state).toBe('settled')
    expect(completed.items.some((i: any) => i.kind === 'assistant' && i.content.includes('Completed 28 iterations after auto-recovery!'))).toBe(true)
    expect(progressMessages.some(m => m.includes('自动恢复'))).toBe(true)
    svc.dispose()

    // Also verify exhausted transport failure on a persisted project exposes resumableRunId for one-click Resume once network returns
    const projPath = join(dir, 'long-run.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )
    const store = new ProjectStore()
    await store.load(projPath)
    let allowSuccess = false
    const outageSvc = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-999' }) },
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
      cipher: noopCipher,
      fetchImpl: async () => {
        if (!allowSuccess) throw new Error('net::ERR_CONNECTION_CLOSED')
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Resumed after outage!"},"finish_reason":"stop"}]}\n'))
            controller.enqueue(encoder.encode('data: [DONE]\n'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      },
      llmBackendOptions: { maxRetries: 0, retryBaseDelayMs: 1 },
      maxMidStreamRecoveries: 0,
      getLocale: () => 'zh-CN',
      acquireBusy: () => { if (busy) return false; busy = true; return true },
      releaseBusy: () => { busy = false },
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await outageSvc.handle({ kind: 'newSession' })
    const failedView = (await outageSvc.handle({ kind: 'send', message: '分析光路' })) as any
    expect(failedView.state).toBe('settled')
    expect(failedView.resumableRunId).toBeTruthy()

    allowSuccess = true
    const resumedView = (await outageSvc.handle({ kind: 'resume', runId: failedView.resumableRunId })) as any
    expect(resumedView.state).toBe('settled')
    expect(resumedView.items.some((i: any) => i.kind === 'assistant' && i.content.includes('Resumed after outage!'))).toBe(true)
    outageSvc.dispose()
  })

  it('normalizes common LLM ModelEdit shape slips without weakening shared-model safety, and reports expected fields on invalid intents', () => {
    const doc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      system_aperture: { kind: 'entrance_pupil_diameter', value: 10, primary_wavelength_nm: 587.56 },
      components: [
        { instance_id: 'L1', optical_model_id: 'M_SINGLE', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } },
        { instance_id: 'L2A', optical_model_id: 'M_SHARED', nominal_pose: { position_mm: [0, 0, 10], quaternion_wxyz: [1, 0, 0, 0] } },
        { instance_id: 'L2B', optical_model_id: 'M_SHARED', nominal_pose: { position_mm: [0, 0, 20], quaternion_wxyz: [1, 0, 0, 0] } },
      ],
      optical_models: [
        {
          model_id: 'M_SINGLE',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', vertex_z_mm: '0', radius_mm: '25', clear_radius_mm: '5' },
              { surface_id: 'S2', vertex_z_mm: '3', radius_mm: '-25', clear_radius_mm: '5' },
            ],
            media: ['N-BK7'],
          },
        },
        {
          model_id: 'M_SHARED',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [{ surface_id: 'S1', vertex_z_mm: '0', radius_mm: '30', clear_radius_mm: '5' }],
            media: [],
          },
        },
      ],
      model_materials: [{ material_id: 'N-BK7' }],
      observations: [
        { observation_id: 'sensor', pose: { position_mm: [0, 0, 40], quaternion_wxyz: [1, 0, 0, 0] }, aperture: { shape: 'rectangle', half_width_mm: 4.8, half_height_mm: 3.6 } },
      ],
    }
    const text = JSON.stringify(doc)

    // 1. Numeric value + null configurationId + omitted instanceId & scope on non-shared model -> valid surface edit!
    const normSurface = normalizeAgentModelEdit({
      edit: { kind: 'surface', modelId: 'M_SINGLE', surfaceId: 'S1', field: 'radius_mm', value: 28.5, configurationId: null },
    }, doc)
    expect(normSurface).toEqual({
      kind: 'surface',
      instanceId: 'L1',
      modelId: 'M_SINGLE',
      surfaceId: 'S1',
      field: 'radius_mm',
      value: '28.5',
      scope: 'all',
    })
    expect(() => planModelEdit(text, normSurface)).not.toThrow()

    // 2. Surface edit targeting aspheric_coefficients with numeric array -> upgraded cleanly to asphere intent!
    const normAsphere = normalizeAgentModelEdit({
      edit: { kind: 'surface', instanceId: 'L1', modelId: 'M_SINGLE', surfaceId: 'S1', field: 'aspheric_coefficients', value: [0.0001, -2e-6] },
    }, doc)
    expect(normAsphere).toEqual({
      kind: 'asphere',
      instanceId: 'L1',
      modelId: 'M_SINGLE',
      surfaceId: 'S1',
      coefficients: ['0.0001', '-0.000002'],
      scope: 'all',
    })
    expect(() => planModelEdit(text, normAsphere)).not.toThrow()

    // 3. Observation using instanceId alias + extraneous scope + numeric value -> valid observation edit!
    const normObs = normalizeAgentModelEdit({
      edit: { kind: 'observation', instanceId: 'sensor', field: 'z', value: 42.25, scope: 'all' },
    }, doc)
    expect(normObs).toEqual({ kind: 'observation', observationId: 'sensor', field: 'z', value: '42.25' })
    expect(() => planModelEdit(text, normObs)).not.toThrow()

    // 4. Medium with string gap + material alias -> valid medium edit!
    const normMedium = normalizeAgentModelEdit({
      edit: { kind: 'medium', instanceId: 'L1', gap: '0', material: 'AIR' },
    }, doc)
    expect(normMedium).toEqual({ kind: 'medium', instanceId: 'L1', modelId: 'M_SINGLE', gap: 0, materialId: 'AIR', scope: 'all' })
    expect(() => planModelEdit(text, normMedium)).not.toThrow()

    // 5. Shared model (L2A & L2B) still requires explicit scope across surface, asphere, and surfaceStructure!
    const normSharedMissingScope = normalizeAgentModelEdit({
      edit: { kind: 'surface', instanceId: 'L2A', modelId: 'M_SHARED', surfaceId: 'S1', field: 'radius_mm', value: '35' },
    }, doc)
    expect(normSharedMissingScope.scope).toBeUndefined()
    expect(() => planModelEdit(text, normSharedMissingScope)).toThrow(/Invalid model intent fields\. Expected \[kind, instanceId, modelId, surfaceId, field, value, scope\] for kind "surface"; missing \[scope\]/)

    const normSharedAsphere = normalizeAgentModelEdit({
      edit: { kind: 'asphere', instanceId: 'L2A', modelId: 'M_SHARED', surfaceId: 'S1', coefficients: ['0.0001'] },
    }, doc)
    expect(normSharedAsphere.scope).toBeUndefined()
    expect(() => planModelEdit(text, normSharedAsphere)).toThrow(/Invalid model intent fields\. Expected \[kind, instanceId, modelId, surfaceId, coefficients, scope\] for kind "asphere"; missing \[scope\]/)

    const normSharedStructure = normalizeAgentModelEdit({
      edit: { kind: 'surfaceStructure', instanceId: 'L2A', modelId: 'M_SHARED', surfaceId: 'S1', action: 'insertAfter' },
    }, doc)
    expect(normSharedStructure.scope).toBeUndefined()
    expect(() => planModelEdit(text, normSharedStructure)).toThrow(/Invalid model intent fields\. Expected \[kind, instanceId, modelId, surfaceId, action, scope\] for kind "surfaceStructure"; missing \[scope\]/)

    // Single-user model (L1 only) still infers scope="all" for surfaceStructure cleanly
    const normSingleStructure = normalizeAgentModelEdit({
      edit: { kind: 'surfaceStructure', instanceId: 'L1', modelId: 'M_SINGLE', surfaceId: 'S1', action: 'insertAfter' },
    }, doc)
    expect(normSingleStructure.scope).toBe('all')
    expect(() => planModelEdit(text, normSingleStructure)).not.toThrow()

    // 6. Real-world LLM slips from user transcript:
    // (a) surface edit with field="medium" -> upgraded to kind="medium" with gap resolved from surfaceId="S1" -> 0!
    const normSurfaceMedium = normalizeAgentModelEdit({
      edit: { kind: 'surface', instanceId: 'L1', modelId: 'M_SINGLE', surfaceId: 'S1', field: 'medium', value: 'N-BK7', scope: 'all', reason: 'switch glass' },
    }, doc)
    expect(normSurfaceMedium).toEqual({
      kind: 'medium',
      instanceId: 'L1',
      modelId: 'M_SINGLE',
      gap: 0,
      materialId: 'N-BK7',
      scope: 'all',
    })
    expect(() => planModelEdit(text, normSurfaceMedium)).not.toThrow()

    // (b) snake_case keys copied from opensci.project + shorthand radius_mm + surfaceIndex + stringified JSON edit
    const normSnakeShorthand = normalizeAgentModelEdit({
      edit: JSON.stringify({
        kind: 'surface',
        instance_id: 'L1',
        model_id: 'M_SINGLE',
        surface_index: 1,
        radius_mm: -22.5,
        summary: 'tighten R2',
      }),
    }, doc)
    expect(normSnakeShorthand).toEqual({
      kind: 'surface',
      instanceId: 'L1',
      modelId: 'M_SINGLE',
      surfaceId: 'S2',
      field: 'radius_mm',
      value: '-22.5',
      scope: 'all',
    })
    expect(() => planModelEdit(text, normSnakeShorthand)).not.toThrow()

    // (c) Undeclared catalog glass gives clear diagnostic listing valid gaps & declared materials
    const normUndeclaredGlass = normalizeAgentModelEdit({
      edit: { kind: 'medium', instance_id: 'L1', model_id: 'M_SINGLE', surface_id: 'S1', material_id: 'N-SF11' },
    }, doc)
    expect(() => planModelEdit(text, normUndeclaredGlass)).toThrow(/Select an existing material and gap.*valid gaps: 0\.\.0.*declared materials: AIR, N-BK7/)
  })

  it('defaults to autoApprove=true (no approval popup cards) and skips broken approval cards for invalid edit_optical_model even in manual mode', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'auto-approve.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )
    const store = new ProjectStore()
    await store.load(projPath)

    let poseMutated = false
    let turn = 0
    const encoder = new TextEncoder()
    const svc = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-auto' }) },
        history: async () => [],
        async edit(req: { instanceId: string; position: [number, number, number] }) {
          poseMutated = true
          const doc = JSON.parse(store.snapshot().text)
          doc.components[0].nominal_pose.position_mm = req.position
          return store.replaceFromEngine(JSON.stringify(doc, null, 2))
        },
      } as any,
      operations: { activeId: () => null, cancel: async () => ({ id: '', state: 'cancelling' }), current: async () => ({ list: () => [] }), run: async (_t: string, fn: () => Promise<unknown>) => fn() } as any,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: noopCipher,
      fetchImpl: async () => {
        turn++
        if (turn === 1) {
          const s = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_auto_1","type":"function","function":{"name":"edit_component_pose","arguments":"{\\"instanceId\\":\\"L1\\",\\"position\\":[12,0,0]}"}}]},"finish_reason":"tool_calls"}]}\n'))
              c.enqueue(encoder.encode('data: [DONE]\n'))
              c.close()
            },
          })
          return new Response(s, { status: 200 })
        }
        const s = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Auto-applied L1 pose to 12 mm."},"finish_reason":"stop"}]}\n'))
            c.enqueue(encoder.encode('data: [DONE]\n'))
            c.close()
          },
        })
        return new Response(s, { status: 200 })
      },
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })

    // Default autoApprove=true executes edit_component_pose directly without suspending for approval!
    const view = (await svc.handle({ kind: 'send', message: '把 L1 移到 X=12mm' })) as any
    expect(view.autoApprove).toBe(true)
    expect(view.state).toBe('settled')
    expect(view.pendingApproval).toBeNull()
    expect(poseMutated).toBe(true)
    expect(JSON.parse(store.snapshot().text).components[0].nominal_pose.position_mm[0]).toBe(12)

    // Toggling autoApprove persists to agent-providers.json
    const manualView = (await svc.handle({ kind: 'setAutoApprove', autoApprove: false })) as any
    expect(manualView.autoApprove).toBe(false)
    const reloadedCfg = new AgentProviderConfigStore(join(dir, 'providers.json'), noopCipher)
    await reloadedCfg.ensureLoaded()
    expect(reloadedCfg.isAutoApproveEnabled()).toBe(false)
    svc.dispose()

    // Even in manual approval mode (isAutoApproveEnabled=false), an invalid edit_optical_model does NOT suspend with a broken card!
    const gate = createOpticalApprovalGate({
      workspace: { store } as any,
      operations: {} as any,
      interop: {} as any,
      optimization: {} as any,
      getBinding: () => undefined,
      isAutoApproveEnabled: () => false,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })
    const invalidPreflight = await gate.preflight({
      runId: 'run_invalid_1',
      toolCall: {
        id: 'tc_invalid_1',
        type: 'function',
        function: {
          name: 'edit_optical_model',
          arguments: JSON.stringify({ edit: { kind: 'surface', bogus: 1 } }),
        },
      },
      annotations: { readOnly: false, idempotent: false, executionMode: 'serial', requiresApproval: true },
    })
    expect(invalidPreflight.action).toBe('allow')
  })

  it('tunnels HTTPS requests through an HTTP CONNECT proxy using a dedicated single-use https.Agent and cleans up the tunnel', async () => {
    // Build a minimal self-signed X.509 v3 certificate in pure Node.js (zero external binaries) for SAN DNS:proxy-only.invalid
    const derLen = (n: number): Buffer => {
      if (n < 0x80) return Buffer.from([n])
      const bytes: number[] = []
      let v = n
      while (v > 0) { bytes.unshift(v & 0xff); v >>= 8 }
      return Buffer.from([0x80 | bytes.length, ...bytes])
    }
    const derTag = (tag: number, content: Buffer): Buffer => Buffer.concat([Buffer.from([tag]), derLen(content.length), content])
    const derSeq = (...items: Buffer[]): Buffer => derTag(0x30, Buffer.concat(items))
    const derSet = (...items: Buffer[]): Buffer => derTag(0x31, Buffer.concat(items))
    const derInt = (bytes: number[]): Buffer => derTag(0x02, Buffer.from(bytes))
    const derOid = (oid: number[]): Buffer => {
      const out = [oid[0]! * 40 + oid[1]!]
      for (const part of oid.slice(2)) {
        const enc: number[] = []
        let v = part
        enc.unshift(v & 0x7f)
        while ((v >>= 7) > 0) enc.unshift((v & 0x7f) | 0x80)
        out.push(...enc)
      }
      return derTag(0x06, Buffer.from(out))
    }
    const derBitString = (buf: Buffer): Buffer => derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]))
    const derUtf8 = (s: string): Buffer => derTag(0x0c, Buffer.from(s, 'utf8'))
    const derUtc = (s: string): Buffer => derTag(0x17, Buffer.from(s, 'ascii'))

    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer
    const sha256RsaAlg = derSeq(derOid([1, 2, 840, 113549, 1, 1, 11]), Buffer.from([0x05, 0x00]))
    const subject = derSeq(derSet(derSeq(derOid([2, 5, 4, 3]), derUtf8('proxy-only.invalid'))))
    const sanExt = derSeq(
      derOid([2, 5, 29, 17]),
      derTag(0x04, derSeq(derTag(0x82, Buffer.from('proxy-only.invalid', 'ascii')))),
    )
    const tbs = derSeq(
      derTag(0xa0, derInt([0x02])), // v3
      derInt([0x01]),
      sha256RsaAlg,
      subject,
      derSeq(derUtc('250101000000Z'), derUtc('350101000000Z')),
      subject,
      spkiDer,
      derTag(0xa3, derSeq(sanExt)),
    )
    const signature = sign('sha256', tbs, privateKey)
    const certDer = derSeq(tbs, sha256RsaAlg, derBitString(signature))
    const certPem = `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`
    const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string

    // 1. HTTPS origin server on loopback
    let receivedHttpsPaths: string[] = []
    const httpsServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      receivedHttpsPaths.push(req.url ?? '')
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `tunneled:${body}` }, finish_reason: 'stop' }] })}\n`)
        res.end('data: [DONE]\n')
      })
    })
    await new Promise<void>(resolve => httpsServer.listen(0, '127.0.0.1', resolve))
    const httpsPort = (httpsServer.address() as { port: number }).port

    // 2. HTTP CONNECT proxy server forwarding `proxy-only.invalid:443` to our loopback HTTPS server
    const connectTargets: string[] = []
    let upstreamSocketClosed = false
    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(405)
      res.end()
    })
    proxyServer.on('connect', (req, clientSocket, head) => {
      connectTargets.push(req.url ?? '')
      const upstream = net.connect(httpsPort, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on('close', () => { upstreamSocketClosed = true })
      upstream.on('error', () => clientSocket.destroy())
      clientSocket.on('error', () => upstream.destroy())
    })
    await new Promise<void>(resolve => proxyServer.listen(0, '127.0.0.1', resolve))
    const proxyPort = (proxyServer.address() as { port: number }).port

    try {
      // Request targets an unresolvable DNS name (`proxy-only.invalid:443`):
      // direct connection would immediately fail with ENOTFOUND; ONLY a working CONNECT tunnel succeeds!
      const response = await nodeOpenSSLFetch(
        'https://proxy-only.invalid/v1/chat/completions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: '{"via":"connect"}',
        },
        { kind: 'http_proxy', host: '127.0.0.1', port: proxyPort },
        { ca: certPem },
      )
      expect(response.status).toBe(200)
      const text = await response.text()
      const firstDataLine = text.split('\n').find(l => l.startsWith('data: '))!
      const parsedChunk = JSON.parse(firstDataLine.slice(6))
      expect(parsedChunk.choices[0].delta.content).toBe('tunneled:{"via":"connect"}')
      expect(connectTargets).toEqual(['proxy-only.invalid:443'])
      expect(receivedHttpsPaths).toEqual(['/v1/chat/completions'])

      // Verify tunnel socket closes cleanly after response completion
      const deadline = Date.now() + 2000
      while (!upstreamSocketClosed && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 15))
      }
      expect(upstreamSocketClosed).toBe(true)
    } finally {
      await new Promise<void>(resolve => proxyServer.close(() => resolve()))
      await new Promise<void>(resolve => httpsServer.close(() => resolve()))
    }
  })

  it('treats premature clean EOF after partial content_delta (without completion marker) as a retryable interruption in both OpenAI and Anthropic protocols and recovers in AgentService', async () => {
    // 1. OpenAI SSE: emits content_delta then closes cleanly WITHOUT finish_reason or [DONE]
    const openaiBackend = new RimeOpticsLLMBackend(
      async () => {
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Truncated OpenAI text"}}]}\n'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      },
      { maxRetries: 2, retryBaseDelayMs: 5 },
    )
    const openaiCfg = openaiBackend.bindKind({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4.1',
      provider: 'openai',
      directMode: true,
    }, 'openai_compatible')
    const openaiChunks = []
    for await (const chunk of openaiBackend.streamChat(openaiCfg, [{ role: 'user', content: 'explain' }])) {
      openaiChunks.push(chunk)
    }
    expect(openaiChunks[0]).toEqual({ type: 'content_delta', delta: 'Truncated OpenAI text' })
    expect(openaiChunks[1]?.type).toBe('error')
    expect(openaiChunks.some(c => c.type === 'done')).toBe(false)
    if (openaiChunks[1]?.type === 'error') {
      expect(openaiChunks[1].message).toContain('closed unexpectedly')
      expect(openaiChunks[1].error?.retryable).toBe(true)
    }

    // 2. Anthropic SSE: emits text_delta then closes cleanly WITHOUT message_delta(stop_reason) or message_stop
    const antBackend = new RimeOpticsLLMBackend(
      async () => {
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Truncated Anthropic text"}}\n\n'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      },
      { maxRetries: 2, retryBaseDelayMs: 5 },
    )
    const antCfg = antBackend.bindKind({
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant',
      model: 'claude-sonnet-4-20250514',
      provider: 'anthropic',
      directMode: true,
    }, 'anthropic')
    const antChunks = []
    for await (const chunk of antBackend.streamChat(antCfg, [{ role: 'user', content: 'explain' }])) {
      antChunks.push(chunk)
    }
    expect(antChunks[0]).toEqual({ type: 'content_delta', delta: 'Truncated Anthropic text' })
    expect(antChunks[1]?.type).toBe('error')
    expect(antChunks.some(c => c.type === 'done')).toBe(false)
    if (antChunks[1]?.type === 'error') {
      expect(antChunks[1].message).toContain('closed unexpectedly')
      expect(antChunks[1].error?.retryable).toBe(true)
    }

    // 3. AgentService end-to-end: truncated clean EOF after partial text triggers consumeStreamWithRecovery instead of settling truncated output
    const dir = await makeTempDir()
    let calls = 0
    const encoder = new TextEncoder()
    const svc = new AgentService({
      workspace: { store: new ProjectStore(), engine: { activeEnvironment: async () => ({ envId: 'env-eof' }) }, history: async () => [] } as any,
      operations: { activeId: () => null, cancel: async () => ({ id: '', state: 'cancelling' }), current: async () => ({ list: () => [] }), run: async (_t: string, fn: () => Promise<unknown>) => fn() } as any,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers.json'),
      cipher: noopCipher,
      fetchImpl: async () => {
        calls++
        if (calls === 1) {
          const truncated = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Half-finished response..."}}]}\n'))
              controller.close()
            },
          })
          return new Response(truncated, { status: 200 })
        }
        const complete = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Complete recovered answer."},"finish_reason":"stop"}]}\n'))
            controller.enqueue(encoder.encode('data: [DONE]\n'))
            controller.close()
          },
        })
        return new Response(complete, { status: 200 })
      },
      llmBackendOptions: { maxRetries: 1, retryBaseDelayMs: 5 },
      maxMidStreamRecoveries: 1,
      midStreamRecoveryDelayMs: 5,
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })
    const view = (await svc.handle({ kind: 'send', message: '总结当前设计' })) as any
    expect(calls).toBe(2)
    expect(view.state).toBe('settled')
    expect(view.items.some((i: any) => i.kind === 'assistant' && i.content.includes('Complete recovered answer.'))).toBe(true)
    expect(view.items.some((i: any) => i.kind === 'assistant' && i.content.includes('Half-finished response...'))).toBe(false)
    svc.dispose()
  })

  it('auto-recovers after the Agent commits a mutating project edit and then hits mid-stream ERR_CONNECTION_CLOSED, while still blocking recovery on true out-of-band external edits', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'post-write-recovery.json')
    const initialDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        { instance_id: 'L1', optical_model_id: 'M1', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } },
      ],
      optical_models: [
        {
          model_id: 'M1',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [{ surface_id: 'S1', vertex_z_mm: '0', radius_mm: '25', clear_radius_mm: '5' }],
            media: [],
          },
        },
      ],
      observations: [],
    }
    await writeFile(projPath, JSON.stringify(initialDoc, null, 2), 'utf8')
    const store = new ProjectStore()
    await store.load(projPath)

    const encoder = new TextEncoder()
    let turn = 0
    let editModelCalls = 0
    const progressMessages: string[] = []
    let injectOutOfBandEditOnNextFailure = false

    const svc = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-write-rec' }) },
        history: async () => [],
        async editModel(edit: any) {
          editModelCalls++
          const doc = JSON.parse(store.snapshot().text)
          const model = doc.optical_models.find((m: any) => m.model_id === edit.modelId)
          const surf = model.model.surfaces.find((s: any) => s.surface_id === edit.surfaceId)
          surf[edit.field] = edit.value
          return store.replaceFromEngine(JSON.stringify(doc, null, 2))
        },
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
      cipher: noopCipher,
      fetchImpl: async () => {
        turn++
        // Scenario 1: Turn 1 commits edit_optical_model (mutating project SHA-256!), Turn 2 streams partial text then drops with ERR_CONNECTION_CLOSED, Turn 3 finishes via auto-recovery!
        if (turn === 1) {
          const args = JSON.stringify({
            edit: { kind: 'surface', instanceId: 'L1', modelId: 'M1', surfaceId: 'S1', field: 'radius_mm', value: '32.5', scope: 'all' },
          })
          const s = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_write_1', type: 'function', function: { name: 'edit_optical_model', arguments: args } }] }, finish_reason: 'tool_calls' }] })}\n`))
              c.enqueue(encoder.encode('data: [DONE]\n'))
              c.close()
            },
          })
          return new Response(s, { status: 200 })
        }
        if (turn === 2) {
          let pulls = 0
          const droppedAfterWrite = new ReadableStream<Uint8Array>({
            pull(c) {
              pulls++
              if (pulls === 1) {
                c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"已将 S1 曲率半径修改为 32.5 mm，接下来分析..."}}]}\n'))
                return
              }
              c.error(new Error('net::ERR_CONNECTION_CLOSED'))
            },
          })
          return new Response(droppedAfterWrite, { status: 200 })
        }
        if (turn === 3) {
          const recovered = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"自动续接完成：S1 曲率半径已保持为 32.5 mm。"},"finish_reason":"stop"}]}\n'))
              c.enqueue(encoder.encode('data: [DONE]\n'))
              c.close()
            },
          })
          return new Response(recovered, { status: 200 })
        }

        // Scenario 2: Out-of-band external modification happens right before stream drops -> MUST NOT auto-recover!
        let pulls = 0
        const droppedWithExternalTamper = new ReadableStream<Uint8Array>({
          async pull(c) {
            pulls++
            if (pulls === 1) {
              c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"正在分析当前参数..."}}]}\n'))
              if (injectOutOfBandEditOnNextFailure) {
                injectOutOfBandEditOnNextFailure = false
                const doc = JSON.parse(store.snapshot().text)
                doc.optical_models[0].model.surfaces[0].radius_mm = '99.9'
                await store.replaceFromEngine(JSON.stringify(doc, null, 2))
              }
              return
            }
            c.error(new Error('net::ERR_CONNECTION_CLOSED'))
          },
        })
        return new Response(droppedWithExternalTamper, { status: 200 })
      },
      llmBackendOptions: { maxRetries: 0, retryBaseDelayMs: 1 },
      maxMidStreamRecoveries: 2,
      midStreamRecoveryDelayMs: 5,
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: text => progressMessages.push(text),
    })

    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })

    // 1. Agent's own edit_optical_model changed project bytes from 25 -> 32.5, then stream dropped -> MUST auto-recover!
    const recoveredView = (await svc.handle({ kind: 'send', message: '把 S1 曲率半径改为 32.5 mm 并总结' })) as any
    expect(editModelCalls).toBe(1)
    expect(turn).toBe(3)
    expect(JSON.parse(store.snapshot().text).optical_models[0].model.surfaces[0].radius_mm).toBe('32.5')
    expect(recoveredView.state).toBe('settled')
    expect(recoveredView.items.some((i: any) => i.kind === 'assistant' && i.content.includes('自动续接完成：S1 曲率半径已保持为 32.5 mm'))).toBe(true)
    expect(progressMessages.some(m => m.includes('自动恢复'))).toBe(true)

    // 2. True out-of-band external edit (32.5 -> 99.9) during stream failure -> staleBindingConflict blocks auto-recovery!
    injectOutOfBandEditOnNextFailure = true
    const blockedView = (await svc.handle({ kind: 'send', message: '再分析一次' })) as any
    expect(turn).toBe(4) // did NOT auto-retry turn 5!
    expect(blockedView.staleBindingConflict).toBe(true)
    expect(blockedView.resumableRunId).toBeNull()
    expect(JSON.parse(store.snapshot().text).optical_models[0].model.surfaces[0].radius_mm).toBe('99.9')
    svc.dispose()
  })

  it('handles 204 No Content in nodeOpenSSLFetch without throwing uncaught exceptions and enters the backend no-body retry path cleanly', async () => {
    let requestCount = 0
    const server = http.createServer((_req, res) => {
      requestCount++
      if (requestCount === 1) {
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"Recovered after 204!"},"finish_reason":"stop"}]}\n')
      res.end('data: [DONE]\n')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }
    try {
      const retryReasons: string[] = []
      const resilientFetch = createResilientElectronFetch({
        primaryFetch: async () => {
          throw new TypeError('net::ERR_CONNECTION_CLOSED')
        },
        resolveProxy: async () => 'DIRECT',
        originCacheTtlMs: 60_000,
      })
      const backend = new RimeOpticsLLMBackend(resilientFetch, {
        maxRetries: 2,
        retryBaseDelayMs: 5,
        onRetry: ev => retryReasons.push(ev.reason),
      })
      const cfg = backend.bindKind({
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        apiKey: '',
        model: 'qwen2.5:14b',
        provider: 'openai',
        directMode: true,
      }, 'openai_compatible')

      const chunks = []
      for await (const chunk of backend.streamChat(cfg, [{ role: 'user', content: 'ping' }])) {
        chunks.push(chunk)
      }
      expect(requestCount).toBe(2)
      expect(retryReasons).toContain('No response body')
      expect(chunks.some(c => c.type === 'content_delta' && c.delta === 'Recovered after 204!')).toBe(true)
      expect(chunks.at(-1)?.type).toBe('done')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('exposes qualified compound stop/train face IDs in inspect tools and normalizes unambiguous stop_surface_id aliases in analyze_simulation without guessing ambiguous stops', async () => {
    const compoundDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        {
          instance_id: 'LENS',
          optical_model_id: 'LENS',
          nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] },
        },
      ],
      optical_models: [
        {
          model_id: 'LENS',
          model: {
            model_kind: 'COMPOUND',
            members: [
              { member_id: 'L1', model_id: 'LENS-L1', pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } },
              { member_id: 'STOP', model_id: 'LENS-STOP', pose: { position_mm: [0, 0, 12], quaternion_wxyz: [1, 0, 0, 0] } },
              { member_id: 'L2', model_id: 'LENS-L2', pose: { position_mm: [0, 0, 18], quaternion_wxyz: [1, 0, 0, 0] } },
            ],
          },
        },
        {
          model_id: 'LENS-L1',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', vertex_z_mm: '0', radius_mm: '20', clear_radius_mm: '6' },
              { surface_id: 'S2', vertex_z_mm: '3', radius_mm: '-25', clear_radius_mm: '6' },
            ],
            media: ['N-BK7'],
          },
        },
        {
          model_id: 'LENS-STOP',
          model: {
            model_kind: 'APERTURE_STOP',
            opening_radius_mm: '4.5',
            edge_radius_mm: '6.0',
            plane_z_mm: '0',
          },
        },
        {
          model_id: 'LENS-L2',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', vertex_z_mm: '0', radius_mm: '30', clear_radius_mm: '6' },
              { surface_id: 'S2', vertex_z_mm: '2.5', radius_mm: '-30', clear_radius_mm: '6' },
            ],
            media: ['N-BK7'],
          },
        },
      ],
      model_materials: [{ material_id: 'N-BK7' }],
      observations: [
        { observation_id: 'sensor', pose: { position_mm: [0, 0, 45], quaternion_wxyz: [1, 0, 0, 0] }, aperture: { shape: 'rectangle', half_width_mm: 6, half_height_mm: 4.5 } },
      ],
    }

    // 1. Face extraction matches exact os-optics train naming: LENS/L1-S1, LENS/STOP-stop, etc.
    const faces = extractQualifiedTrainFaces(compoundDoc)
    expect(faces.map(f => f.faceId)).toEqual([
      'LENS/L1-S1',
      'LENS/L1-S2',
      'LENS/STOP-stop',
      'LENS/L2-S1',
      'LENS/L2-S2',
    ])
    expect(faces.filter(f => f.isApertureStop).map(f => f.faceId)).toEqual(['LENS/STOP-stop'])

    // 2. Unambiguous stop & surface aliases normalize cleanly to exact canonical train face IDs
    for (const alias of [
      'LENS/STOP-stop',
      'LENS/STOP',
      'LENS/STOP/stop',
      'LENS-STOP/stop',
      'LENS-STOP',
      'STOP/stop',
      'STOP',
      'STOP-stop',
      'LENS/STOP-STOP',
      'stop',
    ]) {
      expect(resolveStopSurfaceId(alias, compoundDoc)).toBe('LENS/STOP-stop')
    }
    expect(resolveStopSurfaceId('LENS/L1/S1', compoundDoc)).toBe('LENS/L1-S1')
    expect(resolveStopSurfaceId('LENS-L1/S1', compoundDoc)).toBe('LENS/L1-S1')
    expect(resolveStopSurfaceId('L1/S1', compoundDoc)).toBe('LENS/L1-S1')

    // 3. Non-stop multi-surface member or unknown face is NEVER guessed (passes through for Engine STOP_UNKNOWN)
    expect(resolveStopSurfaceId('LENS/L1', compoundDoc)).toBe('LENS/L1')
    expect(resolveStopSurfaceId('LENS/UNKNOWN', compoundDoc)).toBe('LENS/UNKNOWN')

    // 4. Ambiguous stop across two components is NEVER guessed
    const dualStopDoc = {
      ...compoundDoc,
      components: [
        { instance_id: 'LENS_A', optical_model_id: 'LENS', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } },
        { instance_id: 'LENS_B', optical_model_id: 'LENS', nominal_pose: { position_mm: [0, 0, 30], quaternion_wxyz: [1, 0, 0, 0] } },
      ],
    }
    expect(resolveStopSurfaceId('STOP', dualStopDoc)).toBe('STOP')
    expect(resolveStopSurfaceId('stop', dualStopDoc)).toBe('stop')
    expect(resolveStopSurfaceId('LENS_B/STOP', dualStopDoc)).toBe('LENS_B/STOP-stop')

    // 5. normalizeAgentAnalysisRequest lifts stop_surface_id / observation_id from top-level and nested sensor/chromatic
    const taskId = '11111111-1111-4111-8111-111111111111'
    const normalizedSensor = normalizeAgentAnalysisRequest(
      {
        task_id: taskId,
        kind: 'sensor-imaging',
        sensor: {
          observation_id: 'sensor',
          stop_surface_id: 'LENS-STOP/stop',
          spectrum: [{ wavelength_nm: 587.56, weight: 1 }],
          reference_wavelength_nm: 587.56,
          fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }],
          frequencies_cyc_per_mm: [20],
          pupil_samples: [17],
        },
      },
      compoundDoc,
    )
    expect(validateAnalysis(normalizedSensor)).toMatchObject({
      taskId,
      kind: 'sensor-imaging',
      monitor: 'sensor',
      stop: 'LENS/STOP-stop',
    })
    expect((normalizedSensor.sensor as Record<string, unknown>).stop_surface_id).toBeUndefined()
    expect((normalizedSensor.sensor as Record<string, unknown>).observation_id).toBeUndefined()

    // 6. End-to-end tool wiring: inspect_project, inspect_optical_model, and analyze_simulation
    const dir = await makeTempDir()
    const projPath = join(dir, 'compound-stop.json')
    await writeFile(projPath, JSON.stringify(compoundDoc, null, 2), 'utf8')
    const store = new ProjectStore()
    await store.load(projPath)
    const receivedAnalyzeRequests: unknown[] = []
    const tools = createOpticalTools({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-stop' }) },
        analyze: async (req: unknown) => {
          receivedAnalyzeRequests.push(req)
          return {
            analysisId: '22222222-2222-4222-8222-222222222222',
            taskId,
            inputSha256: 'a'.repeat(64),
            data: { positions: [] },
            error: null,
          }
        },
      } as any,
      operations: {
        activeId: () => null,
        cancel: async () => ({ id: '', state: 'cancelling' }),
        current: async () => ({ list: () => [] }),
        run: async (_t: string, fn: () => Promise<unknown>) => fn(),
      } as any,
      interop: {} as any,
      optimization: {} as any,
      getBinding: () => ({ scopeId: 'scope-stop', version: 'v1' }),
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })

    const inspectProject = tools.find(t => t.name === 'inspect_project')!
    const projRes = await inspectProject.execute({})
    expect(projRes.result.success).toBe(true)
    expect((projRes.result.data as any)?.apertureStopFaceIds).toEqual(['LENS/STOP-stop'])
    expect((projRes.result.data as any)?.trainFaceIds).toEqual([
      'LENS/L1-S1',
      'LENS/L1-S2',
      'LENS/STOP-stop',
      'LENS/L2-S1',
      'LENS/L2-S2',
    ])

    const inspectModel = tools.find(t => t.name === 'inspect_optical_model')!
    const stopModelRes = await inspectModel.execute({ modelId: 'LENS-STOP' })
    expect(stopModelRes.result.success).toBe(true)
    expect((stopModelRes.result.data as any)?.qualifiedFaceIds).toEqual(['LENS/STOP-stop'])
    expect((stopModelRes.result.data as any)?.models?.[0]?.apertureStop).toEqual({
      surface_id: 'stop',
      opening_radius_mm: '4.5',
      edge_radius_mm: '6.0',
      plane_z_mm: '0',
    })

    const analyzeTool = tools.find(t => t.name === 'analyze_simulation')!
    const analyzeRes = await analyzeTool.execute({
      taskId,
      kind: 'sensor-imaging',
      monitor: 'sensor',
      stop: 'LENS/STOP',
    })
    expect(analyzeRes.result.success).toBe(true)
    expect(receivedAnalyzeRequests).toHaveLength(1)
    expect(receivedAnalyzeRequests[0]).toMatchObject({
      taskId,
      kind: 'sensor-imaging',
      monitor: 'sensor',
      stop: 'LENS/STOP-stop',
    })
  })

  it('follows same-origin 307/308 redirects in nodeOpenSSLFetch preserving POST body & credentials, strips cross-origin credentials, and enforces redirect limit', async () => {
    const receivedOnTarget: { method: string; auth?: string; apiKey?: string; body: string }[] = []
    const targetServer = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        receivedOnTarget.push({
          method: req.method ?? '',
          auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
          apiKey: typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : undefined,
          body: Buffer.concat(chunks).toString('utf8'),
        })
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write('data: {"choices":[{"delta":{"content":"Cross-origin ok"},"finish_reason":"stop"}]}\n')
        res.end('data: [DONE]\n')
      })
    })
    await new Promise<void>(r => targetServer.listen(0, '127.0.0.1', r))
    const targetPort = (targetServer.address() as { port: number }).port

    const sameOriginReceived: { url: string; method: string; auth?: string; body: string }[] = []
    const primaryServer = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        const url = req.url ?? ''
        if (url === '/v1/chat/completions') {
          res.writeHead(307, { Location: '/hop2/chat/completions' })
          res.end()
          return
        }
        if (url === '/hop2/chat/completions') {
          res.writeHead(308, { Location: '/gateway/chat/completions' })
          res.end()
          return
        }
        if (url === '/gateway/chat/completions') {
          sameOriginReceived.push({
            url,
            method: req.method ?? '',
            auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
            body,
          })
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          res.write('data: {"choices":[{"delta":{"content":"Redirected SSE ok!"},"finish_reason":"stop"}]}\n')
          res.end('data: [DONE]\n')
          return
        }
        if (url === '/cross-origin') {
          res.writeHead(307, { Location: `http://127.0.0.1:${targetPort}/dest` })
          res.end()
          return
        }
        if (url === '/loop') {
          res.writeHead(307, { Location: '/loop' })
          res.end()
          return
        }
        res.writeHead(404)
        res.end()
      })
    })
    await new Promise<void>(r => primaryServer.listen(0, '127.0.0.1', r))
    const primaryPort = (primaryServer.address() as { port: number }).port

    try {
      // 1) Same-origin 307 -> 308 -> 200 SSE through resilient fallback + RimeOpticsLLMBackend
      const resilientFetch = createResilientElectronFetch({
        primaryFetch: async () => { throw new TypeError('net::ERR_CONNECTION_CLOSED') },
        resolveProxy: async () => 'DIRECT',
        originCacheTtlMs: 60_000,
      })
      const backend = new RimeOpticsLLMBackend(resilientFetch, { maxRetries: 0, retryBaseDelayMs: 1 })
      const cfg = backend.bindKind({
        baseUrl: `http://127.0.0.1:${primaryPort}/v1`,
        apiKey: 'secret-token-123',
        model: 'gpt-4o-mini',
        provider: 'openai',
        directMode: true,
      }, 'openai_compatible')
      const outChunks = []
      for await (const ch of backend.streamChat(cfg, [{ role: 'user', content: 'hello redirect' }])) {
        outChunks.push(ch)
      }
      expect(sameOriginReceived).toHaveLength(1)
      expect(sameOriginReceived[0]!.method).toBe('POST')
      expect(sameOriginReceived[0]!.auth).toBe('Bearer secret-token-123')
      expect(JSON.parse(sameOriginReceived[0]!.body).messages[0].content).toBe('hello redirect')
      expect(outChunks.some(c => c.type === 'content_delta' && c.delta === 'Redirected SSE ok!')).toBe(true)
      expect(outChunks.at(-1)?.type).toBe('done')

      // 2) Cross-origin 307 preserves POST body but strips Authorization & x-api-key
      const crossRes = await nodeOpenSSLFetch(
        `http://127.0.0.1:${primaryPort}/cross-origin`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer top-secret',
            'x-api-key': 'anthropic-secret',
          },
          body: '{"ping":1}',
        },
        { kind: 'direct' },
      )
      expect(crossRes.status).toBe(200)
      await crossRes.text()
      expect(receivedOnTarget).toHaveLength(1)
      expect(receivedOnTarget[0]!.method).toBe('POST')
      expect(receivedOnTarget[0]!.body).toBe('{"ping":1}')
      expect(receivedOnTarget[0]!.auth).toBeUndefined()
      expect(receivedOnTarget[0]!.apiKey).toBeUndefined()

      // 3) Infinite redirect loop rejects cleanly after maxRedirects
      await expect(
        nodeOpenSSLFetch(
          `http://127.0.0.1:${primaryPort}/loop`,
          { method: 'POST', body: '{}' },
          { kind: 'direct' },
          { maxRedirects: 3 },
        ),
      ).rejects.toThrow(/Too many redirects/i)
    } finally {
      await new Promise<void>(r => primaryServer.close(() => r()))
      await new Promise<void>(r => targetServer.close(() => r()))
    }
  })

  it('aligns analyze_simulation schema and normalizes throughFocus, focalField, and imageSim requests through real validateAnalysis', () => {
    const taskId = '11111111-1111-4111-8111-111111111111'
    const doc = { schema: 'opensci.project', project_schema_version: '2.0', components: [], optical_models: [], observations: [] }

    // Canonical schema shapes documented in analyze_simulation tool parameters
    expect(
      validateAnalysis(
        normalizeAgentAnalysisRequest(
          {
            taskId,
            kind: 'through-focus-imaging',
            monitor: 'sensor',
            throughFocus: { focus_offsets_mm: [-0.1, 0, 0.1], frequency_cyc_per_mm: 30 },
          },
          doc,
        ),
      ),
    ).toMatchObject({
      kind: 'through-focus-imaging',
      throughFocus: { focus_offsets_mm: [-0.1, 0, 0.1], frequency_cyc_per_mm: 30 },
    })

    expect(
      validateAnalysis(
        normalizeAgentAnalysisRequest(
          {
            taskId,
            kind: 'focal-field',
            focalField: {
              mode: 'uniform',
              wavelength_nm: 532,
              numerical_aperture: 0.75,
              focal_length_mm: 3,
              polarization: 'LINEAR_X',
            },
          },
          doc,
        ),
      ),
    ).toMatchObject({
      kind: 'focal-field',
      focalField: { mode: 'uniform', wavelength_nm: 532, numerical_aperture: 0.75, focal_length_mm: 3, polarization: 'LINEAR_X' },
    })

    expect(
      validateAnalysis(
        normalizeAgentAnalysisRequest(
          {
            taskId,
            kind: 'image-simulate',
            monitor: 'sensor',
            imageSim: {
              preset: 'siemens_star',
              field_width_deg: 10,
              field_height_deg: 10,
              resolution_px: 64,
              pixel_pitch_mm: 0.05,
              launch_grid: 16,
              exposure: 1.0,
            },
          },
          doc,
        ),
      ),
    ).toMatchObject({
      kind: 'image-simulate',
      imageSim: { preset: 'siemens_star', resolution_px: 64 },
    })

    // Legacy camelCase / partial shapes normalize cleanly and pass validateAnalysis
    expect(
      validateAnalysis(
        normalizeAgentAnalysisRequest(
          {
            taskId,
            kind: 'through-focus-imaging',
            monitor: 'sensor',
            throughFocus: { focusOffsetsMm: [-0.1, 0, 0.1] },
          },
          doc,
        ),
      ),
    ).toMatchObject({
      throughFocus: { focus_offsets_mm: [-0.1, 0, 0.1] },
    })

    expect(
      validateAnalysis(
        normalizeAgentAnalysisRequest(
          {
            taskId,
            kind: 'focal-field',
            focalField: { wavelengthNm: 633, numericalAperture: 0.8, focalLengthMm: 4, illumination: 'UNIFORM', polarization: 'CIRCULAR' },
          },
          doc,
        ),
      ),
    ).toMatchObject({
      focalField: { mode: 'uniform', wavelength_nm: 633, numerical_aperture: 0.8, focal_length_mm: 4, polarization: 'CIRCULAR_RIGHT' },
    })

    expect(
      validateAnalysis(
        normalizeAgentAnalysisRequest(
          {
            taskId,
            kind: 'image-simulate',
            monitor: 'sensor',
            imageSim: { chartKind: 'point_grid', sizePx: 96 },
          },
          doc,
        ),
      ),
    ).toMatchObject({
      imageSim: {
        preset: 'point_grid',
        resolution_px: 96,
        field_width_deg: 12,
        field_height_deg: 12,
        pixel_pitch_mm: 0.05,
        launch_grid: 24,
        exposure: 1.0,
      },
    })
  })

  it('refuses symlinked/junctioned .rimeoptics or design-tree ancestors before creating any directory outside the project', async () => {
    const root = await makeTempDir()
    const projDir = join(root, 'project')
    const outsideDir = join(root, 'outside')
    await mkdir(projDir, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    const projPath = join(projDir, 'demo.json')
    await writeFile(
      projPath,
      JSON.stringify({ schema: 'opensci.project', project_schema_version: '2.0', components: [], optical_models: [], observations: [] }, null, 2),
      'utf8',
    )

    // Case 1: .rimeoptics itself is a junction/symlink pointing outside the project
    await symlink(outsideDir, join(projDir, '.rimeoptics'), process.platform === 'win32' ? 'junction' : 'dir')

    const store = new ProjectStore()
    await store.load(projPath)
    const engine = new Engine(process.execPath, '.', true, process.cwd())
    const workspace = new Workspace(store, engine)
    const tree = new DesignTreeService(workspace)

    await expect(tree.status()).rejects.toThrow(/Unsafe task path/i)
    // Nothing must have been created inside the symlink target!
    expect(await readdir(outsideDir)).toEqual([])

    // Case 2: .rimeoptics is real, but .rimeoptics/design-tree is a junction/symlink pointing outside
    await rm(join(projDir, '.rimeoptics'), { recursive: true, force: true })
    await mkdir(join(projDir, '.rimeoptics'), { recursive: true })
    await symlink(outsideDir, join(projDir, '.rimeoptics', 'design-tree'), process.platform === 'win32' ? 'junction' : 'dir')

    await expect(tree.status()).rejects.toThrow(/Unsafe task path/i)
    expect(await readdir(outsideDir)).toEqual([])
  })

  it('keeps real design-tree HEAD unchanged when checkoutToActiveProject fails during replaceFromEngine (e.g. external disk tamper)', async () => {
    const devRuntimeCandidates = [
      process.env.RIMEOPTICS_DEV_RUNTIME ? resolve(process.env.RIMEOPTICS_DEV_RUNTIME) : null,
      resolve(process.cwd(), '.runtime'),
      resolve(process.cwd(), '..', '..', '.runtime'),
    ].filter((p): p is string => Boolean(p))
    const devRuntime = devRuntimeCandidates.find(p =>
      existsSync(join(p, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')),
    )
    if (!devRuntime) return

    const dir = await makeTempDir()
    const projPath = join(dir, 'sensor-imaging.json')
    const baseBytes = await readFile(join(process.cwd(), 'resources/examples/sensor-imaging.json'))
    await writeFile(projPath, baseBytes)

    const store = new ProjectStore()
    await store.load(projPath)
    const engine = new Engine(process.execPath, '.', true, process.cwd(), devRuntime)
    const workspace = new Workspace(store, engine)
    const tree = new DesignTreeService(workspace)

    // Commit baseline node N1
    const st1 = await tree.commitActiveProject({ message: 'Baseline N1', attachLatestRun: false })
    const n1 = st1.head!
    expect(n1).toBeTruthy()

    // Modify active project legitimately and commit N2 (HEAD -> N2)
    const doc2 = JSON.parse(store.snapshot().text)
    doc2.observations[0].pose.position_mm[2] = Number(doc2.observations[0].pose.position_mm[2]) + 0.25
    await store.replaceFromEngine(`${JSON.stringify(doc2, null, 2)}\n`)
    const st2 = await tree.commitActiveProject({ message: 'Shifted sensor N2', attachLatestRun: false })
    const n2 = st2.head!
    expect(n2).toBeTruthy()
    expect(n2).not.toBe(n1)

    // Simulate external disk modification outside the app so replaceFromEngine MUST reject!
    const tamperedDoc = JSON.parse(store.snapshot().text)
    tamperedDoc.observations[0].pose.position_mm[2] = Number(tamperedDoc.observations[0].pose.position_mm[2]) + 5.0
    await writeFile(projPath, `${JSON.stringify(tamperedDoc, null, 2)}\n`, 'utf8')

    await expect(tree.checkoutToActiveProject(n1)).rejects.toThrow(/changed on disk/i)

    // Real design-tree HEAD MUST still point to N2 (never prematurely moved to N1!)
    const stAfterFail = await tree.status()
    expect(stAfterFail.head).toBe(n2)
  }, 60_000)

  it('bundles offline wheelhouse via uv --seed even when active .runtime/venv has no pip installed', async () => {
    const uvCandidates = [
      process.env.RIMEOPTICS_UV_EXE ? resolve(process.env.RIMEOPTICS_UV_EXE) : null,
      resolve(process.cwd(), 'resources', 'tools', process.platform === 'win32' ? 'uv.exe' : 'uv'),
      resolve(process.cwd(), '..', '..', 'resources', 'tools', process.platform === 'win32' ? 'uv.exe' : 'uv'),
    ].filter((p): p is string => Boolean(p))
    const uvExe = uvCandidates.find(p => existsSync(p))
    const devRuntimeCandidates = [
      process.env.RIMEOPTICS_DEV_RUNTIME ? resolve(process.env.RIMEOPTICS_DEV_RUNTIME) : null,
      resolve(process.cwd(), '.runtime'),
      resolve(process.cwd(), '..', '..', '.runtime'),
    ].filter((p): p is string => Boolean(p))
    const devRuntime = devRuntimeCandidates.find(p =>
      existsSync(join(p, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')),
    )
    if (!uvExe || !devRuntime) return

    const pyExe = join(devRuntime, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    // Confirm the real .runtime/venv created by Engine.setup has no pip module (or test works regardless)
    const dir = await makeTempDir()
    const findLinksDir = join(dir, 'local-wheels')
    const outBundleDir = join(dir, 'offline-out')
    await mkdir(findLinksDir, { recursive: true })

    // Create a valid minimal pure-Python wheel + SHA-256 lockfile using Python's stdlib zipfile (no network needed!)
    const wheelPath = join(findLinksDir, 'rime_dummy_pkg-0.1.0-py3-none-any.whl')
    const mkWheel = spawnSync(
      pyExe,
      [
        '-I',
        '-c',
        `import zipfile, hashlib, pathlib
p = pathlib.Path(${JSON.stringify(wheelPath)})
with zipfile.ZipFile(p, 'w') as zf:
    zf.writestr('rime_dummy_pkg/__init__.py', 'VALUE = 1\\n')
    zf.writestr('rime_dummy_pkg-0.1.0.dist-info/METADATA', 'Metadata-Version: 2.1\\nName: rime-dummy-pkg\\nVersion: 0.1.0\\n')
    zf.writestr('rime_dummy_pkg-0.1.0.dist-info/WHEEL', 'Wheel-Version: 1.0\\nGenerator: test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
    zf.writestr('rime_dummy_pkg-0.1.0.dist-info/RECORD', '')
print(hashlib.sha256(p.read_bytes()).hexdigest())`,
      ],
      { encoding: 'utf8' },
    )
    expect(mkWheel.status).toBe(0)
    const whlHash = mkWheel.stdout.trim()
    expect(whlHash).toMatch(/^[a-f0-9]{64}$/)

    const miniLock = join(dir, 'mini.lock')
    await writeFile(miniLock, `rime-dummy-pkg==0.1.0 --hash=sha256:${whlHash}\n`, 'utf8')

    // Run scripts/bundle-offline-runtime.mjs against devRuntime (which does not require pip in devRuntime/venv!)
    const res = spawnSync(
      process.execPath,
      [resolve(process.cwd(), 'scripts', 'bundle-offline-runtime.mjs')],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          RIMEOPTICS_DEV_RUNTIME: devRuntime,
          RIMEOPTICS_UV_EXE: uvExe,
          RIMEOPTICS_LOCK_PATH: miniLock,
          RIMEOPTICS_OFFLINE_OUT: outBundleDir,
          RIMEOPTICS_WHEEL_FIND_LINKS: findLinksDir,
        },
      },
    )
    expect(res.status, res.stderr || res.stdout).toBe(0)
    const bundledWheels = (await readdir(join(outBundleDir, 'wheelhouse'))).filter(f => f.endsWith('.whl'))
    expect(bundledWheels).toEqual(['rime_dummy_pkg-0.1.0-py3-none-any.whl'])
    const manifest = JSON.parse(await readFile(join(outBundleDir, 'offline-bundle-manifest.json'), 'utf8'))
    expect(manifest.schema).toBe('rimeoptics.offline_runtime_bundle')
    expect(manifest.hasWheelhouse).toBe(true)
    expect(manifest.hasCatalog).toBe(true)
    expect((await readdir(join(outBundleDir, 'catalog', 'releases'))).length).toBeGreaterThan(0)
  }, 60_000)

  it('refuses to publish a Full-Offline bundle when devRuntime has only completed Engine.setup without initializing catalog', async () => {
    const uvCandidates = [
      process.env.RIMEOPTICS_UV_EXE ? resolve(process.env.RIMEOPTICS_UV_EXE) : null,
      resolve(process.cwd(), 'resources', 'tools', process.platform === 'win32' ? 'uv.exe' : 'uv'),
      resolve(process.cwd(), '..', '..', 'resources', 'tools', process.platform === 'win32' ? 'uv.exe' : 'uv'),
    ].filter((p): p is string => Boolean(p))
    const uvExe = uvCandidates.find(p => existsSync(p))
    const devRuntimeCandidates = [
      process.env.RIMEOPTICS_DEV_RUNTIME ? resolve(process.env.RIMEOPTICS_DEV_RUNTIME) : null,
      resolve(process.cwd(), '.runtime'),
      resolve(process.cwd(), '..', '..', '.runtime'),
    ].filter((p): p is string => Boolean(p))
    const realRuntime = devRuntimeCandidates.find(p =>
      existsSync(join(p, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')),
    )
    if (!uvExe || !realRuntime) return

    // Simulate a clean Engine.setup()-only runtime directory: reuse venv & python via temp dir WITHOUT any catalog/releases
    const dir = await makeTempDir()
    const cleanRuntime = join(dir, 'setup-only-runtime')
    const outBundleDir = join(dir, 'offline-out')
    await mkdir(cleanRuntime, { recursive: true })
    const { symlink } = await import('node:fs/promises')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(join(realRuntime, 'venv'), join(cleanRuntime, 'venv'), linkType)
    if (existsSync(join(realRuntime, 'python'))) {
      await symlink(join(realRuntime, 'python'), join(cleanRuntime, 'python'), linkType)
    }

    const res = spawnSync(
      process.execPath,
      [resolve(process.cwd(), 'scripts', 'bundle-offline-runtime.mjs')],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          RIMEOPTICS_DEV_RUNTIME: cleanRuntime,
          RIMEOPTICS_UV_EXE: uvExe,
          RIMEOPTICS_OFFLINE_OUT: outBundleDir,
          RIMEOPTICS_NO_CATALOG_SYNC: '1',
        },
      },
    )
    expect(res.status).not.toBe(0)
    expect(`${res.stderr}\n${res.stdout}`).toMatch(/Refusing to publish Full-Offline runtime bundle without a verified official catalog/i)
    expect(existsSync(join(outBundleDir, 'offline-bundle-manifest.json'))).toBe(false)
  }, 30_000)

  it('emits live mid-run state snapshots on run_started, message_end, and tool_result so tool statuses and results remain visible during multi-tool runs', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'live-stream.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )
    const store = new ProjectStore()
    await store.load(projPath)

    let turn = 0
    const emittedPackets: any[] = []
    const svc = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-live-ui' }) },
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
      cipher: noopCipher,
      fetchImpl: async () => {
        turn++
        const encoder = new TextEncoder()
        const body = turn <= 2
          ? [
              `data: {"choices":[{"delta":{"content":"步骤 ${turn} 检查项目。"}}]}\n`,
              `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"live_call_${turn}","type":"function","function":{"name":"inspect_project","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n`,
              'data: [DONE]\n',
            ].join('')
          : [
              'data: {"choices":[{"delta":{"content":"全部检查完成。"},"finish_reason":"stop"}]}\n',
              'data: [DONE]\n',
            ].join('')
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode(body))
              c.close()
            },
          }),
          { status: 200 },
        )
      },
      llmBackendOptions: { maxRetries: 0, retryBaseDelayMs: 1 },
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: p => emittedPackets.push(p),
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })

    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })
    emittedPackets.length = 0

    const finalView = (await svc.handle({ kind: 'send', message: '连续检查两次项目' })) as any
    expect(finalView.state).toBe('settled')

    // Must have emitted live running-state snapshots mid-run carrying user message, assistant tool calls, and tool_result items!
    const runningStates = emittedPackets.filter(p => p.kind === 'state' && p.view?.state === 'running')
    expect(runningStates.length).toBeGreaterThanOrEqual(4)
    expect(
      runningStates.some(
        p =>
          p.view.items.some((i: any) => i.kind === 'tool_result' && i.toolName === 'inspect_project' && i.success === true),
      ),
    ).toBe(true)
    expect(finalView.items.filter((i: any) => i.kind === 'tool_result')).toHaveLength(2)
    svc.dispose()
  })

  it('aborts cleanly during async session rotation in auto-recovery and never sends a follow-up model request or executes tools', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'abort-rotation.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )
    const store = new ProjectStore()
    await store.load(projPath)

    let fetchCalls = 0
    const svc = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-abort-rot' }) },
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
      cipher: noopCipher,
      fetchImpl: async () => {
        fetchCalls++
        const encoder = new TextEncoder()
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"准备续接"}}]}\n'))
              c.error(new Error('net::ERR_CONNECTION_CLOSED'))
            },
          }),
          { status: 200 },
        )
      },
      llmBackendOptions: { maxRetries: 0, retryBaseDelayMs: 1 },
      maxMidStreamRecoveries: 2,
      midStreamRecoveryDelayMs: 1,
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })

    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })

    // Intercept closeUnfinishedSessionAndRotate so we deterministically pause inside session rotation,
    // call abort() while blocked, and then release the rotation barrier.
    let rotationEntered!: () => void
    const enteredPromise = new Promise<void>(r => { rotationEntered = r })
    let releaseRotation!: () => void
    const releasePromise = new Promise<void>(r => { releaseRotation = r })

    const origRotate = (svc as any).closeUnfinishedSessionAndRotate.bind(svc)
    ;(svc as any).closeUnfinishedSessionAndRotate = async (...args: any[]) => {
      rotationEntered()
      await releasePromise
      return origRotate(...args)
    }

    const runPromise = svc.handle({ kind: 'send', message: '分析光路' })
    await enteredPromise
    // User clicks Stop during async session rotation!
    await svc.handle({ kind: 'abort' })
    releaseRotation()

    const finalView = (await runPromise) as any
    expect(fetchCalls).toBe(1)
    expect(finalView.state).not.toBe('running')
    svc.dispose()
  })

  it('does not infer default scope="all" for COMPOUND sub-models (including two members sharing one sub-model inside a single component)', () => {
    const doc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        { instance_id: 'LENS', optical_model_id: 'M_COMPOUND', nominal_pose: { position_mm: [0, 0, 0] } },
      ],
      optical_models: [
        {
          model_id: 'M_COMPOUND',
          model: {
            model_kind: 'COMPOUND',
            members: [
              { member_id: 'A', model_id: 'M_SUB', pose: { position_mm: [0, 0, 0] } },
              { member_id: 'B', model_id: 'M_SUB', pose: { position_mm: [0, 0, 10] } },
              { member_id: 'C', model_id: 'M_SINGLE_CHILD', pose: { position_mm: [0, 0, 20] } },
            ],
          },
        },
        {
          model_id: 'M_SUB',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', radius_mm: '40', vertex_z_mm: '0', clear_radius_mm: '10' },
              { surface_id: 'S2', radius_mm: '-40', vertex_z_mm: '4', clear_radius_mm: '10' },
            ],
            media: ['N-BK7'],
          },
        },
        {
          model_id: 'M_SINGLE_CHILD',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', radius_mm: '50', vertex_z_mm: '0', clear_radius_mm: '10' },
              { surface_id: 'S2', radius_mm: '-50', vertex_z_mm: '4', clear_radius_mm: '10' },
            ],
            media: ['N-BK7'],
          },
        },
      ],
      model_materials: [{ material_id: 'N-BK7', dispersion: { kind: 'SELLMEIER', b: ['1', '0', '0'], c_um2: ['0.01', '0', '0'] } }],
    }
    const text = JSON.stringify(doc)

    // Two members A & B inside LENS share M_SUB: omitting scope MUST NOT auto-fill scope="all"
    const normSharedChild = normalizeAgentModelEdit({
      edit: { kind: 'surface', instanceId: 'LENS', modelId: 'M_SUB', surfaceId: 'S1', field: 'radius_mm', value: '35' },
    }, doc)
    expect(normSharedChild.scope).toBeUndefined()
    expect(() => planModelEdit(text, normSharedChild)).toThrow(/missing \[scope\]/)

    // Even a single-member COMPOUND sub-model retains explicit scope requirement
    const normSingleChild = normalizeAgentModelEdit({
      edit: { kind: 'surface', instanceId: 'LENS', modelId: 'M_SINGLE_CHILD', surfaceId: 'S1', field: 'radius_mm', value: '45' },
    }, doc)
    expect(normSingleChild.scope).toBeUndefined()
    expect(() => planModelEdit(text, normSingleChild)).toThrow(/missing \[scope\]/)

    // Explicit scope="all" on COMPOUND sub-model continues to succeed
    const normExplicit = normalizeAgentModelEdit({
      edit: { kind: 'surface', instanceId: 'LENS', modelId: 'M_SUB', surfaceId: 'S1', field: 'radius_mm', value: '35', scope: 'all' },
    }, doc)
    expect(normExplicit.scope).toBe('all')
    expect(() => planModelEdit(text, normExplicit)).not.toThrow()
  })

  it('preserves exact undo/redo history and project bytes when real design-tree HEAD advancement fails during checkoutToActiveProject', async () => {
    const devRuntimeCandidates = [
      process.env.RIMEOPTICS_DEV_RUNTIME ? resolve(process.env.RIMEOPTICS_DEV_RUNTIME) : null,
      resolve(process.cwd(), '.runtime'),
      resolve(process.cwd(), '..', '..', '.runtime'),
    ].filter((p): p is string => Boolean(p))
    const devRuntime = devRuntimeCandidates.find(p =>
      existsSync(join(p, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')),
    )
    if (!devRuntime) return

    const dir = await makeTempDir()
    const projPath = join(dir, 'design-tree-rollback-undo.json')
    const baseText = await readFile(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8')
    await writeFile(projPath, baseText, 'utf8')

    const store = new ProjectStore()
    await store.load(projPath)
    const engine = new Engine(process.execPath, '.', true, process.cwd(), devRuntime)
    const workspace = new Workspace(store, engine)
    const tree = new DesignTreeService(workspace)

    // State A (baseline) -> commit design-tree node N1
    const textA = store.snapshot().text
    const st1 = await tree.commitActiveProject({ message: 'Node A', attachLatestRun: false })
    const n1 = st1.head!

    // State B -> commit design-tree node N2
    const docB = JSON.parse(textA)
    docB.observations[0].pose.position_mm[2] = Number(docB.observations[0].pose.position_mm[2]) + 0.25
    const textB = `${JSON.stringify(docB, null, 2)}\n`
    await store.replaceFromEngine(textB)
    const st2 = await tree.commitActiveProject({ message: 'Node B', attachLatestRun: false })
    const n2 = st2.head!

    // State C -> then undo back to B so undo=[A], current=B, redo=[C]
    const docC = JSON.parse(textA)
    docC.observations[0].pose.position_mm[2] = Number(docC.observations[0].pose.position_mm[2]) + 0.75
    const textC = `${JSON.stringify(docC, null, 2)}\n`
    await store.replaceFromEngine(textC)
    await store.travel('undo')
    expect(store.snapshot().text).toBe(textB)
    expect(store.snapshot().canUndo).toBe(true)
    expect(store.snapshot().canRedo).toBe(true)

    // Fail ONLY the Phase-3 real treeDir checkout call (after isolated pre-flight checkout + project check + store commit succeed)
    const origRunNodeCli = (tree as any).runNodeCli.bind(tree)
    let checkoutCalls = 0
    ;(tree as any).runNodeCli = async (cwd: string, args: string[], progress?: any, signal?: any) => {
      if (args[0] === 'checkout') {
        checkoutCalls++
        if (checkoutCalls === 2) {
          throw new Error('Simulated real HEAD advancement failure')
        }
      }
      return origRunNodeCli(cwd, args, progress, signal)
    }

    await expect(tree.checkoutToActiveProject(n1)).rejects.toThrow('Simulated real HEAD advancement failure')

    // Active project bytes AND undo/redo stacks MUST be restored exactly as before checkout!
    expect(store.snapshot().text).toBe(textB)
    expect(await readFile(projPath, 'utf8')).toBe(textB)
    expect(store.snapshot().canUndo).toBe(true)
    expect(store.snapshot().canRedo).toBe(true)

    // Ctrl+Z MUST undo to A (never replay failed candidate N1), and redo MUST still reach C!
    const undone = await store.travel('undo')
    expect(undone.text).toBe(textA)
    const redone1 = await store.travel('redo')
    expect(redone1.text).toBe(textB)
    const redone2 = await store.travel('redo')
    expect(redone2.text).toBe(textC)

    // Real design-tree HEAD remains at N2
    ;(tree as any).runNodeCli = origRunNodeCli
    const stAfter = await tree.status()
    expect(stAfter.head).toBe(n2)
  }, 60_000)

  it('resolves unique optical skill page aliases cleanly without guessing ambiguous pages and normalizes LLM sensor/chromatic requests', () => {
    const known = [
      'SKILL.md',
      'guides/delivery/imaging.md',
      'tools/image.md',
      'tools/mtf.md',
      'tools/compare.md',
      'tools/present/compare.md',
      'tools/dfx.md',
    ]
    expect(resolveUniqueSkillPageAlias('tools/imaging.md', known)).toBe('guides/delivery/imaging.md')
    expect(resolveUniqueSkillPageAlias('dfx', known)).toBe('tools/dfx.md')
    // Ambiguous basename compare.md MUST NOT guess
    expect(resolveUniqueSkillPageAlias('compare.md', known)).toBeNull()
    expect(suggestSkillPages('compare.md', known)).toEqual(['tools/compare.md', 'tools/present/compare.md'])

    // Shorthand sensor settings from LLM (missing azimuth_deg, numeric spectrum, scalar pupil_samples, extra field label)
    const normSensor = normalizeAgentAnalysisRequest({
      taskId: '11111111-1111-4111-8111-111111111111',
      kind: 'sensor-imaging',
      sensor: {
        monitor: 'sensor',
        spectrum: [486.1, 587.6, 656.3],
        fields: [
          { field_id: 'on_axis', angle_deg: 0, label: 'center' },
          { id: 'edge', angle: 12 },
        ],
        frequencies: [10, 30, 60],
        pupil_samples: 33,
      },
    }, null)
    const validatedSensor = validateAnalysis(normSensor)
    expect(validatedSensor.kind).toBe('sensor-imaging')
    expect(validatedSensor.monitor).toBe('sensor')
    expect(validatedSensor.sensor?.reference_wavelength_nm).toBe(587.6)
    expect(validatedSensor.sensor?.fields).toEqual([
      { field_id: 'on_axis', angle_deg: 0, azimuth_deg: 0 },
      { field_id: 'edge', angle_deg: 12, azimuth_deg: 0 },
    ])

    // Genuinely invalid top-level key in sensor gives diagnostic message naming the offending key
    expect(() =>
      validateAnalysis({
        taskId: '11111111-1111-4111-8111-111111111111',
        kind: 'sensor-imaging',
        monitor: 'sensor',
        sensor: {
          bogus_key: true,
          spectrum: [{ wavelength_nm: 587.6, weight: 1 }],
          reference_wavelength_nm: 587.6,
          fields: [{ field_id: 'f0', angle_deg: 0, azimuth_deg: 0 }],
          frequencies_cyc_per_mm: [10],
          pupil_samples: [33],
        },
      }),
    ).toThrow(/Invalid sensor settings\. Unexpected key\(s\) in sensor: \[bogus_key\]/)
  })

  it('retries empty or reasoning-only max_tokens LLM turns after tool calls instead of silently stopping, and surfaces an explicit error + resume banner if exhausted', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'empty-turn.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )
    const store = new ProjectStore()
    await store.load(projPath)

    // Case 1: Turn 1 calls inspect_project, Turn 2 returns reasoning-only max_tokens empty output,
    // backend automatically retries and Turn 2b returns the final summary!
    let callNum = 0
    const svc1 = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-empty-retry' }) },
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
      providerConfigPath: join(dir, 'providers1.json'),
      cipher: noopCipher,
      fetchImpl: async () => {
        callNum++
        const encoder = new TextEncoder()
        let sse = ''
        if (callNum === 1) {
          sse = [
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_empty_1","type":"function","function":{"name":"inspect_project","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n',
            'data: [DONE]\n',
          ].join('')
        } else if (callNum === 2) {
          // Reasoning-only turn that hits max_tokens with zero visible content and zero tool calls
          sse = [
            'data: {"choices":[{"delta":{"reasoning_content":"思考中..."}}]}\n',
            'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n',
            'data: [DONE]\n',
          ].join('')
        } else {
          sse = [
            'data: {"choices":[{"delta":{"content":"检查完成，当前项目包含 1 个组件 L1。"},"finish_reason":"stop"}]}\n',
            'data: [DONE]\n',
          ].join('')
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode(sse))
              c.close()
            },
          }),
          { status: 200 },
        )
      },
      llmBackendOptions: { maxRetries: 2, retryBaseDelayMs: 1 },
      maxMidStreamRecoveries: 0,
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })

    await svc1.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })
    const view1 = (await svc1.handle({ kind: 'send', message: '检查项目并总结' })) as any
    expect(callNum).toBe(3)
    expect(view1.state).toBe('settled')
    expect(view1.items.some((i: any) => i.kind === 'assistant' && i.content.includes('检查完成'))).toBe(true)
    svc1.dispose()

    // Case 2: If gateway keeps returning empty responses after tool execution and exhausts retries,
    // Agent MUST NOT silently finish with no notice — it must emit an explicit error note and expose resumableRunId!
    let callNum2 = 0
    const svc2 = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-empty-exhaust' }) },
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
      providerConfigPath: join(dir, 'providers2.json'),
      cipher: noopCipher,
      fetchImpl: async () => {
        callNum2++
        const encoder = new TextEncoder()
        const sse = callNum2 === 1
          ? [
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_empty_2","type":"function","function":{"name":"inspect_project","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n',
              'data: [DONE]\n',
            ].join('')
          : [
              'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n',
              'data: [DONE]\n',
            ].join('')
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode(sse))
              c.close()
            },
          }),
          { status: 200 },
        )
      },
      llmBackendOptions: { maxRetries: 1, retryBaseDelayMs: 1 },
      maxMidStreamRecoveries: 0,
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await svc2.handle({
      kind: 'setProvider',
      config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
    })
    const view2 = (await svc2.handle({ kind: 'send', message: '检查项目并总结' })) as any
    expect(view2.resumableRunId).toBeTruthy()
    expect(view2.items.some((i: any) => i.kind === 'system_note' && i.tone === 'error' && /empty response/i.test(i.text))).toBe(true)
    svc2.dispose()
  })

  it('supports 1M context window, automatic provider context_overflow compaction & reload, on-demand compact, read_context_artifact, and OpenAI max_tokens fallback', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'ctx-1m.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )
    const store = new ProjectStore()
    await store.load(projPath)

    // 1. Verify default 1M context & 32K maxOutputTokens for cloud providers and provider overflow detection
    expect(isProviderContextOverflowError(400, '{"error":{"code":"context_length_exceeded"}}')).toBe(true)
    expect(isProviderContextOverflowError(413, 'Request too large')).toBe(true)
    expect(isProviderContextOverflowError(400, '{"error":{"message":"max_tokens must be <= 8192"}}')).toBe(false)

    const seenRequestBodies: any[] = []
    let turnCall = 0
    const svc = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-1m-ctx' }) },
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
      providerConfigPath: join(dir, 'providers-1m.json'),
      cipher: noopCipher,
      fetchImpl: async (_url, init) => {
        turnCall++
        const parsedBody = JSON.parse(String(init?.body ?? '{}'))
        seenRequestBodies.push(parsedBody)
        const encoder = new TextEncoder()

        // Turn 1: simulate an OpenAI-compatible gateway rejecting max_tokens=32768 -> MUST auto-retry once without max_tokens!
        if (turnCall === 1) {
          return new Response(
            JSON.stringify({ error: { message: 'Invalid max_tokens: exceeds model limit' } }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          )
        }
        if (turnCall === 2) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"第一轮分析完成，EFL=50mm，F/2.8。"},"finish_reason":"stop"}]}\ndata: [DONE]\n'))
                c.close()
              },
            }),
            { status: 200 },
          )
        }
        // Turn 2: simulate provider HTTP 400 context_length_exceeded -> MUST trigger rimeagent forceCompact & retry with compacted summary!
        if (turnCall === 3) {
          return new Response(
            JSON.stringify({ error: { code: 'context_length_exceeded', message: 'This model maximum context length exceeded' } }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          )
        }
        // Retry after compaction -> verify compacted summary system message is loaded, then invoke read_context_artifact(mode="list")!
        if (turnCall === 4) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(encoder.encode(
                  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"read_art_1","type":"function","function":{"name":"read_context_artifact","arguments":"{\\"mode\\":\\"list\\"}"}}]},"finish_reason":"tool_calls"}]}\ndata: [DONE]\n',
                ))
                c.close()
              },
            }),
            { status: 200 },
          )
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"已从压缩摘要与会话产物恢复上下文并完成最终交付。"},"finish_reason":"stop"}]}\ndata: [DONE]\n'))
              c.close()
            },
          }),
          { status: 200 },
        )
      },
      llmBackendOptions: { maxRetries: 0, retryBaseDelayMs: 1 },
      maxMidStreamRecoveries: 0,
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })

    const initialState = await svc.getState()
    expect(initialState.provider.profiles.openai_compatible.contextTokens).toBe(1_000_000)
    expect(initialState.provider.profiles.openai_compatible.maxOutputTokens).toBe(32_768)
    expect(initialState.contextStatus?.contextTokens).toBe(1_000_000)

    await svc.handle({
      kind: 'setProvider',
      config: {
        provider: 'openai_compatible',
        baseUrl: 'https://api.example.com/v1',
        model: 'frontier-1m',
        apiKey: 'sk-test-1m',
        contextTokens: 1_000_000,
        maxOutputTokens: 32_768,
      },
    })

    // Turn 1: max_tokens fallback succeeds cleanly
    const v1 = (await svc.handle({ kind: 'send', message: '设计一款 EFL=50mm F/2.8 镜头' })) as any
    expect(v1.state).toBe('settled')
    expect(seenRequestBodies[0].max_tokens).toBe(32_768)
    expect(seenRequestBodies[1].max_tokens).toBeUndefined()

    // Turn 2: provider context_length_exceeded triggers automatic compaction + retry + read_context_artifact!
    const v2 = (await svc.handle({ kind: 'send', message: '基于上一轮继续优化并交付' })) as any
    expect(v2.state).toBe('settled')
    expect(v2.contextStatus.compactionCount).toBeGreaterThanOrEqual(1)
    expect(v2.contextStatus.compactedEntryCount).toBeGreaterThanOrEqual(2)
    // Request 4 (after compaction) MUST include the loaded historical conversation summary in the system prompt!
    const compactedReqSystem = String(seenRequestBodies[3]?.messages?.[0]?.content ?? '')
    expect(compactedReqSystem).toContain('Historical conversation summary')
    expect(compactedReqSystem).toContain('EFL=50mm')
    // read_context_artifact succeeded and returned compaction info
    expect(v2.items.some((i: any) => i.kind === 'tool_result' && i.toolName === 'read_context_artifact' && i.success === true)).toBe(true)

    // 3. On-demand manual compact request also works and buildContinuationSeedFromEntries preserves carriedSummary without re-expanding compacted entries
    const v3 = (await svc.handle({ kind: 'compact' })) as any
    expect(v3.contextStatus.compactionCount).toBeGreaterThanOrEqual(1)

    const stores = await (svc as any).activeStores()
    const snap = await stores.sessionStore.load(v3.sessionId)
    const seed = buildContinuationSeedFromEntries(snap.entries, 'zh-CN', { forResumeFallback: true })
    expect(seed.carriedSummary).toBeTruthy()
    expect(seed.carriedSummary).toContain('EFL=50mm')
    svc.dispose()
  })

  it('validates and compiles multi-variable & imaging multi-objective CustomOptimizeConfig (including target-free paraxial/solids/mtf & aspheres)', () => {
    const sampleDoc = {
      schema: 'opensci.project',
      schema_version: '2.0',
      components: [
        { instance_id: 'L1', optical_model_id: 'M1', nominal_pose: { position_mm: [0, 0, 10], quaternion_wxyz: [1, 0, 0, 0] } },
      ],
      optical_models: [
        {
          model_id: 'M1',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', vertex_z_mm: 0, radius_mm: 50, clear_radius_mm: 10, aspheric_coefficients: [0] },
              { surface_id: 'S2', vertex_z_mm: 5, radius_mm: -50, clear_radius_mm: 10 },
            ],
            media: ['N-BK7'],
          },
        },
      ],
      observations: [{ observation_id: 'IMG', pose: { position_mm: [0, 0, 60], quaternion_wxyz: [1, 0, 0, 0] } }],
      targets: [],
    }
    const disc = discoverProjectTunableParameters(sampleDoc)
    expect(disc.hasTargets).toBe(false)
    expect(disc.lensComponents).toEqual(['L1'])
    expect(disc.candidates.length).toBeGreaterThanOrEqual(2)

    const validCfg = validateCustomOptimizeConfig({
      method: 'slsqp',
      maxEvaluations: 45,
      rayLoss: 'report',
      variables: [
        { ...disc.candidates[0]!, enabled: true },
        {
          name: 'A4_L1_S1',
          label: 'L1 S1 A4',
          unit: '1',
          kind: 'surface_asphere',
          enabled: true,
          min: -1e-4,
          max: 1e-4,
          nominal: 0,
          scale: 1e-5,
          modelId: 'M1',
          surfaceIndex: 0,
          asphereIndex: 0,
        },
      ],
      objectives: [
        {
          name: 'efl_goal',
          source: { paraxial: { components: ['L1'], wavelength_nm: 587.56, quantity: 'efl_mm' } },
          goal: 50,
          scale: 2,
          weight: 1,
        },
      ],
      constraints: [
        {
          name: 'min_thick',
          source: { solids: { quantity: 'min_thickness_mm', component: 'L1' } },
          minimum: 1.5,
          scale: 0.5,
        },
        {
          name: 'mtf_floor',
          source: { mtf: { observation: 'IMG', frequency_cyc_per_mm: 30, direction: 'tangential' } },
          minimum: 0.35,
          scale: 0.1,
        },
      ],
    })
    const compiled = compileCustomOptimizeSpec(validCfg, sampleDoc, 'input.json') as any
    expect(compiled.schema).toBe('os-optics-kit.optimize-spec')
    expect(compiled.ray_loss).toBe('report')
    expect(compiled.imaging).toEqual({ launch_grid: 24, include_psf_map: false })
    expect(compiled.variables[1].ops[0].path).toBe('/surfaces/0/aspheric_coefficients/0')
    expect(compiled.objectives[0].source.paraxial.quantity).toBe('efl_mm')
    expect(compiled.constraints).toHaveLength(2)

    // MTF in objectives MUST be refused cleanly
    expect(() =>
      validateCustomOptimizeConfig({
        method: 'slsqp',
        maxEvaluations: 20,
        variables: [{ ...disc.candidates[0]!, enabled: true }],
        objectives: [
          {
            name: 'bad_mtf_obj',
            source: { mtf: { observation: 'IMG', frequency_cyc_per_mm: 30 } },
            goal: 0.5,
            scale: 0.1,
          },
        ],
      }),
    ).toThrow(/constraints only/i)

    // trf with non-sum_squares MUST be refused
    expect(() =>
      validateCustomOptimizeConfig({
        method: 'trf',
        aggregation: 'max_abs',
        maxEvaluations: 20,
        variables: [{ ...disc.candidates[0]!, enabled: true }],
        objectives: [
          {
            name: 'efl_goal',
            source: { paraxial: { components: ['L1'], wavelength_nm: 587.56, quantity: 'efl_mm' } },
            goal: 50,
            scale: 2,
          },
        ],
      }),
    ).toThrow(/sum_squares/i)
  })

  it('end-to-end real .runtime: search_glass_catalog, target-free paraxial/solids run_kit_optimization + adoption, and export_design_deliverable', async () => {
    const devRuntime = [
      resolve(process.cwd(), '.runtime'),
      resolve(process.cwd(), '..', '..', '.runtime'),
    ].find(candidate => existsSync(join(candidate, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')))
    if (!devRuntime) return

    const dir = await makeTempDir()
    const engine = new Engine(process.execPath, '.', true, process.cwd(), devRuntime)
    const store = new ProjectStore()
    const workspace = new Workspace(store, engine)
    const interop = new Interop(engine)
    const engineering = new EngineeringSuiteService(workspace)
    const optimization = new Optimization(workspace)
    const operations = new OperationHistory(store, engine)

    const tools = createOpticalTools({
      workspace,
      operations,
      interop,
      optimization,
      engineering,
      getBinding: () => store.loaded && store.path ? { scopeId: store.path, version: 'v1' } : undefined,
      isAutoApproveEnabled: () => true,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })
    const tool = (name: string) => tools.find(t => t.name === name)!

    // 1. search_glass_catalog: finds N-BK7 with real nd/vd & verbatim modelMaterial
    const glassRes = await tool('search_glass_catalog').execute({
      query: 'N-BK7',
      manufacturer: 'SCHOTT',
      ndMin: 1.51,
      ndMax: 1.525,
      vdMin: 60,
      vdMax: 68,
      atNm: 587.5618,
      thicknessMm: 10,
      includeModelMaterial: true,
      limit: 3,
    })
    expect(glassRes.result.success).toBe(true)
    const gData = glassRes.result.data as any
    expect(gData.totalMatched).toBeGreaterThanOrEqual(1)
    const nbk7 = gData.materials.find((m: any) => m.materialId === 'N-BK7')
    expect(nbk7).toBeTruthy()
    expect(nbk7.nd).toBeGreaterThan(1.515)
    expect(nbk7.nd).toBeLessThan(1.519)
    expect(nbk7.vd).toBeGreaterThan(63)
    expect(nbk7.vd).toBeLessThan(65.5)
    expect(nbk7.atWavelength?.n).toBeGreaterThan(1.51)
    expect(nbk7.modelMaterial?.material_id).toBe('N-BK7')
    expect(nbk7.modelMaterial?.dispersion?.kind).toBe('SELLMEIER')

    // Load the real target-free imaging lens fixture (resources/examples/sensor-imaging.json)
    const projPath = join(dir, 'sensor-imaging-e2e.json')
    const baseFixtureText = await readFile(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8')
    await writeFile(projPath, baseFixtureText, 'utf8')
    await store.load(projPath)

    // 2. run_kit_optimization(list_variables) + multi-variable target-free paraxial EFL + solids min_thickness optimization + adoption
    const listRes = await tool('run_kit_optimization').execute({ action: 'list_variables' })
    expect(listRes.result.success).toBe(true)
    const listed = listRes.result.data as any
    expect(listed.hasTargets).toBe(false)
    expect(listed.lensComponents).toContain('DOUBLET')
    const radiusVars = listed.candidates.filter((c: any) => c.kind === 'surface_radius')
    expect(radiusVars.length).toBeGreaterThanOrEqual(2)
    const v0 = radiusVars[0]
    const v1 = radiusVars[1]
    const beforeDoc = JSON.parse(store.snapshot().text)
    const origR0 = Number(
      beforeDoc.optical_models.find((m: any) => m.model_id === v0.modelId).model.surfaces[v0.surfaceIndex].radius_mm,
    )

    const optRes = await tool('run_kit_optimization').execute({
      action: 'run_generic',
      method: 'slsqp',
      maxEvaluations: 35,
      variables: [
        { name: v0.name, min: v0.min, max: v0.max, scale: v0.scale },
        { name: v1.name, min: v1.min, max: v1.max, scale: v1.scale },
      ],
      objectives: [
        {
          name: 'target_efl',
          source: { paraxial: { components: ['DOUBLET'], wavelength_nm: 587.56, quantity: 'efl_mm' } },
          goal: 38,
          scale: 1,
        },
      ],
      constraints: [
        {
          name: 'edge_thick_ok',
          source: { solids: { quantity: 'min_thickness_mm', component: 'DOUBLET' } },
          minimum: 0.5,
          scale: 0.5,
        },
      ],
    })
    expect(optRes.result.success).toBe(true)
    const optData = optRes.result.data as any
    expect(optData.verified).toBe(true)
    expect(optData.candidateAvailable).toBe(true)
    expect(typeof optData.taskId).toBe('string')

    // Adopt the verified candidate (exercises REPRODUCED + dense + best.candidate replay equivalence + project check)
    const adoptRes = await tool('adopt_optimization_candidate').execute({ taskId: optData.taskId })
    expect(adoptRes.result.success).toBe(true)
    const updatedDoc = JSON.parse(store.snapshot().text)
    const newR0 = Number(
      updatedDoc.optical_models.find((m: any) => m.model_id === v0.modelId).model.surfaces[v0.surfaceIndex].radius_mm,
    )
    expect(Number.isFinite(newR0)).toBe(true)
    expect(Math.abs(newR0 - origR0)).toBeGreaterThan(1e-4)

    // 3. export_design_deliverable: safe bundle export inside .rimeoptics/deliverables/ with full audit & layout SVG
    const expRes = await tool('export_design_deliverable').execute({
      format: 'bundle',
      name: 'imaging-opt',
      includeLayoutSvg: true,
    })
    expect(expRes.result.success).toBe(true)
    const expData = expRes.result.data as any
    expect(String(expData.deliverableDir)).toMatch(/^\.rimeoptics\/deliverables\/imaging-opt-/)
    expect(expData.files.some((f: string) => f.endsWith('/DELIVERABLE_MANIFEST.json'))).toBe(true)
    expect(expData.files.some((f: string) => f.endsWith('/layout.svg'))).toBe(true)
    expect(expData.files.some((f: string) => f.includes('/zmx/loss-log.json'))).toBe(true)
    expect(expData.files.some((f: string) => f.includes('/manufacturing/loss-log.json'))).toBe(true)
    const manifestOnDisk = JSON.parse(await readFile(join(dir, expData.deliverableDir, 'DELIVERABLE_MANIFEST.json'), 'utf8'))
    expect(manifestOnDisk.schema).toBe('rimeoptics.deliverable-manifest')
    expect(manifestOnDisk.sections.zmx.lossStatus).toBeTruthy()
    expect(manifestOnDisk.sections.manufacturing.lossStatus).toBeTruthy()
  }, 90_000)

  it('coerces decimal strings in kitEdits, explains missing system_aperture fields, and reports failing segment + keys/bounds in read_context_artifact', async () => {
    // 1. normalizeKitEditOps coerces finite decimal strings to JSON numbers without mangling non-numeric values
    const ops = normalizeKitEditOps([
      { kind: 'set_optical_model_value', model_id: 'M1', path: '/surfaces/0/radius_mm', value: '3.1222' },
      { op: 'set_optical_model_value', model_id: 'M1', path: '/surfaces/0/radius_mm', value: '-1.5e-4' },
      { op: 'set_optical_model_value', model_id: 'M1', path: '/surfaces/0/medium', value: 'N-BK7' },
      { op: 'transform', selector: { ids: ['L1'] }, translation_mm: ['0', '0', '1.25'], rotation: { axis: ['0', '1', '0'], angle_deg: '2.5' } },
    ]) as any[]
    expect(ops[0]).toEqual({ op: 'set_optical_model_value', model_id: 'M1', path: '/surfaces/0/radius_mm', value: 3.1222 })
    expect(ops[1].value).toBe(-0.00015)
    expect(ops[2].value).toBe('N-BK7')
    expect(ops[3].translation_mm).toEqual([0, 0, 1.25])
    expect(ops[3].rotation).toEqual({ axis: [0, 1, 0], angle_deg: 2.5 })

    // 2. planModelEdit(kind="aperture") discloses whether system_aperture is absent or which fields exist
    const noApDoc = JSON.stringify({ schema: 'opensci.project', project_schema_version: '2.0', components: [], optical_models: [], observations: [] })
    expect(() => planModelEdit(noApDoc, { kind: 'aperture', field: 'value', value: '10' })).toThrow(/no system_aperture declaration/i)

    const partialApDoc = JSON.stringify({
      schema: 'opensci.project',
      project_schema_version: '2.0',
      system_aperture: { kind: 'ENTRANCE_PUPIL_DIAMETER', value: '10' },
      components: [],
      optical_models: [],
      observations: [],
    })
    expect(() => planModelEdit(partialApDoc, { kind: 'aperture', field: 'entrance_pupil_z_mm', value: '5' })).toThrow(/editable declared fields: value/i)

    // 3. read_context_artifact parses JSON-string artifacts, supports bracket notation, and gives actionable path diagnostics
    const { InMemoryArtifactStore, InMemorySessionStore } = await import('rimeagent')
    const sessionStore = new InMemorySessionStore()
    const artifactStore = new InMemoryArtifactStore()
    await artifactStore.put({
      artifactId: 'art-json-str',
      sessionId: 'sess-1',
      contentType: 'application/json',
      value: JSON.stringify({ data: { fields: [{ field_id: 'f0', rms_um: 1.2 }, { field_id: 'f1', rms_um: 2.4 }] } }),
    })
    const tools = createOpticalTools({
      workspace: { store: { loaded: false } } as any,
      operations: {} as any,
      interop: {} as any,
      optimization: {} as any,
      sessionStore,
      artifactStore,
      sessionId: 'sess-1',
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })
    const readArt = tools.find(t => t.name === 'read_context_artifact')!

    const okBracket = await readArt.execute({ artifactId: 'art-json-str', jsonPath: 'data.fields[1].rms_um' })
    expect(okBracket.result.success).toBe(true)
    expect((okBracket.result.data as any).content).toBe('2.4')

    const oobErr = await readArt.execute({ artifactId: 'art-json-str', jsonPath: 'data.fields.4.chief_ray' })
    expect(oobErr.result.success).toBe(false)
    expect(oobErr.result.message).toContain("failed at 'data.fields.4'")
    expect(oobErr.result.message).toContain('length 2 (valid indices: 0..1)')

    const badKeyErr = await readArt.execute({ artifactId: 'art-json-str', jsonPath: 'data.fields.0.chief_ray' })
    expect(badKeyErr.result.success).toBe(false)
    expect(badKeyErr.result.message).toContain("key 'chief_ray' not found")
    expect(badKeyErr.result.message).toContain('Available keys at \'data.fields.0\': field_id, rms_um')
  })

  it('never leaves the UI stuck in running/thinking state after final reply or workbench-to-project bulk session migration', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'fisheye-bulk-migrate.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )

    // 1. Verify FileAgentSessionStore/Ledger bulk importSessionBatch migrates many entries quickly in one pass
    const { openProjectAgentStores } = await import('./agent-store')
    const { InMemorySessionStore, InMemoryArtifactStore, InMemoryLedger } = await import('rimeagent')
    const memSess = new InMemorySessionStore()
    const memArt = new InMemoryArtifactStore()
    const memLedger = new InMemoryLedger()
    const wbId = 'wb_bulk_test'
    await memSess.append(wbId, { id: 'e_start', ts: 1, kind: 'run_started', runId: 'run_bulk' })
    for (let i = 0; i < 60; i++) {
      await memSess.append(wbId, { id: `e_u_${i}`, ts: 2 + i * 2, kind: 'user_message', content: `step ${i}` })
      await memSess.append(wbId, { id: `e_a_${i}`, ts: 3 + i * 2, kind: 'assistant_message', content: `reply ${i}` })
      await memLedger.append({ runId: 'run_bulk', seq: i + 1, ts: 3 + i * 2, event: { kind: 'model_call', provider: 'openai', model: 'm', requestIndex: i, usage: {} } })
    }
    await memSess.append(wbId, { id: 'e_end', ts: 500, kind: 'run_completed', runId: 'run_bulk', reason: 'response', iterations: 1 })
    await memArt.put({ artifactId: 'art_bulk_1', sessionId: wbId, contentType: 'application/json', value: { ok: true } })

    const projStores = await openProjectAgentStores(projPath)
    const targetSid = projStores.getActiveSessionId()
    const wbSnap = await memSess.load(wbId)
    const t0 = Date.now()
    await projStores.importSessionBatch!(targetSid, {
      entries: wbSnap!.entries,
      checkpoints: await memSess.listCheckpoints(wbId),
      ledgerRecords: await memLedger.query('run_bulk'),
      artifacts: await memArt.list(wbId),
    })
    const elapsedMs = Date.now() - t0
    expect(elapsedMs).toBeLessThan(5_000)
    const migrated = await projStores.sessionStore.load(targetSid)
    expect(migrated?.entries.length).toBe(wbSnap!.entries.length)
    expect((await projStores.ledger.query('run_bulk')).length).toBe(60)
    expect((await projStores.artifactStore.get('art_bulk_1'))?.sessionId).toBe(targetSid)

    // 2. Verify final text-only message_end does NOT emit a premature running snapshot with the final reply already persisted
    const store = new ProjectStore()
    await store.load(projPath)
    const emitted: any[] = []
    const noopCipher: SecretCipher = {
      isAvailable: async () => false,
      encrypt: async s => s,
      decrypt: async s => s,
    }
    let callNum = 0
    const svc = new AgentService({
      workspace: { store, engine: { doctor: async () => ({}), activeEnvironment: async () => ({ envId: 'e1', root: dir }) } } as any,
      operations: { activeId: () => null, cancel: async () => {}, run: async (_k: string, fn: any) => fn() } as any,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers-settled.json'),
      cipher: noopCipher,
      fetchImpl: async () => {
        callNum++
        const enc = new TextEncoder()
        if (callNum === 1) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"先检查项目。","tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"inspect_project","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\ndata: [DONE]\n'))
                c.close()
              },
            }),
            { status: 200 },
          )
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"最终设计汇报完毕，请问是否继续优化？"},"finish_reason":"stop"}]}\ndata: [DONE]\n'))
              c.close()
            },
          }),
          { status: 200 },
        )
      },
      llmBackendOptions: { maxRetries: 0, retryBaseDelayMs: 1 },
      maxMidStreamRecoveries: 0,
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: p => emitted.push(p),
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    await svc.handle({
      kind: 'setProvider',
      config: { provider: 'openai_compatible', baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-test' },
    })
    emitted.length = 0
    const finalView = (await svc.handle({ kind: 'send', message: '完成设计并总结' })) as any
    expect(finalView.state).toBe('settled')
    const statePackets = emitted.filter(p => p.kind === 'state').map(p => p.view)
    // No running state packet should contain the final text-only reply (which would trigger a phantom thinking bubble below it)
    const phantomRunning = statePackets.find(
      v => v.state === 'running' && v.items.some((i: any) => i.kind === 'assistant' && String(i.content).includes('最终设计汇报完毕')),
    )
    expect(phantomRunning).toBeUndefined()
    // The final emitted state packet MUST be settled so the input bar unlocks immediately
    expect(statePackets.at(-1)?.state).toBe('settled')

    // 3. Clicking Stop when already idle still returns & emits a fresh non-running view so stale UIs unlock immediately,
    // and during an active run abort() prefers synchronous operations.cancelActive().
    let cancelActiveCalled = false
    const svc2 = new AgentService({
      workspace: { store, engine: { doctor: async () => ({}), activeEnvironment: async () => ({ envId: 'e1', root: dir }) } } as any,
      operations: {
        activeId: () => 'op-1',
        cancel: async () => { throw new Error('should prefer cancelActive') },
        cancelActive: async () => { cancelActiveCalled = true },
        run: async (_k: string, fn: any) => fn(),
      } as any,
      interop: {} as any,
      optimization: {} as any,
      providerConfigPath: join(dir, 'providers-settled.json'),
      cipher: noopCipher,
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: p => emitted.push(p),
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })
    emitted.length = 0
    const idleAbort = (await svc2.handle({ kind: 'abort' })) as any
    expect(idleAbort.aborted).toBe(true)
    expect(idleAbort.view?.state).not.toBe('running')
    expect(emitted.some(p => p.kind === 'state' && p.view?.state !== 'running')).toBe(true)

    // Simulate active execution lifecycle and verify abort() invokes cancelActive synchronously
    const fakeCtrl = new AbortController()
    ;(svc2 as any).runLifecycleAbortController = fakeCtrl
    svc2.abort()
    expect(fakeCtrl.signal.aborted).toBe(true)
    expect(cancelActiveCalled).toBe(true)
    ;(svc2 as any).runLifecycleAbortController = null

    svc2.dispose()
    svc.dispose()
  })

  it('supports wide-angle sensor-imaging up to <90 deg, lifts top-level sensor/efl_mm aliases, and reports explicit diagnostics for >90 deg or unknown analysis options', () => {
    const taskId = '11111111-1111-4111-8111-111111111111'

    // 1. Shorthand angle up to 89.5 deg is accepted (no longer capped at 30 deg)
    const wideQuick = validateAnalysis(
      normalizeAgentAnalysisRequest(
        { taskId, kind: 'sensor-imaging', monitor: 'IMG', angle_deg: 85, wavelength_nm: 587.56 },
        null,
      ),
    )
    expect(wideQuick.angle).toBe(85)

    // 2. Top-level sensor flags (bulk_loss, relative_illumination, interface_loss, mtf, fields) lift cleanly into sensor
    const lifted = validateAnalysis(
      normalizeAgentAnalysisRequest(
        {
          taskId,
          kind: 'sensor-imaging',
          monitor: 'IMG',
          bulk_loss: false,
          relative_illumination: true,
          interface_loss: false,
          mtf: false,
          fields: [0, 60, 89.5],
          wavelength: 587.56,
        },
        null,
      ),
    )
    expect(lifted.sensor?.bulk_loss).toBe(false)
    expect(lifted.sensor?.relative_illumination).toBe(true)
    expect(lifted.sensor?.interface_loss).toBe(false)
    expect(lifted.sensor?.mtf).toBe(false)
    expect(lifted.sensor?.fields.map(f => f.angle_deg)).toEqual([0, 60, 89.5])

    // 3. field-aberrations accepts snake_case efl_mm -> eflMm
    const fa = validateAnalysis(
      normalizeAgentAnalysisRequest({ taskId, kind: 'field-aberrations', monitor: 'IMG', efl_mm: 1.3 }, null),
    )
    expect(fa.eflMm).toBe(1.3)

    // 4. >= 90 deg field reports actionable < 90 deg diagnostic instead of bare "Invalid field."
    expect(() =>
      validateAnalysis(
        normalizeAgentAnalysisRequest(
          { taskId, kind: 'sensor-imaging', monitor: 'IMG', fields: [0, 95], wavelength: 587.56 },
          null,
        ),
      ),
    ).toThrow(/angle_deg=95 must be in \[0, 90\) deg/i)

    // 5. Unknown or unsupported options name the exact offending key and allowed keys
    expect(() =>
      validateAnalysis({ taskId, kind: 'field-aberrations', monitor: 'IMG', bogusKey: 1 } as any),
    ).toThrow(/Unknown analysis option\(s\): \[bogusKey\]/i)
    expect(() =>
      validateAnalysis({ taskId, kind: 'field-aberrations', monitor: 'IMG', angle: 10 } as any),
    ).toThrow(/Option\(s\) \[angle\] not supported for analysis kind 'field-aberrations'; allowed: \[.*eflMm\]/i)
  })

  it('keeps Prototype 2D layout framing and scale bar anchored to optical elements when stray/infinite rays reach 1e8-1e9 mm', async () => {
    const { buildPrototypeLayout, formatScaleBarLabel } = await import('../shared/prototype-layout')
    const baseText = await readFile(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8')
    const sceneWithOutlierRays = {
      schema: 'opensci.optical_simulation_scene',
      schema_version: '3.0',
      beam_paths: [
        {
          path_id: 'P0',
          wavelength_nm: 587.56,
          chief_ray: {
            points_mm: [
              [0, 0, -1e9],
              [0, 0, 0],
              [0, 0, 22],
              [0, 0, 35.82],
            ],
          },
          pupil_rays: [
            {
              points_mm: [
                [0, 3, -20],
                [0, 3, 0],
                [0, 1e8, 1e8],
              ],
            },
          ],
        },
      ],
    }
    const model = buildPrototypeLayout(baseText, { scene: sceneWithOutlierRays })
    expect(model.available).toBe(true)
    // Bounds must stay anchored to the ~36 mm lens + sensor, NEVER blown up to 1e8 / 1e9 mm!
    expect(model.bounds.zMax - model.bounds.zMin).toBeLessThan(200)
    expect(model.bounds.tMax - model.bounds.tMin).toBeLessThan(200)
    expect(model.scaleBarMm).toBeLessThanOrEqual(20)
    expect(model.rays.length).toBeGreaterThanOrEqual(1)
    // Clipped ray points stay finite and well within reasonable SVG range
    for (const r of model.rays) {
      for (const [z, t] of r.points) {
        expect(Math.abs(z)).toBeLessThan(1000)
        expect(Math.abs(t)).toBeLessThan(1000)
      }
    }
    expect(formatScaleBarLabel(0.2)).toBe('200 µm')
    expect(formatScaleBarLabel(10)).toBe('10 mm')
    expect(formatScaleBarLabel(1e8)).toBe('100 km')
  })

  it('preserves offloaded context artifacts and compacted history across mid-stream session rotation while denying unrelated sessions', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'rotation-lineage.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )
    const store = new ProjectStore()
    await store.load(projPath)

    let llmCalls = 0
    const svc = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-lineage' }) },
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
      cipher: noopCipher,
      maxMidStreamRecoveries: 1,
      midStreamRecoveryDelayMs: 5,
      fetchImpl: async () => {
        llmCalls++
        const encoder = new TextEncoder()
        if (llmCalls <= 3) {
          // Turns 1..3: build multi-turn history so forceCompact drops earlier turns into a real compaction record
          const body = [
            `data: {"choices":[{"delta":{"content":"第 ${llmCalls} 轮实测数据已记录。"},"finish_reason":"stop"}]}\n`,
            'data: [DONE]\n',
          ].join('\n')
          return new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode(body)); c.close() } }), { status: 200 })
        }
        if (llmCalls === 4) {
          // Turn 4 attempt 1: emit partial content first, then drop connection on next read -> triggers closeUnfinishedSessionAndRotate!
          let sent = false
          return new Response(
            new ReadableStream({
              pull(c) {
                if (!sent) {
                  sent = true
                  c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"正在复核"}}]}\n\n'))
                } else {
                  c.error(new Error('net::ERR_CONNECTION_CLOSED'))
                }
              },
            }),
            { status: 200 },
          )
        }
        if (llmCalls === 5) {
          // Rotated session 2: call read_context_artifact in all 3 modes (list, artifact, compacted_history)
          const calls = [
            { index: 0, id: 'call_list_rot', type: 'function', function: { name: 'read_context_artifact', arguments: JSON.stringify({ mode: 'list' }) } },
            { index: 1, id: 'call_art_rot', type: 'function', function: { name: 'read_context_artifact', arguments: JSON.stringify({ mode: 'artifact', artifactId: 'context_sim_01', jsonPath: 'metrics.rmsMm' }) } },
            { index: 2, id: 'call_hist_rot', type: 'function', function: { name: 'read_context_artifact', arguments: JSON.stringify({ mode: 'compacted_history' }) } },
            { index: 3, id: 'call_other_rot', type: 'function', function: { name: 'read_context_artifact', arguments: JSON.stringify({ mode: 'artifact', artifactId: 'context_unrelated_99' }) } },
          ]
          const body = [
            `data: {"choices":[{"delta":{"tool_calls":${JSON.stringify(calls)}},"finish_reason":"tool_calls"}]}\n`,
            'data: [DONE]\n',
          ].join('\n')
          return new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode(body)); c.close() } }), { status: 200 })
        }
        const body = [
          'data: {"choices":[{"delta":{"content":"已从轮换后的新会话成功找回旧产物和压缩历史。"},"finish_reason":"stop"}]}\n',
          'data: [DONE]\n',
        ].join('\n')
        return new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode(body)); c.close() } }), { status: 200 })
      },
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: () => {},
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })

    await svc.setProvider({ provider: 'openai_compatible', baseUrl: 'https://api.example.com/v1', model: 'test-model', apiKey: 'sk-test' })
    const v1 = (await svc.handle({ kind: 'send', message: '约束：EFL=50mm，F/2.0，请分析当前系统。' })) as any
    await svc.handle({ kind: 'send', message: '补充约束：TTL<=65mm，像圆直径>=24mm。' })
    await svc.handle({ kind: 'send', message: '请给出第一阶段玻璃选型结论。' })
    const oldSessionId = v1.sessionId

    // Inject an offloaded artifact into oldSessionId + an unrelated artifact in another session, then compact oldSessionId!
    const internalStores = await (svc as any).activeStores()
    await internalStores.artifactStore.put({
      artifactId: 'context_sim_01',
      sessionId: oldSessionId,
      contentType: 'application/json',
      value: { metrics: { rmsMm: 0.0123, mtf30: 0.71 } },
    })
    await internalStores.artifactStore.put({
      artifactId: 'context_unrelated_99',
      sessionId: 'sess_unrelated_other',
      contentType: 'application/json',
      value: { secret: 'must-not-leak' },
    })
    const vCompacted = (await svc.handle({ kind: 'compact' })) as any
    expect(vCompacted.contextStatus.compactionCount).toBeGreaterThanOrEqual(1)
    expect(vCompacted.contextStatus.compactedEntryCount).toBeGreaterThanOrEqual(1)

    // Trigger mid-stream disconnect -> auto-rotates to a new session and invokes read_context_artifact!
    const v2 = (await svc.handle({ kind: 'send', message: '继续复查之前的实测数据。' })) as any
    expect(v2.sessionId).not.toBe(oldSessionId)
    expect(v2.state).toBe('settled')
    const toolResults = v2.items.filter((i: any) => i.kind === 'tool_result')
    const listRes = toolResults.find((i: any) => i.toolCallId === 'call_list_rot')
    const artRes = toolResults.find((i: any) => i.toolCallId === 'call_art_rot')
    const histRes = toolResults.find((i: any) => i.toolCallId === 'call_hist_rot')
    const otherRes = toolResults.find((i: any) => i.toolCallId === 'call_other_rot')
    expect(listRes?.success).toBe(true)
    expect(listRes?.message).toMatch(/Found 1 offloaded artifact\(s\)/)
    expect(artRes?.success).toBe(true)
    expect(artRes?.message).toMatch(/Loaded context artifact 'context_sim_01'/)
    expect(histRes?.success).toBe(true)
    expect(histRes?.message).toMatch(/Loaded \d+ of [1-9]\d* compacted history entries/)
    // Unrelated session's artifact MUST still be rejected
    expect(otherRes?.success).toBe(false)
    expect(otherRes?.message).toMatch(/not found in the active session/i)
    svc.dispose()
  })

  it('preserves shortcut sensor-imaging defaults (550 nm spectrum, angle, frequency, samples) when top-level bulk_loss:false is lifted', () => {
    const taskId = '11111111-2222-3333-4444-555555555555'
    // Omitting wavelength while passing bulk_loss: false must NOT throw "Invalid sensor list length."
    const normalizedMinimal = normalizeAgentAnalysisRequest(
      { taskId, kind: 'sensor-imaging', monitor: 'sensor', angle: 30, bulk_loss: false },
      null,
    )
    const validatedMinimal = validateAnalysis(normalizedMinimal)
    expect(validatedMinimal.sensor?.bulk_loss).toBe(false)
    expect(validatedMinimal.sensor?.spectrum).toEqual([{ wavelength_nm: 550, weight: 1 }])
    expect(validatedMinimal.sensor?.reference_wavelength_nm).toBe(550)
    expect(validatedMinimal.sensor?.fields).toEqual([{ field_id: 'selected', angle_deg: 30, azimuth_deg: 0 }])
    expect(validatedMinimal.sensor?.frequencies_cyc_per_mm).toEqual([20])
    expect(validatedMinimal.sensor?.pupil_samples).toEqual([17])

    // Shortcut frequency & samples are merged when lifting top-level sensor flags
    const normalizedCustom = normalizeAgentAnalysisRequest(
      { taskId, kind: 'sensor-imaging', monitor: 'sensor', angle: 15, frequency: 45, samples: 33, bulk_loss: false },
      null,
    )
    const validatedCustom = validateAnalysis(normalizedCustom)
    expect(validatedCustom.sensor?.spectrum).toEqual([{ wavelength_nm: 550, weight: 1 }])
    expect(validatedCustom.sensor?.frequencies_cyc_per_mm).toEqual([45])
    expect(validatedCustom.sensor?.pupil_samples).toEqual([33])
    expect(validatedCustom.sensor?.bulk_loss).toBe(false)
  })

  it('exits bundle export immediately on user cancellation without starting subsequent exports, and reports success:false when all bundle sections fail', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'bundle-checks.json')
    const baseText = await readFile(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8')
    await writeFile(projPath, baseText, 'utf8')
    const store = new ProjectStore()
    await store.load(projPath)

    // 1. Cancellation during first section ('manufacturing') MUST NOT start 'zmx' or write manifest
    const abortCtrl = new AbortController()
    const startedFormats: string[] = []
    const cancelTools = createOpticalTools({
      workspace: { store, currentRunReport: () => null } as any,
      operations: {
        run: async (_t: string, fn: () => Promise<unknown>) => fn(),
      } as any,
      interop: {
        exportProject: async (_p: string, _b: Buffer, _dest: string, fmt: string) => {
          startedFormats.push(fmt)
          abortCtrl.abort('Stopped by user')
          throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
        },
      } as any,
      optimization: {} as any,
      getBinding: () => ({ scopeId: 's', version: 'v' }),
      getSignal: () => abortCtrl.signal,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })
    const cancelBundleTool = cancelTools.find(t => t.name === 'export_design_deliverable')!
    const cancelRes = await cancelBundleTool.execute({ format: 'bundle', includeLayoutSvg: true })
    expect(cancelRes.result.success).toBe(false)
    expect(startedFormats).toEqual(['manufacturing'])
    const deliverablesAfterCancel = await readdir(join(dir, '.rimeoptics', 'deliverables'))
    expect(deliverablesAfterCancel.length).toBe(1)
    const cancelDirFiles = await readdir(join(dir, '.rimeoptics', 'deliverables', deliverablesAfterCancel[0]!))
    expect(cancelDirFiles).not.toContain('DELIVERABLE_MANIFEST.json')
    expect(cancelDirFiles).not.toContain('layout.svg')

    // 2. When all sections fail (includeLayoutSvg: false, both manufacturing & zmx fail), return success:false with diagnostic manifest
    const failTools = createOpticalTools({
      workspace: { store, currentRunReport: () => null } as any,
      operations: {
        run: async (_t: string, fn: () => Promise<unknown>) => fn(),
      } as any,
      interop: {
        exportProject: async (_p: string, _b: Buffer, _dest: string, fmt: string) => {
          throw new Error(`Upstream refused ${fmt} export`)
        },
      } as any,
      optimization: {} as any,
      getBinding: () => ({ scopeId: 's', version: 'v' }),
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })
    const failBundleTool = failTools.find(t => t.name === 'export_design_deliverable')!
    const failRes = await failBundleTool.execute({ format: 'bundle', includeLayoutSvg: false, name: 'all-failed' })
    expect(failRes.result.success).toBe(false)
    expect(failRes.result.message).toMatch(/Failed to export any bundle deliverable section/i)
    const data = failRes.result.data as any
    expect(data.succeededSections).toEqual([])
    expect(Object.keys(data.failedSections).sort()).toEqual(['manufacturing', 'zmx'])
    expect(existsSync(join(dir, data.manifestPath))).toBe(true)
    const diagManifest = JSON.parse(await readFile(join(dir, data.manifestPath), 'utf8'))
    expect(diagManifest.succeededSections).toEqual([])
    expect(diagManifest.failedSections.manufacturing).toContain('Upstream refused manufacturing')
    expect(diagManifest.failedSections.zmx).toContain('Upstream refused zmx')
  })

  it('coalesces high-frequency streaming run_state cursors in FileAgentSessionStore without blocking fsync per token while preserving durability, secret checks, and duplicate-id rejection', async () => {
    const dir = await makeTempDir()
    const projPath = join(dir, 'streaming-perf.json')
    await writeFile(
      projPath,
      JSON.stringify({
        schema: 'opensci.project',
        project_schema_version: '2.0',
        components: [{ instance_id: 'L1', nominal_pose: { position_mm: [0, 0, 0] } }],
        optical_models: [],
        observations: [],
      }, null, 2),
      'utf8',
    )
    const store = new ProjectStore()
    await store.load(projPath)

    const tokenCount = 250
    const receivedDeltas: string[] = []
    const svc = new AgentService({
      workspace: {
        store,
        engine: { activeEnvironment: async () => ({ envId: 'env-perf' }) },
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
      cipher: noopCipher,
      fetchImpl: async () => {
        const encoder = new TextEncoder()
        let idx = 0
        return new Response(
          new ReadableStream({
            pull(controller) {
              if (idx < tokenCount) {
                const chunk = `data: {"choices":[{"delta":{"content":"t${idx} "}}]}\n\n`
                idx++
                controller.enqueue(encoder.encode(chunk))
              } else {
                controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'))
                controller.close()
              }
            },
          }),
          { status: 200 },
        )
      },
      getLocale: () => 'zh-CN',
      acquireBusy: () => true,
      releaseBusy: () => {},
      emitPacket: p => {
        if (p.kind === 'text_delta') receivedDeltas.push(p.delta)
      },
      emitProjectChanged: () => {},
      emitProgress: () => {},
    })

    await svc.setProvider({
      provider: 'openai_compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'fast-model',
      apiKey: 'sk-super-secret-token-value',
    })

    const t0 = Date.now()
    const view = (await svc.handle({ kind: 'send', message: '请快速流式输出 250 个词元。' })) as any
    const elapsedMs = Date.now() - t0
    expect(view.state).toBe('settled')
    expect(receivedDeltas).toHaveLength(tokenCount)
    // Before coalescing & O(1) cache, 250 tokens * 2 fsyncs took >30s on Windows; now well under 5s even on slow CI runners!
    expect(elapsedMs).toBeLessThan(5_000)

    // Cold reload from disk via a brand-new openProjectAgentStores instance:
    const { openProjectAgentStores } = await import('./agent-store')
    const reopened = await openProjectAgentStores(projPath, () => 'sk-super-secret-token-value', { runStateFlushDelayMs: 50 })
    const snap = await reopened.sessionStore.load(view.sessionId)
    expect(snap).not.toBeNull()
    const assistantEntry = snap!.entries.find(e => e.kind === 'assistant_message')
    expect(assistantEntry?.kind === 'assistant_message' && assistantEntry.content).toContain('t0 ')
    expect(assistantEntry?.kind === 'assistant_message' && assistantEntry.content).toContain(`t${tokenCount - 1} `)
    // Coalescing prevents 250+ bloated run_state entries on disk!
    const runStateEntries = snap!.entries.filter(e => e.kind === 'run_state')
    expect(runStateEntries.length).toBeGreaterThanOrEqual(1)
    expect(runStateEntries.length).toBeLessThanOrEqual(8)

    // Direct store contract checks: duplicate entry IDs & secret leaks are STILL strictly rejected!
    const sid = reopened.getActiveSessionId()
    await reopened.sessionStore.append(sid, {
      id: 'rs_dup_1',
      ts: Date.now(),
      kind: 'run_state',
      runId: 'run-contract',
      seq: 1,
      iteration: 0,
      phase: 'model',
      activeRoleId: 'optics-engineer',
    })
    await reopened.sessionStore.append(sid, {
      id: 'rs_dup_2',
      ts: Date.now(),
      kind: 'run_state',
      runId: 'run-contract',
      seq: 2,
      iteration: 0,
      phase: 'model',
      activeRoleId: 'optics-engineer',
    })
    // Reusing the coalesced ID rs_dup_1 MUST still throw duplicate error
    await expect(
      reopened.sessionStore.append(sid, {
        id: 'rs_dup_1',
        ts: Date.now(),
        kind: 'run_state',
        runId: 'run-contract',
        seq: 3,
        iteration: 0,
        phase: 'model',
        activeRoleId: 'optics-engineer',
      }),
    ).rejects.toThrow(/Duplicate session entry id/i)
    // Secret leak in an entry MUST still be refused without polluting in-memory cache
    await expect(
      reopened.sessionStore.append(sid, {
        id: 'msg_secret_leak',
        ts: Date.now(),
        kind: 'user_message',
        content: 'leaked key sk-super-secret-token-value',
      }),
    ).rejects.toThrow(/Refused to persist content containing an active API credential/i)
    await reopened.flush?.()
    svc.dispose()
  })
})
