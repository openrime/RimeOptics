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

function convertToAnthropicPayload(messages: OpenAIMessage[], tools?: ToolDefinition[]) {
  const systemParts: string[] = []
  const converted: Array<{ role: 'user' | 'assistant'; content: unknown[] | string }> = []

  for (const msg of messages) {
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
      if (blocks.length > 0) converted.push({ role: 'assistant', content: blocks })
      continue
    }
    if (msg.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: msg.tool_call_id ?? '',
        content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? ''),
      }
      const prev = converted.at(-1)
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        prev.content.push(block)
      } else {
        converted.push({ role: 'user', content: [block] })
      }
      continue
    }
    converted.push({ role: 'user', content: typeof msg.content === 'string' ? msg.content : '' })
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

  constructor(private readonly fetchImpl: FetchLike = globalThis.fetch) {}

  bindKind(config: AgentLLMConfig, kind: AgentProviderKind): AgentLLMConfig {
    this.kinds.set(config, kind)
    return config
  }

  handles(config: AgentLLMConfig): boolean {
    return this.kinds.has(config)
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
    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      stream: true,
    }
    if (config.maxOutputTokens !== undefined) body.max_tokens = config.maxOutputTokens
    if (tools && tools.length > 0) {
      body.tools = tools
      body.tool_choice = 'auto'
    }

    let response: Response
    try {
      response = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error'
      yield { type: 'error', message: msg, error: normalizeError(err) }
      return
    }

    if (!response.ok) {
      const text = await response.text().catch(() => 'Unknown error')
      const message = `API error ${response.status}: ${text.slice(0, 1200)}`
      yield { type: 'error', message, error: normalizeError({ status: response.status, message, responseBody: text }) }
      return
    }

    if (!response.body) {
      yield { type: 'error', message: 'No response body', error: normalizeError('No response body') }
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const pendingToolCalls = new Map<number, ToolCall>()

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line || line.startsWith(':')) continue
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') {
            if (pendingToolCalls.size > 0) {
              yield { type: 'tool_calls_complete', toolCalls: Array.from(pendingToolCalls.values()) }
              pendingToolCalls.clear()
            }
            yield { type: 'done' }
            return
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
            return
          }
          const choice = parsed?.choices?.[0]
          const delta = choice?.delta
          if (typeof delta?.content === 'string' && delta.content.length > 0) {
            yield { type: 'content_delta', delta: delta.content }
          }
          if (Array.isArray(delta?.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = typeof tc.index === 'number' ? tc.index : 0
              const existing = pendingToolCalls.get(idx)
              if (!existing) {
                pendingToolCalls.set(idx, {
                  id: tc.id ?? `call_${idx}`,
                  type: 'function',
                  function: {
                    name: tc.function?.name ?? '',
                    arguments: tc.function?.arguments ?? '',
                  },
                })
              } else {
                if (tc.id) existing.id = tc.id
                if (tc.function?.name) existing.function.name += tc.function.name
                if (tc.function?.arguments) existing.function.arguments += tc.function.arguments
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
          if (choice?.finish_reason === 'tool_calls') {
            if (pendingToolCalls.size > 0) {
              yield { type: 'tool_calls_complete', toolCalls: Array.from(pendingToolCalls.values()) }
              pendingToolCalls.clear()
            }
            yield { type: 'done', usage }
            return
          }
          if (choice?.finish_reason === 'stop') {
            yield { type: 'done', usage }
            return
          }
        }
      }
      if (pendingToolCalls.size > 0) {
        yield { type: 'tool_calls_complete', toolCalls: Array.from(pendingToolCalls.values()) }
      }
      yield { type: 'done' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Stream interrupted'
      yield { type: 'error', message: msg, error: normalizeError(err) }
    } finally {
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

    let response: Response
    try {
      response = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error'
      yield { type: 'error', message: msg, error: normalizeError(err) }
      return
    }

    if (!response.ok) {
      const text = await response.text().catch(() => 'Unknown error')
      const message = `API error ${response.status}: ${text.slice(0, 1200)}`
      yield { type: 'error', message, error: normalizeError({ status: response.status, message, responseBody: text }) }
      return
    }

    if (!response.body) {
      yield { type: 'error', message: 'No response body', error: normalizeError('No response body') }
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let currentEvent = ''
    const pendingToolCalls = new Map<number, ToolCall>()
    let fallbackIndex = 0

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (const rawLine of lines) {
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
            if (cb?.type === 'tool_use' && cb.id && cb.name) {
              const idx = typeof parsed.index === 'number' ? parsed.index : fallbackIndex++
              pendingToolCalls.set(idx, {
                id: cb.id,
                type: 'function',
                function: { name: cb.name, arguments: '' },
              })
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
            if (stopReason === 'tool_use' || stopReason === 'end_turn' || stopReason === 'stop_sequence') {
              if (pendingToolCalls.size > 0) {
                yield { type: 'tool_calls_complete', toolCalls: Array.from(pendingToolCalls.values()) }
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
              return
            }
          } else if (eventKind === 'message_stop') {
            if (pendingToolCalls.size > 0) {
              yield { type: 'tool_calls_complete', toolCalls: Array.from(pendingToolCalls.values()) }
              pendingToolCalls.clear()
            }
            yield { type: 'done' }
            return
          } else if (eventKind === 'error') {
            const message = typeof parsed?.error?.message === 'string' ? parsed.error.message : 'Anthropic API error'
            yield { type: 'error', message, error: normalizeError(parsed?.error ?? message) }
            return
          }
        }
      }
      if (pendingToolCalls.size > 0) {
        yield { type: 'tool_calls_complete', toolCalls: Array.from(pendingToolCalls.values()) }
      }
      yield { type: 'done' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Stream interrupted'
      yield { type: 'error', message: msg, error: normalizeError(err) }
    } finally {
      reader.releaseLock()
    }
  }
}
