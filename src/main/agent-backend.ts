import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  normalizeError,
  type AgentLLMConfig,
  type LLMBackend,
  type OpenAIMessage,
  type StreamChunk,
  type ToolCall,
  type ToolDefinition,
} from 'rimeagent'
import {
  AGENT_PROVIDER_KINDS,
  DEFAULT_AGENT_PROVIDERS,
  isLoopbackHttpUrl,
  validateAgentBaseUrl,
  type AgentProviderKind,
  type AgentProviderProfileView,
  type AgentProviderUpdate,
  type AgentProviderView,
} from '../shared/agent'
import { atomicWrite } from './project-store'

export interface SecretCipher {
  isAvailable(): boolean
  encrypt(plainText: string): string
  decrypt(cipherTextBase64: string): string
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface RimeOpticsLLMBackendOptions {
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  errorBodyTimeoutMs?: number
  maxErrorBodyBytes?: number
  maxRetries?: number
  retryBaseDelayMs?: number
}

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504])

function parseRetryAfterMs(headers: Headers | undefined, fallbackMs: number): number {
  const raw = headers?.get?.('retry-after')?.trim()
  if (!raw) return fallbackMs
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(10_000, Math.max(50, Math.round(seconds * 1000)))
  }
  return fallbackMs
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'))
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

interface StoredProfile {
  baseUrl: string
  model: string
  encryptedApiKey?: string | null
}

interface StoredProviderFile {
  formatVersion: 1
  activeProvider: AgentProviderKind
  profiles: Record<AgentProviderKind, StoredProfile>
}

function maskKey(key: string | undefined): string {
  if (!key) return ''
  const trimmed = key.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 8) return '••••••••'
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`
}

export class AgentProviderConfigStore {
  private activeProvider: AgentProviderKind = 'openai_compatible'
  private readonly profiles: Record<AgentProviderKind, { baseUrl: string; model: string }> = {
    openai_compatible: { ...DEFAULT_AGENT_PROVIDERS.openai_compatible },
    anthropic: { ...DEFAULT_AGENT_PROVIDERS.anthropic },
    ollama: { ...DEFAULT_AGENT_PROVIDERS.ollama },
  }
  private readonly memoryKeys = new Map<AgentProviderKind, string>()
  private readonly encryptedKeys = new Map<AgentProviderKind, string>()
  private loaded = false
  private writeTail = Promise.resolve()

  constructor(
    private readonly filePath: string,
    private readonly cipher: SecretCipher,
  ) {}

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as Partial<StoredProviderFile>
      if (raw.activeProvider && (AGENT_PROVIDER_KINDS as readonly string[]).includes(raw.activeProvider)) {
        this.activeProvider = raw.activeProvider
      }
      if (raw.profiles && typeof raw.profiles === 'object') {
        for (const kind of AGENT_PROVIDER_KINDS) {
          const item = raw.profiles[kind]
          if (!item || typeof item !== 'object') continue
          try {
            this.profiles[kind].baseUrl = validateAgentBaseUrl(item.baseUrl)
          } catch { /* retain default baseUrl */ }
          if (typeof item.model === 'string' && item.model.trim().length > 0 && item.model.length <= 200) {
            this.profiles[kind].model = item.model.trim()
          }
          if (typeof item.encryptedApiKey === 'string' && item.encryptedApiKey.length > 0 && this.cipher.isAvailable()) {
            try {
              const decrypted = this.cipher.decrypt(item.encryptedApiKey)
              if (decrypted) {
                this.encryptedKeys.set(kind, item.encryptedApiKey)
                this.memoryKeys.set(kind, decrypted)
              }
            } catch { /* unreadable encrypted blob from another OS profile is ignored */ }
          }
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Corrupt config file falls back cleanly to safe defaults without crashing startup.
      }
    }
  }

  private profileReady(kind: AgentProviderKind): boolean {
    const profile = this.profiles[kind]
    if (!profile.baseUrl.trim() || !profile.model.trim()) return false
    if (kind === 'ollama' || isLoopbackHttpUrl(profile.baseUrl)) return true
    return Boolean(this.memoryKeys.get(kind))
  }

  private profileView(kind: AgentProviderKind): AgentProviderProfileView {
    const key = this.memoryKeys.get(kind)
    return {
      provider: kind,
      baseUrl: this.profiles[kind].baseUrl,
      model: this.profiles[kind].model,
      hasApiKey: Boolean(key),
      maskedApiKey: maskKey(key),
      ready: this.profileReady(kind),
    }
  }

  async getView(): Promise<AgentProviderView> {
    await this.ensureLoaded()
    const current = this.profileView(this.activeProvider)
    return {
      ...current,
      profiles: {
        openai_compatible: this.profileView('openai_compatible'),
        anthropic: this.profileView('anthropic'),
        ollama: this.profileView('ollama'),
      },
      encryptionAvailable: this.cipher.isAvailable(),
    }
  }

  async update(input: AgentProviderUpdate): Promise<AgentProviderView> {
    await this.ensureLoaded()
    const kind = input.provider
    this.activeProvider = kind
    this.profiles[kind] = { baseUrl: input.baseUrl, model: input.model }
    if (input.clearApiKey) {
      this.memoryKeys.delete(kind)
      this.encryptedKeys.delete(kind)
    } else if (input.apiKey !== undefined && input.apiKey.length > 0) {
      this.memoryKeys.set(kind, input.apiKey)
      if (this.cipher.isAvailable()) {
        this.encryptedKeys.set(kind, this.cipher.encrypt(input.apiKey))
      } else {
        this.encryptedKeys.delete(kind)
      }
    }

    const payload: StoredProviderFile = {
      formatVersion: 1,
      activeProvider: this.activeProvider,
      profiles: {
        openai_compatible: {
          ...this.profiles.openai_compatible,
          encryptedApiKey: this.encryptedKeys.get('openai_compatible') ?? null,
        },
        anthropic: {
          ...this.profiles.anthropic,
          encryptedApiKey: this.encryptedKeys.get('anthropic') ?? null,
        },
        ollama: {
          ...this.profiles.ollama,
          encryptedApiKey: this.encryptedKeys.get('ollama') ?? null,
        },
      },
    }

    const persist = async () => {
      await mkdir(dirname(this.filePath), { recursive: true })
      await atomicWrite(this.filePath, Buffer.from(JSON.stringify(payload, null, 2), 'utf8'))
    }
    const next = this.writeTail.then(persist)
    this.writeTail = next.then(() => undefined, () => undefined)
    await next
    return this.getView()
  }

  activeSecret(): string | undefined {
    return this.memoryKeys.get(this.activeProvider)
  }

  async resolveRuntimeLLMConfig(): Promise<{ kind: AgentProviderKind; llmConfig: AgentLLMConfig }> {
    await this.ensureLoaded()
    const kind = this.activeProvider
    const profile = this.profiles[kind]
    if (!this.profileReady(kind)) {
      throw new Error('Configure an LLM API key (or choose local Ollama) in the AI Agent settings first.')
    }
    return {
      kind,
      llmConfig: {
        baseUrl: profile.baseUrl,
        apiKey: this.memoryKeys.get(kind) ?? '',
        model: profile.model,
        provider: kind === 'anthropic' ? 'anthropic' : 'openai',
        directMode: true,
        contextLength: 65536,
        maxOutputTokens: 4096,
      },
    }
  }
}

export function normalizeOpenAICompatibleUrl(baseUrl: string, kind: AgentProviderKind): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  if (trimmed.endsWith('/chat/completions')) return trimmed
  if (kind === 'ollama') {
    try {
      const parsed = new URL(trimmed)
      if (parsed.pathname === '' || parsed.pathname === '/') {
        return `${trimmed}/v1/chat/completions`
      }
    } catch { /* fallback below */ }
  }
  return `${trimmed}/chat/completions`
}

export function normalizeAnthropicMessagesUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  if (trimmed.endsWith('/v1/messages') || trimmed.endsWith('/messages')) return trimmed
  if (trimmed.endsWith('/v1')) return `${trimmed}/messages`
  return `${trimmed}/v1/messages`
}

const INTERRUPTED_TOOL_RESULT_JSON = JSON.stringify({
  success: false,
  message: 'Tool execution was interrupted before completion.',
})

export function sanitizeOpenAIMessages(messages: readonly OpenAIMessage[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = []
  let idx = 0
  while (idx < messages.length) {
    const msg = messages[idx]!
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      out.push(msg)
      const expectedIds = msg.tool_calls.map(tc => tc.id).filter(Boolean)
      const expectedSet = new Set(expectedIds)
      const seenIds = new Set<string>()
      let cursor = idx + 1
      while (cursor < messages.length && messages[cursor]!.role === 'tool') {
        const toolMsg = messages[cursor]!
        const callId = toolMsg.tool_call_id ?? ''
        if (callId && expectedSet.has(callId) && !seenIds.has(callId)) {
          seenIds.add(callId)
          out.push(toolMsg)
        }
        cursor++
      }
      for (const expectedId of expectedIds) {
        if (!seenIds.has(expectedId)) {
          out.push({
            role: 'tool',
            tool_call_id: expectedId,
            content: INTERRUPTED_TOOL_RESULT_JSON,
          })
        }
      }
      idx = cursor
      continue
    }
    if (msg.role === 'tool') {
      // Drop orphaned tool result messages whose preceding assistant tool_calls was compacted or truncated away.
      idx++
      continue
    }
    out.push(msg)
    idx++
  }
  return out
}

export function convertToAnthropicPayload(messages: OpenAIMessage[], tools?: ToolDefinition[]) {
  const sanitized = sanitizeOpenAIMessages(messages)
  const systemParts: string[] = []
  const converted: Array<{ role: 'user' | 'assistant'; content: unknown[] | string }> = []

  const toBlocks = (content: unknown[] | string): unknown[] =>
    Array.isArray(content) ? content : (content ? [{ type: 'text', text: content }] : [])

  const pushOrMerge = (role: 'user' | 'assistant', content: unknown[] | string) => {
    if (typeof content === 'string' && content.length === 0) return
    if (Array.isArray(content) && content.length === 0) return
    const prev = converted.at(-1)
    if (prev && prev.role === role) {
      prev.content = [...toBlocks(prev.content), ...toBlocks(content)]
    } else {
      converted.push({ role, content })
    }
  }

  for (const msg of sanitized) {
    if (msg.role === 'system') {
      if (typeof msg.content === 'string' && msg.content.trim()) systemParts.push(msg.content)
      continue
    }
    if (msg.role === 'assistant') {
      const blocks: unknown[] = []
      if (typeof msg.content === 'string' && msg.content.length > 0) {
        blocks.push({ type: 'text', text: msg.content })
      }
      for (const tc of msg.tool_calls ?? []) {
        let input: Record<string, unknown> = {}
        try {
          const parsed = JSON.parse(tc.function.arguments || '{}')
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed
        } catch {
          input = {}
        }
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input })
      }
      if (blocks.length > 0) pushOrMerge('assistant', blocks)
      continue
    }
    if (msg.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: msg.tool_call_id ?? '',
        content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? ''),
      }
      pushOrMerge('user', [block])
      continue
    }
    const userText = typeof msg.content === 'string' ? msg.content : ''
    if (userText.length > 0) {
      pushOrMerge('user', userText)
    }
  }

  if (converted.length > 0 && converted[0]!.role === 'assistant') {
    converted.unshift({ role: 'user', content: '(Continued session)' })
  }

  const anthropicTools = tools?.length
    ? tools.map(t => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }))
    : undefined

  return {
    system: systemParts.length ? systemParts.join('\n\n') : undefined,
    messages: converted,
    tools: anthropicTools,
  }
}

export class RimeOpticsLLMBackend implements LLMBackend {
  readonly type = 'rimeoptics-byok'
  private readonly kinds = new WeakMap<AgentLLMConfig, AgentProviderKind>()
  private readonly issuedToolCallIds = new Set<string>()
  private readonly connectTimeoutMs: number
  private readonly idleTimeoutMs: number
  private readonly errorBodyTimeoutMs: number
  private readonly maxErrorBodyBytes: number
  private readonly maxRetries: number
  private readonly retryBaseDelayMs: number

  constructor(
    private readonly fetchImpl: FetchLike = globalThis.fetch,
    options: RimeOpticsLLMBackendOptions = {},
  ) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 45_000
    this.idleTimeoutMs = options.idleTimeoutMs ?? 90_000
    this.errorBodyTimeoutMs = options.errorBodyTimeoutMs ?? Math.min(this.idleTimeoutMs, 10_000)
    this.maxErrorBodyBytes = options.maxErrorBodyBytes ?? 8192
    this.maxRetries = options.maxRetries ?? 2
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 400
  }

  bindKind(config: AgentLLMConfig, kind: AgentProviderKind): AgentLLMConfig {
    this.kinds.set(config, kind)
    return config
  }

  handles(config: AgentLLMConfig): boolean {
    return this.kinds.has(config)
  }

  rememberToolCallIds(ids: Iterable<string>): void {
    for (const id of ids) {
      if (typeof id === 'string' && id.length > 0) {
        this.issuedToolCallIds.add(id)
      }
    }
  }

  private finalizeToolCalls(
    rawCalls: readonly ToolCall[],
    messages: readonly OpenAIMessage[],
    fallbackArgs?: ReadonlyMap<ToolCall, string>,
  ): ToolCall[] {
    const usedIds = new Set<string>(this.issuedToolCallIds)
    for (const msg of messages) {
      if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (typeof tc?.id === 'string' && tc.id.length > 0) usedIds.add(tc.id)
        }
      } else if (msg.role === 'tool' && typeof msg.tool_call_id === 'string' && msg.tool_call_id.length > 0) {
        usedIds.add(msg.tool_call_id)
      }
    }

    const nonce = randomUUID().replace(/-/g, '').slice(0, 12)
    return rawCalls.map((tc, idx) => {
      const candidate = typeof tc.id === 'string' ? tc.id.trim() : ''
      let finalId: string
      if (candidate.length > 0 && /^[A-Za-z0-9_-]{1,128}$/.test(candidate) && !usedIds.has(candidate)) {
        finalId = candidate
      } else {
        const prefix = candidate.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'call'
        finalId = `${prefix}_${nonce}_${idx}`
        while (usedIds.has(finalId)) {
          finalId = `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}_${idx}`
        }
      }
      usedIds.add(finalId)
      this.issuedToolCallIds.add(finalId)

      let rawArgs = typeof tc.function?.arguments === 'string' ? tc.function.arguments : ''
      if (rawArgs.trim().length === 0) {
        rawArgs = fallbackArgs?.get(tc) ?? '{}'
      }

      return {
        id: finalId,
        type: 'function',
        function: {
          name: typeof tc.function?.name === 'string' ? tc.function.name.trim() : '',
          arguments: rawArgs,
        },
      }
    })
  }

  private async openSSEStream(
    url: string,
    headers: Record<string, string>,
    bodyJson: string,
    signal?: AbortSignal,
  ): Promise<
    | { ok: true; response: Response; controller: AbortController; cleanupSignalLink: () => void }
    | { ok: false; chunk: StreamChunk }
  > {
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (signal?.aborted) {
        const reason = signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason ?? 'Aborted'))
        return { ok: false, chunk: { type: 'error', message: reason.message, error: normalizeError(reason) } }
      }

      const controller = new AbortController()
      const onCallerAbort = () => controller.abort(signal?.reason ?? new Error('Aborted'))
      signal?.addEventListener('abort', onCallerAbort, { once: true })
      const cleanupSignalLink = () => signal?.removeEventListener('abort', onCallerAbort)

      let timedOutConnect = false
      const connectTimer = setTimeout(() => {
        timedOutConnect = true
        controller.abort(new Error(`LLM connection timed out after ${this.connectTimeoutMs}ms`))
      }, this.connectTimeoutMs)
      connectTimer.unref?.()

      let response: Response
      try {
        response = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body: bodyJson,
          signal: controller.signal,
        })
      } catch (err) {
        clearTimeout(connectTimer)
        cleanupSignalLink()
        const effectiveErr = timedOutConnect && !signal?.aborted
          ? new Error(`LLM connection timed out after ${this.connectTimeoutMs}ms`)
          : err
        if (!signal?.aborted && attempt < this.maxRetries) {
          try {
            await abortableDelay(this.retryBaseDelayMs * 2 ** attempt, signal)
            continue
          } catch (abortErr) {
            const msg = abortErr instanceof Error ? abortErr.message : 'Aborted'
            return { ok: false, chunk: { type: 'error', message: msg, error: normalizeError(abortErr) } }
          }
        }
        const msg = effectiveErr instanceof Error ? effectiveErr.message : 'Network error'
        return { ok: false, chunk: { type: 'error', message: msg, error: normalizeError(effectiveErr) } }
      } finally {
        clearTimeout(connectTimer)
      }

      if (!response.ok) {
        let text: string
        try {
          text = await this.readBoundedErrorBody(response, controller)
        } finally {
          cleanupSignalLink()
        }
        if (!signal?.aborted && attempt < this.maxRetries && RETRYABLE_HTTP_STATUSES.has(response.status)) {
          const waitMs = parseRetryAfterMs(response.headers, this.retryBaseDelayMs * 2 ** attempt)
          try {
            await abortableDelay(waitMs, signal)
            continue
          } catch (abortErr) {
            const msg = abortErr instanceof Error ? abortErr.message : 'Aborted'
            return { ok: false, chunk: { type: 'error', message: msg, error: normalizeError(abortErr) } }
          }
        }
        const message = `API error ${response.status}: ${text.slice(0, 1200)}`
        return {
          ok: false,
          chunk: {
            type: 'error',
            message,
            error: normalizeError({ status: response.status, message, responseBody: text }),
          },
        }
      }

      if (!response.body) {
        cleanupSignalLink()
        return {
          ok: false,
          chunk: { type: 'error', message: 'No response body', error: normalizeError('No response body') },
        }
      }

      return { ok: true, response, controller, cleanupSignalLink }
    }

    return {
      ok: false,
      chunk: { type: 'error', message: 'Exhausted LLM request retries', error: normalizeError('Exhausted LLM request retries') },
    }
  }

  private async readBoundedErrorBody(
    response: Response,
    controller: AbortController,
  ): Promise<string> {
    if (!response.body) {
      controller.abort()
      return ''
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let collected = ''
    let receivedBytes = 0
    let timedOut = false
    const deadline = Date.now() + this.errorBodyTimeoutMs

    const readChunkBounded = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        timedOut = true
        return Promise.reject(new Error(`Error response body timed out after ${this.errorBodyTimeoutMs}ms`))
      }
      if (controller.signal.aborted) {
        const reason = controller.signal.reason
        return Promise.reject(reason instanceof Error ? reason : new Error(String(reason ?? 'Aborted')))
      }
      return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
        let settled = false
        const finish = (fn: () => void) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          controller.signal.removeEventListener('abort', onAbort)
          fn()
        }
        const onAbort = () => {
          const reason = controller.signal.reason
          void reader.cancel().catch(() => {})
          finish(() => reject(reason instanceof Error ? reason : new Error(String(reason ?? 'Aborted'))))
        }
        const timer = setTimeout(() => {
          timedOut = true
          const err = new Error(`Error response body timed out after ${this.errorBodyTimeoutMs}ms`)
          controller.abort(err)
          void reader.cancel().catch(() => {})
          finish(() => reject(err))
        }, remainingMs)
        timer.unref?.()
        controller.signal.addEventListener('abort', onAbort, { once: true })
        reader.read().then(
          res => finish(() => resolve(res)),
          err => finish(() => reject(err)),
        )
      })
    }

    try {
      while (receivedBytes < this.maxErrorBodyBytes) {
        const { done, value } = await readChunkBounded()
        if (done) {
          collected += decoder.decode()
          break
        }
        if (value && value.byteLength > 0) {
          const allowed = Math.min(value.byteLength, this.maxErrorBodyBytes - receivedBytes)
          collected += decoder.decode(value.subarray(0, allowed), { stream: allowed === value.byteLength })
          receivedBytes += allowed
          if (receivedBytes >= this.maxErrorBodyBytes) {
            collected += decoder.decode()
            break
          }
        }
      }
    } catch {
      try { collected += decoder.decode() } catch { /* ignore partial UTF-8 tail */ }
      if (!collected.trim()) {
        collected = timedOut ? `Error response body timed out after ${this.errorBodyTimeoutMs}ms` : 'Unknown error'
      }
    } finally {
      void reader.cancel().catch(() => {})
      try { reader.releaseLock() } catch { /* lock may already be released */ }
      if (!controller.signal.aborted) {
        controller.abort()
      }
    }
    return collected
  }

  private readNextChunkWithIdleTimeout(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    controller: AbortController,
  ): Promise<ReadableStreamReadResult<Uint8Array>> {
    if (controller.signal.aborted) {
      const reason = controller.signal.reason
      return Promise.reject(reason instanceof Error ? reason : new Error(String(reason ?? 'Stream aborted')))
    }
    return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(idleTimer)
        controller.signal.removeEventListener('abort', onAbort)
        fn()
      }
      const onAbort = () => {
        const reason = controller.signal.reason
        void reader.cancel().catch(() => {})
        finish(() => reject(reason instanceof Error ? reason : new Error(String(reason ?? 'Stream aborted'))))
      }
      const idleTimer = setTimeout(() => {
        const err = new Error(`LLM stream stalled (no data received for ${this.idleTimeoutMs}ms)`)
        controller.abort(err)
        void reader.cancel().catch(() => {})
        finish(() => reject(err))
      }, this.idleTimeoutMs)
      idleTimer.unref?.()

      controller.signal.addEventListener('abort', onAbort, { once: true })
      reader.read().then(
        res => finish(() => resolve(res)),
        err => finish(() => reject(err)),
      )
    })
  }

  async *streamChat(
    config: AgentLLMConfig,
    messages: OpenAIMessage[],
    signal?: AbortSignal,
    tools?: ToolDefinition[],
  ): AsyncGenerator<StreamChunk> {
    const kind = this.kinds.get(config) ?? (config.provider === 'anthropic' ? 'anthropic' : 'openai_compatible')
    if (kind === 'anthropic') {
      yield* this.streamAnthropic(config, messages, signal, tools)
      return
    }
    yield* this.streamOpenAICompatible(config, kind, messages, signal, tools)
  }

  private async *streamOpenAICompatible(
    config: AgentLLMConfig,
    kind: AgentProviderKind,
    messages: OpenAIMessage[],
    signal?: AbortSignal,
    tools?: ToolDefinition[],
  ): AsyncGenerator<StreamChunk> {
    const url = normalizeOpenAICompatibleUrl(config.baseUrl, kind)
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (config.apiKey.trim().length > 0) {
      headers.Authorization = `Bearer ${config.apiKey}`
    }
    const sanitizedMessages = sanitizeOpenAIMessages(messages)
    const body: Record<string, unknown> = {
      model: config.model,
      messages: sanitizedMessages,
      stream: true,
    }
    if (config.maxOutputTokens !== undefined) body.max_tokens = config.maxOutputTokens
    if (tools && tools.length > 0) {
      body.tools = tools
      body.tool_choice = 'auto'
    }

    const opened = await this.openSSEStream(url, headers, JSON.stringify(body), signal)
    if (!opened.ok) {
      yield opened.chunk
      return
    }

    const { response, controller, cleanupSignalLink } = opened
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const pendingToolCalls = new Map<number, ToolCall>()
    const callIdToIndex = new Map<string, number>()
    const finalizeCalls = (calls: readonly ToolCall[]) => this.finalizeToolCalls(calls, sanitizedMessages)

    function* processLines(rawLines: string[]): Generator<StreamChunk, boolean, undefined> {
      for (const rawLine of rawLines) {
        const line = rawLine.trim()
        if (!line || line.startsWith(':')) continue
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') {
          if (pendingToolCalls.size > 0) {
            yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
            pendingToolCalls.clear()
          }
          yield { type: 'done' }
          return true
        }
        let parsed: any
        try {
          parsed = JSON.parse(data)
        } catch {
          continue
        }
        if (parsed?.error) {
          const message = typeof parsed.error?.message === 'string' ? parsed.error.message : JSON.stringify(parsed.error)
          yield { type: 'error', message, error: normalizeError(parsed.error) }
          return true
        }
        const choice = parsed?.choices?.[0]
        const delta = choice?.delta ?? choice?.message
        if (typeof delta?.content === 'string' && delta.content.length > 0) {
          yield { type: 'content_delta', delta: delta.content }
        }
        const rawToolCalls = Array.isArray(delta?.tool_calls) ? delta.tool_calls : null
        if (rawToolCalls) {
          for (let arrayPos = 0; arrayPos < rawToolCalls.length; arrayPos++) {
            const tc = rawToolCalls[arrayPos]
            let idx: number
            if (typeof tc?.index === 'number') {
              idx = tc.index
            } else if (typeof tc?.id === 'string' && tc.id.length > 0) {
              const known = callIdToIndex.get(tc.id)
              if (known !== undefined) {
                idx = known
              } else {
                idx = pendingToolCalls.has(arrayPos) ? pendingToolCalls.size : arrayPos
              }
            } else {
              idx = rawToolCalls.length > 1 ? arrayPos : 0
            }
            if (typeof tc?.id === 'string' && tc.id.length > 0) {
              callIdToIndex.set(tc.id, idx)
            }
            const existing = pendingToolCalls.get(idx)
            if (!existing) {
              pendingToolCalls.set(idx, {
                id: typeof tc?.id === 'string' ? tc.id : '',
                type: 'function',
                function: {
                  name: tc?.function?.name ?? '',
                  arguments: tc?.function?.arguments ?? '',
                },
              })
            } else {
              if (typeof tc?.id === 'string' && tc.id.length > 0) existing.id = tc.id
              if (tc?.function?.name) existing.function.name += tc.function.name
              if (tc?.function?.arguments) existing.function.arguments += tc.function.arguments
            }
          }
        }
        const usage = parsed?.usage
          ? {
            promptTokens: parsed.usage.prompt_tokens,
            completionTokens: parsed.usage.completion_tokens,
            totalTokens: parsed.usage.total_tokens,
          }
          : undefined
        const finishReason = choice?.finish_reason
        if (typeof finishReason === 'string' && finishReason.length > 0) {
          if (pendingToolCalls.size > 0) {
            yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
            pendingToolCalls.clear()
          }
          yield { type: 'done', usage }
          return true
        }
      }
      return false
    }

    try {
      while (true) {
        const { done, value } = await this.readNextChunkWithIdleTimeout(reader, controller)
        if (done) {
          buffer += decoder.decode()
          if (buffer.trim().length > 0) {
            const finished = yield* processLines(buffer.split('\n'))
            buffer = ''
            if (finished) return
          }
          break
        }
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        const finished = yield* processLines(lines)
        if (finished) return
      }
      if (pendingToolCalls.size > 0) {
        yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
      }
      yield { type: 'done' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Stream interrupted'
      yield { type: 'error', message: msg, error: normalizeError(err) }
    } finally {
      cleanupSignalLink()
      reader.releaseLock()
    }
  }

  private async *streamAnthropic(
    config: AgentLLMConfig,
    messages: OpenAIMessage[],
    signal?: AbortSignal,
    tools?: ToolDefinition[],
  ): AsyncGenerator<StreamChunk> {
    const url = normalizeAnthropicMessagesUrl(config.baseUrl)
    const converted = convertToAnthropicPayload(messages, tools)
    const body: Record<string, unknown> = {
      model: config.model,
      max_tokens: config.maxOutputTokens ?? 4096,
      stream: true,
      messages: converted.messages,
    }
    if (converted.system) body.system = converted.system
    if (converted.tools) {
      body.tools = converted.tools
      body.tool_choice = { type: 'auto' }
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    }
    if (config.apiKey.trim().length > 0) {
      headers['x-api-key'] = config.apiKey
    }

    const opened = await this.openSSEStream(url, headers, JSON.stringify(body), signal)
    if (!opened.ok) {
      yield opened.chunk
      return
    }

    const { response, controller, cleanupSignalLink } = opened
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let currentEvent = ''
    const pendingToolCalls = new Map<number, ToolCall>()
    const initialInputArgs = new Map<ToolCall, string>()
    const finalizeCalls = (calls: readonly ToolCall[]) => this.finalizeToolCalls(calls, messages, initialInputArgs)
    let fallbackIndex = 0

    function* processLines(rawLines: string[]): Generator<StreamChunk, boolean, undefined> {
      for (const rawLine of rawLines) {
        const line = rawLine.trim()
        if (!line) {
          currentEvent = ''
          continue
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim()
          continue
        }
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        let parsed: any
        try {
          parsed = JSON.parse(data)
        } catch {
          continue
        }
        const eventKind = currentEvent || parsed?.type
        if (eventKind === 'content_block_start') {
          const cb = parsed?.content_block
          if (cb?.type === 'tool_use' && typeof cb.name === 'string' && cb.name.length > 0) {
            const idx = typeof parsed.index === 'number' ? parsed.index : fallbackIndex++
            const entry: ToolCall = {
              id: typeof cb.id === 'string' ? cb.id : '',
              type: 'function',
              function: { name: cb.name, arguments: '' },
            }
            if (cb.input && typeof cb.input === 'object' && !Array.isArray(cb.input) && Object.keys(cb.input).length > 0) {
              initialInputArgs.set(entry, JSON.stringify(cb.input))
            }
            pendingToolCalls.set(idx, entry)
          }
        } else if (eventKind === 'content_block_delta') {
          const delta = parsed?.delta
          if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
            yield { type: 'content_delta', delta: delta.text }
          } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const idx = typeof parsed.index === 'number' ? parsed.index : fallbackIndex - 1
            const tc = pendingToolCalls.get(idx)
            if (tc) tc.function.arguments += delta.partial_json
          }
        } else if (eventKind === 'message_delta') {
          const stopReason = parsed?.delta?.stop_reason
          if (stopReason === 'tool_use' || stopReason === 'end_turn' || stopReason === 'stop_sequence' || stopReason === 'max_tokens') {
            if (pendingToolCalls.size > 0) {
              yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
              pendingToolCalls.clear()
            }
            const u = parsed?.usage
            yield {
              type: 'done',
              usage: u
                ? {
                  promptTokens: u.input_tokens,
                  completionTokens: u.output_tokens,
                  totalTokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
                }
                : undefined,
            }
            return true
          }
        } else if (eventKind === 'message_stop') {
          if (pendingToolCalls.size > 0) {
            yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
            pendingToolCalls.clear()
          }
          yield { type: 'done' }
          return true
        } else if (eventKind === 'error') {
          const message = typeof parsed?.error?.message === 'string' ? parsed?.error?.message : 'Anthropic API error'
          yield { type: 'error', message, error: normalizeError(parsed?.error ?? message) }
          return true
        }
      }
      return false
    }

    try {
      while (true) {
        const { done, value } = await this.readNextChunkWithIdleTimeout(reader, controller)
        if (done) {
          buffer += decoder.decode()
          if (buffer.trim().length > 0) {
            const finished = yield* processLines(buffer.split('\n'))
            buffer = ''
            if (finished) return
          }
          break
        }
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        const finished = yield* processLines(lines)
        if (finished) return
      }
      if (pendingToolCalls.size > 0) {
        yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
      }
      yield { type: 'done' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Stream interrupted'
      yield { type: 'error', message: msg, error: normalizeError(err) }
    } finally {
      cleanupSignalLink()
      reader.releaseLock()
    }
  }
}
