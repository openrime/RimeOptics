import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { dirname } from 'node:path'
import tls from 'node:tls'
import {
  normalizeError,
  type AgentLLMConfig,
  type LLMBackend,
  type NormalizedError,
  type OpenAIMessage,
  type StreamChunk,
  type ToolCall,
  type ToolDefinition,
} from 'rimeagent'
import {
  AGENT_PROVIDER_KINDS,
  DEFAULT_AGENT_PROVIDERS,
  MAX_AGENT_CONTEXT_TOKENS,
  MAX_AGENT_MAX_OUTPUT_TOKENS,
  MIN_AGENT_CONTEXT_TOKENS,
  MIN_AGENT_MAX_OUTPUT_TOKENS,
  isLoopbackHttpUrl,
  validateAgentBaseUrl,
  type AgentProviderKind,
  type AgentProviderProfileView,
  type AgentProviderUpdate,
  type AgentProviderView,
} from '../shared/agent'
import { atomicWrite } from './project-store'

export interface SecretCipher {
  isAvailable(): boolean | Promise<boolean>
  encrypt(plainText: string): string | Promise<string>
  decrypt(cipherTextBase64: string): string | Promise<string>
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface LLMRetryEvent {
  readonly attempt: number
  readonly maxRetries: number
  readonly delayMs: number
  readonly reason: string
}

export interface RimeOpticsLLMBackendOptions {
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  errorBodyTimeoutMs?: number
  maxErrorBodyBytes?: number
  maxRetries?: number
  retryBaseDelayMs?: number
  onRetry?: (event: LLMRetryEvent) => void
}

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504])
const ABORT_ERROR_RE = /\b(?:abort_err|err_aborted|err_canceled)\b|^(?:aborted|stopped by user|(?:the )?(?:operation|request) (?:was |has been )?(?:aborted|cancelled|canceled)[.!]?)$/i
const RETRYABLE_TRANSPORT_CODE_RE = /\b(?:net::)?err_(?:connection_closed|connection_reset|connection_aborted|connection_timed_out|timed_out|empty_response|incomplete_chunked_encoding|http2_protocol_error|http2_ping_failed|http2_server_refused_stream|http2_rst_stream|spdy_protocol_error|socket_not_connected|network_changed|network_io_suspended|ssl_protocol_error|ssl_version_or_cipher_mismatch|ssl_bad_record_mac_alert)\b|\b(?:econnreset|econnrefused|econnaborted|etimedout|esockettimedout|epipe|eai_again|und_err_socket|und_err_connect_timeout|und_err_headers_timeout|und_err_body_timeout|sse_interrupted|stream_interrupted)\b/i
const RETRYABLE_TRANSPORT_MSG_RE = /(?:socket hang up|other side closed|terminated|failed to fetch|fetch failed|network error|network request failed|connection reset by peer|connection closed|premature close|unexpected eof|unexpected end of|llm connection timed out|llm stream stalled|llm stream closed unexpectedly|stream closed unexpectedly|handshake failed|llm returned an empty response|llm response hit max_tokens|llm tool call arguments truncated)/i
const CONTEXT_OVERFLOW_MSG_RE = /(?:context_length_exceeded|maximum context length|context window|prompt is too long|too many tokens|exceeds? (?:the )?(?:max(?:imum)? )?(?:context|token|input)|input is too long|request_too_large|tokens? exceed|token limit)/i
const MAX_TOKENS_PARAM_ERROR_RE = /\b(?:max_tokens|max_completion_tokens)\b/i

export function isProviderContextOverflowError(status: number | undefined, bodyText: string): boolean {
  if (status === 413) return true
  if (status !== undefined && status !== 400 && status !== 422) return false
  return CONTEXT_OVERFLOW_MSG_RE.test(bodyText)
}
const ELECTRON_TLS_OR_CONN_CLOSED_RE = /\b(?:net::)?err_(?:connection_closed|connection_reset|empty_response|http2_protocol_error|http2_ping_failed|http2_server_refused_stream|http2_rst_stream|spdy_protocol_error|ssl_protocol_error|ssl_version_or_cipher_mismatch|ssl_bad_record_mac_alert)\b|handshake failed/i

export function isRetryableTransportError(error: unknown): boolean {
  const seen = new WeakSet<object>()
  let aborted = false
  let nonRetryableStatus = false
  let retryable = false

  const visit = (value: unknown): void => {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed) return
      if (ABORT_ERROR_RE.test(trimmed)) {
        aborted = true
        return
      }
      if (RETRYABLE_TRANSPORT_CODE_RE.test(trimmed) || RETRYABLE_TRANSPORT_MSG_RE.test(trimmed)) {
        retryable = true
      }
      return
    }
    if (typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)

    const obj = value as Record<string, unknown>
    if (obj.name === 'AbortError' || obj.category === 'interrupted') {
      aborted = true
      return
    }
    if (obj.category === 'provider' && obj.retryable === true) {
      retryable = true
    }
    const status = typeof obj.status === 'number'
      ? obj.status
      : typeof obj.statusCode === 'number'
        ? obj.statusCode
        : undefined
    if (status !== undefined && status >= 400 && status <= 599) {
      if (RETRYABLE_HTTP_STATUSES.has(status)) {
        retryable = true
      } else {
        nonRetryableStatus = true
      }
    }
    if (typeof obj.code === 'string') visit(obj.code)
    if (typeof obj.type === 'string') visit(obj.type)
    if (typeof obj.message === 'string') visit(obj.message)
    if (obj.cause !== undefined) visit(obj.cause)
    if (obj.error !== undefined) visit(obj.error)
    if (Array.isArray(obj.errors)) {
      for (const inner of obj.errors) visit(inner)
    }
  }

  visit(error)
  return retryable && !aborted && !nonRetryableStatus
}

function isElectronTlsOrConnClosedError(error: unknown): boolean {
  const seen = new WeakSet<object>()
  const inspect = (value: unknown): boolean => {
    if (value === null || value === undefined) return false
    if (typeof value === 'string') return ELECTRON_TLS_OR_CONN_CLOSED_RE.test(value)
    if (typeof value !== 'object' || seen.has(value)) return false
    seen.add(value)
    const obj = value as Record<string, unknown>
    if (obj.name === 'AbortError') return false
    if (typeof obj.message === 'string' && ELECTRON_TLS_OR_CONN_CLOSED_RE.test(obj.message)) return true
    if (typeof obj.code === 'string' && ELECTRON_TLS_OR_CONN_CLOSED_RE.test(obj.code)) return true
    if (obj.cause !== undefined && inspect(obj.cause)) return true
    if (obj.error !== undefined && inspect(obj.error)) return true
    return false
  }
  return inspect(error)
}

export type ParsedProxyRule =
  | { kind: 'direct' }
  | { kind: 'http_proxy'; host: string; port: number }

export function parseElectronProxyRules(pacResult: string): ParsedProxyRule[] {
  const rules: ParsedProxyRule[] = []
  for (const segment of pacResult.split(';')) {
    const trimmed = segment.trim()
    if (!trimmed) continue
    if (/^DIRECT$/i.test(trimmed)) {
      rules.push({ kind: 'direct' })
      continue
    }
    const match = /^(?:PROXY|HTTP)\s+(.+)$/i.exec(trimmed)
    if (!match) continue
    const hostPort = match[1]!.trim()
    try {
      const parsed = new URL(`http://${hostPort}`)
      const port = parsed.port ? Number(parsed.port) : 80
      if (parsed.hostname && Number.isInteger(port) && port > 0 && port <= 65535) {
        rules.push({ kind: 'http_proxy', host: parsed.hostname.replace(/^\[|\]$/g, ''), port })
      }
    } catch {
      // Ignore malformed proxy entries
    }
  }
  return rules
}

function normalizeHeadersRecord(raw: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw) return out
  if (raw instanceof Headers) {
    raw.forEach((value, key) => { out[key] = value })
  } else if (Array.isArray(raw)) {
    for (const [key, value] of raw) out[key] = value
  } else {
    for (const [key, value] of Object.entries(raw)) {
      if (value !== undefined) out[key] = String(value)
    }
  }
  return out
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

function incomingMessageToResponse(
  res: http.IncomingMessage,
  req: http.ClientRequest,
  onCleanup?: () => void,
): Response {
  const headers = new Headers()
  for (const [key, value] of Object.entries(res.headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.set(key, value)
    }
  }
  const status = res.statusCode ?? 500
  let cleaned = false
  const runCleanup = () => {
    if (cleaned) return
    cleaned = true
    onCleanup?.()
  }
  if (NULL_BODY_STATUSES.has(status)) {
    res.resume()
    res.destroy()
    runCleanup()
    return new Response(null, { status, statusText: res.statusMessage ?? '', headers })
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      res.on('data', (chunk: Buffer | string) => {
        if (closed) return
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        try {
          controller.enqueue(bytes)
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            res.pause()
          }
        } catch {
          closed = true
        }
      })
      res.on('end', () => {
        if (!closed) {
          closed = true
          try { controller.close() } catch { /* already closed */ }
        }
        runCleanup()
      })
      res.on('error', err => {
        if (!closed) {
          closed = true
          try { controller.error(err) } catch { /* already closed */ }
        }
        runCleanup()
      })
      res.on('aborted', () => {
        if (!closed) {
          closed = true
          try { controller.error(new Error('net::ERR_CONNECTION_CLOSED')) } catch { /* already closed */ }
        }
        runCleanup()
      })
      res.on('close', () => {
        runCleanup()
      })
    },
    pull() {
      res.resume()
    },
    cancel() {
      req.destroy()
      res.destroy()
      runCleanup()
    },
  })
  return new Response(body, { status, statusText: res.statusMessage ?? '', headers })
}

function openHttpProxyTunnel(
  proxyHost: string,
  proxyPort: number,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal,
  tlsOptions?: tls.ConnectionOptions,
): Promise<tls.TLSSocket> {
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
      return
    }
    let settled = false
    const authority = `${targetHost.includes(':') ? `[${targetHost}]` : targetHost}:${targetPort}`
    const connectReq = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: { Host: authority },
      agent: false,
    })

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      connectReq.destroy()
      reject(err instanceof Error ? err : new Error(String(err)))
    }
    const onAbort = () => fail(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'))
    signal?.addEventListener('abort', onAbort, { once: true })

    connectReq.on('connect', (res, socket, head) => {
      if (settled) {
        socket.destroy()
        return
      }
      if (res.statusCode !== 200) {
        socket.destroy()
        fail(new Error(`HTTP proxy CONNECT failed with status ${res.statusCode ?? 0}`))
        return
      }
      if (head.length > 0) socket.unshift(head)
      const tlsSocket = tls.connect({
        ...tlsOptions,
        socket,
        servername: targetHost,
        ALPNProtocols: ['http/1.1'],
      })
      const onTlsAbort = () => tlsSocket.destroy(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'))
      signal?.addEventListener('abort', onTlsAbort, { once: true })
      tlsSocket.once('secureConnect', () => {
        if (settled) {
          tlsSocket.destroy()
          return
        }
        settled = true
        cleanup()
        signal?.removeEventListener('abort', onTlsAbort)
        resolve(tlsSocket)
      })
      tlsSocket.once('error', err => {
        signal?.removeEventListener('abort', onTlsAbort)
        fail(err)
      })
    })
    connectReq.once('error', fail)
    connectReq.end()
  })
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 10
const SENSITIVE_CROSS_ORIGIN_HEADERS = new Set(['authorization', 'x-api-key', 'cookie', 'proxy-authorization'])
const BODY_HEADERS = new Set(['content-length', 'content-type', 'content-encoding', 'content-language', 'content-location'])

function deleteHeadersCaseInsensitive(headers: Record<string, string>, names: ReadonlySet<string>): void {
  for (const key of Object.keys(headers)) {
    if (names.has(key.toLowerCase())) delete headers[key]
  }
}

export interface NodeOpenSSLFetchOptions {
  tlsOptions?: tls.ConnectionOptions
  maxRedirects?: number
  resolveProxyRule?: (url: string) => Promise<ParsedProxyRule>
}

async function nodeOpenSSLRequestOnce(
  parsed: URL,
  method: string,
  headers: Record<string, string>,
  bodyBuf: Buffer | undefined,
  proxyRule: ParsedProxyRule,
  signal: AbortSignal | undefined,
  tlsOptions: tls.ConnectionOptions | undefined,
): Promise<{
  status: number
  location: string | null
  res: http.IncomingMessage
  req: http.ClientRequest
  finish: () => void
}> {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
  }
  const isHttps = parsed.protocol === 'https:'
  const targetPort = parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80)
  const targetHost = parsed.hostname.replace(/^\[|\]$/g, '')
  const pathWithQuery = `${parsed.pathname}${parsed.search}`

  let prebuiltTlsSocket: tls.TLSSocket | undefined
  let tunnelAgent: https.Agent | undefined
  if (proxyRule.kind === 'http_proxy' && isHttps) {
    prebuiltTlsSocket = await openHttpProxyTunnel(
      proxyRule.host,
      proxyRule.port,
      targetHost,
      targetPort,
      signal,
      tlsOptions,
    )
    let socketClaimed = false
    const agent = new https.Agent({ keepAlive: false, maxSockets: 1 })
    agent.createConnection = () => {
      if (socketClaimed) {
        throw new Error('HTTPS proxy tunnel socket was already consumed')
      }
      socketClaimed = true
      return prebuiltTlsSocket!
    }
    tunnelAgent = agent
  }

  const cleanupTunnel = () => {
    if (tunnelAgent) {
      tunnelAgent.destroy()
      tunnelAgent = undefined
    }
    if (prebuiltTlsSocket && !prebuiltTlsSocket.destroyed) {
      prebuiltTlsSocket.destroy()
    }
  }

  return await new Promise((resolve, reject) => {
    let settled = false
    let req: http.ClientRequest
    if (proxyRule.kind === 'http_proxy' && !isHttps) {
      req = http.request({
        host: proxyRule.host,
        port: proxyRule.port,
        path: parsed.href,
        method,
        headers: { ...headers, Host: parsed.host },
        agent: false,
      })
    } else if (isHttps && tunnelAgent) {
      req = https.request({
        hostname: targetHost,
        port: targetPort,
        path: pathWithQuery,
        method,
        headers,
        agent: tunnelAgent,
      })
    } else if (isHttps) {
      req = https.request({
        ...tlsOptions,
        hostname: targetHost,
        port: targetPort,
        path: pathWithQuery,
        method,
        headers,
        agent: false,
      })
    } else {
      req = http.request({
        hostname: targetHost,
        port: targetPort,
        path: pathWithQuery,
        method,
        headers,
        agent: false,
      })
    }

    const onAbort = () => {
      const reason = signal?.reason instanceof Error ? signal.reason : new Error('Aborted')
      req.destroy(reason)
      cleanupTunnel()
      if (!settled) {
        settled = true
        reject(reason)
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    req.once('response', res => {
      if (settled) {
        res.destroy()
        cleanupTunnel()
        return
      }
      settled = true
      const finish = () => {
        signal?.removeEventListener('abort', onAbort)
        cleanupTunnel()
      }
      const rawLoc = res.headers.location
      const location = Array.isArray(rawLoc)
        ? (rawLoc[0]?.trim() || null)
        : (typeof rawLoc === 'string' && rawLoc.trim() ? rawLoc.trim() : null)
      resolve({
        status: res.statusCode ?? 500,
        location,
        res,
        req,
        finish,
      })
    })
    req.once('error', err => {
      signal?.removeEventListener('abort', onAbort)
      cleanupTunnel()
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    if (bodyBuf) req.write(bodyBuf)
    req.end()
  })
}

export async function nodeOpenSSLFetch(
  urlStr: string,
  init: RequestInit | undefined,
  proxyRule: ParsedProxyRule,
  tlsOptionsOrConfig?: tls.ConnectionOptions | NodeOpenSSLFetchOptions,
): Promise<Response> {
  const config: NodeOpenSSLFetchOptions =
    tlsOptionsOrConfig &&
    ('tlsOptions' in tlsOptionsOrConfig || 'maxRedirects' in tlsOptionsOrConfig || 'resolveProxyRule' in tlsOptionsOrConfig)
      ? (tlsOptionsOrConfig as NodeOpenSSLFetchOptions)
      : { tlsOptions: tlsOptionsOrConfig as tls.ConnectionOptions | undefined }
  const maxRedirects = config.maxRedirects ?? MAX_REDIRECTS
  const redirectMode = init?.redirect ?? 'follow'

  let currentUrl = new URL(urlStr)
  if (currentUrl.protocol !== 'https:' && currentUrl.protocol !== 'http:') {
    throw new Error(`Unsupported protocol: ${currentUrl.protocol}`)
  }
  const signal = init?.signal ?? undefined
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
  }
  let method = (init?.method ?? 'GET').toUpperCase()
  const headers = normalizeHeadersRecord(init?.headers)
  if (!Object.keys(headers).some(k => k.toLowerCase() === 'accept-encoding')) {
    headers['Accept-Encoding'] = 'identity'
  }
  let bodyBuf: Buffer | undefined
  if (typeof init?.body === 'string') {
    bodyBuf = Buffer.from(init.body, 'utf8')
  } else if (init?.body instanceof Uint8Array) {
    bodyBuf = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength)
  }
  if (bodyBuf && !Object.keys(headers).some(k => k.toLowerCase() === 'content-length')) {
    headers['Content-Length'] = String(bodyBuf.byteLength)
  }

  let currentProxyRule = proxyRule
  for (let redirects = 0; ; redirects++) {
    const hop = await nodeOpenSSLRequestOnce(
      currentUrl,
      method,
      headers,
      bodyBuf,
      currentProxyRule,
      signal,
      config.tlsOptions,
    )

    if (REDIRECT_STATUSES.has(hop.status) && hop.location !== null && redirectMode !== 'manual') {
      hop.res.resume()
      hop.res.destroy()
      hop.req.destroy()
      hop.finish()

      if (redirectMode === 'error') {
        throw new TypeError(`Redirect blocked (redirect=error, HTTP ${hop.status})`)
      }
      if (redirects >= maxRedirects) {
        throw new TypeError(`Too many redirects (exceeded ${maxRedirects})`)
      }

      let nextUrl: URL
      try {
        nextUrl = new URL(hop.location, currentUrl)
      } catch {
        throw new TypeError(`Invalid redirect Location header: ${hop.location}`)
      }
      if (nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') {
        throw new TypeError(`Unsupported redirect protocol: ${nextUrl.protocol}`)
      }

      const dropBody =
        (hop.status === 303 && method !== 'GET' && method !== 'HEAD') ||
        ((hop.status === 301 || hop.status === 302) && method === 'POST')
      if (dropBody) {
        method = 'GET'
        bodyBuf = undefined
        deleteHeadersCaseInsensitive(headers, BODY_HEADERS)
      }

      if (nextUrl.origin !== currentUrl.origin) {
        deleteHeadersCaseInsensitive(headers, SENSITIVE_CROSS_ORIGIN_HEADERS)
        deleteHeadersCaseInsensitive(headers, new Set(['host']))
      }

      currentUrl = nextUrl
      if (config.resolveProxyRule) {
        currentProxyRule = await config.resolveProxyRule(currentUrl.href)
      }
      continue
    }

    try {
      return incomingMessageToResponse(hop.res, hop.req, hop.finish)
    } catch (err) {
      hop.res.destroy()
      hop.req.destroy()
      hop.finish()
      throw err
    }
  }
}

export interface ResilientElectronFetchOptions {
  primaryFetch: FetchLike
  resolveProxy: (url: string) => Promise<string>
  fallbackFetch?: (url: string, init: RequestInit | undefined, rule: ParsedProxyRule) => Promise<Response>
  originCacheTtlMs?: number
}

/**
 * Wraps Electron's Chromium `net.fetch` with an automatic Node.js OpenSSL fallback
 * (preserving Windows system HTTP proxy rules via `session.resolveProxy`) when Chromium's
 * BoringSSL stack fails TLS handshake or closes the socket with `net::ERR_CONNECTION_CLOSED`.
 */
export function createResilientElectronFetch(options: ResilientElectronFetchOptions): FetchLike {
  const { primaryFetch, resolveProxy, originCacheTtlMs = 10 * 60_000 } = options
  const resolveSingleProxyRule = async (nextUrl: string): Promise<ParsedProxyRule> => {
    let pac = 'DIRECT'
    try {
      pac = await resolveProxy(nextUrl)
    } catch {
      pac = 'DIRECT'
    }
    return parseElectronProxyRules(pac)[0] ?? { kind: 'direct' }
  }
  const fallbackImpl =
    options.fallbackFetch ??
    ((url: string, init: RequestInit | undefined, rule: ParsedProxyRule) =>
      nodeOpenSSLFetch(url, init, rule, { resolveProxyRule: resolveSingleProxyRule }))
  const preferFallbackByOrigin = new Map<string, number>()

  const tryFallback = async (urlStr: string, init: RequestInit | undefined): Promise<{ ok: true; response: Response } | { ok: false; error?: unknown }> => {
    let pac = 'DIRECT'
    try {
      pac = await resolveProxy(urlStr)
    } catch {
      pac = 'DIRECT'
    }
    const rules = parseElectronProxyRules(pac)
    if (rules.length === 0) return { ok: false }
    let lastErr: unknown
    for (const rule of rules) {
      if (init?.signal?.aborted) return { ok: false, error: init.signal.reason ?? new Error('Aborted') }
      try {
        const response = await fallbackImpl(urlStr, init, rule)
        return { ok: true, response }
      } catch (err) {
        lastErr = err
      }
    }
    return { ok: false, error: lastErr }
  }

  return async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let origin = ''
    try { origin = new URL(urlStr).origin } catch { origin = '' }

    const cachedUntil = origin ? preferFallbackByOrigin.get(origin) : undefined
    if (cachedUntil !== undefined && cachedUntil > Date.now()) {
      const fb = await tryFallback(urlStr, init)
      if (fb.ok) return fb.response
      if (init?.signal?.aborted) throw init.signal.reason ?? new Error('Aborted')
      preferFallbackByOrigin.delete(origin)
    }

    try {
      return await primaryFetch(input, init)
    } catch (primaryErr) {
      if (init?.signal?.aborted || !isElectronTlsOrConnClosedError(primaryErr)) {
        throw primaryErr
      }
      const fb = await tryFallback(urlStr, init)
      if (fb.ok) {
        if (origin) preferFallbackByOrigin.set(origin, Date.now() + originCacheTtlMs)
        return fb.response
      }
      throw primaryErr
    }
  }
}

function hasIncompleteToolCallArgs(
  calls: Iterable<ToolCall>,
  fallbackArgs?: ReadonlyMap<ToolCall, string>,
): boolean {
  for (const tc of calls) {
    const raw = (typeof tc.function?.arguments === 'string' ? tc.function.arguments : '').trim()
      || (fallbackArgs?.get(tc) ?? '').trim()
    if (raw.length === 0) continue
    try {
      JSON.parse(raw)
    } catch {
      return true
    }
  }
  return false
}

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
  contextTokens?: number
  maxOutputTokens?: number
  encryptedApiKey?: string | null
}

interface StoredProviderFile {
  formatVersion: 1
  activeProvider: AgentProviderKind
  autoApprove?: boolean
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
  private autoApprove = true
  private readonly profiles: Record<
    AgentProviderKind,
    { baseUrl: string; model: string; contextTokens: number; maxOutputTokens: number }
  > = {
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
      if (typeof raw.autoApprove === 'boolean') {
        this.autoApprove = raw.autoApprove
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
          if (
            typeof item.contextTokens === 'number' &&
            Number.isSafeInteger(item.contextTokens) &&
            item.contextTokens >= MIN_AGENT_CONTEXT_TOKENS &&
            item.contextTokens <= MAX_AGENT_CONTEXT_TOKENS
          ) {
            this.profiles[kind].contextTokens = item.contextTokens
          }
          if (
            typeof item.maxOutputTokens === 'number' &&
            Number.isSafeInteger(item.maxOutputTokens) &&
            item.maxOutputTokens >= MIN_AGENT_MAX_OUTPUT_TOKENS &&
            item.maxOutputTokens <= MAX_AGENT_MAX_OUTPUT_TOKENS &&
            item.maxOutputTokens < this.profiles[kind].contextTokens
          ) {
            this.profiles[kind].maxOutputTokens = item.maxOutputTokens
          }
          if (typeof item.encryptedApiKey === 'string' && item.encryptedApiKey.length > 0 && await this.cipher.isAvailable()) {
            try {
              const decrypted = await this.cipher.decrypt(item.encryptedApiKey)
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
      contextTokens: this.profiles[kind].contextTokens,
      maxOutputTokens: this.profiles[kind].maxOutputTokens,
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
      encryptionAvailable: await this.cipher.isAvailable(),
    }
  }

  isAutoApproveEnabled(): boolean {
    return this.autoApprove
  }

  async setAutoApprove(enabled: boolean): Promise<boolean> {
    await this.ensureLoaded()
    this.autoApprove = enabled
    await this.persistCurrent()
    return this.autoApprove
  }

  private persistCurrent(): Promise<void> {
    const payload: StoredProviderFile = {
      formatVersion: 1,
      activeProvider: this.activeProvider,
      autoApprove: this.autoApprove,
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
    return next
  }

  async update(input: AgentProviderUpdate): Promise<AgentProviderView> {
    await this.ensureLoaded()
    const kind = input.provider
    this.activeProvider = kind
    const prev = this.profiles[kind]
    const nextContextTokens = input.contextTokens ?? prev.contextTokens
    const nextMaxOutputTokens = Math.min(
      input.maxOutputTokens ?? prev.maxOutputTokens,
      Math.max(MIN_AGENT_MAX_OUTPUT_TOKENS, nextContextTokens - 1024),
    )
    this.profiles[kind] = {
      baseUrl: input.baseUrl,
      model: input.model,
      contextTokens: nextContextTokens,
      maxOutputTokens: nextMaxOutputTokens,
    }
    if (input.clearApiKey) {
      this.memoryKeys.delete(kind)
      this.encryptedKeys.delete(kind)
    } else if (input.apiKey !== undefined && input.apiKey.length > 0) {
      this.memoryKeys.set(kind, input.apiKey)
      if (await this.cipher.isAvailable()) {
        this.encryptedKeys.set(kind, await this.cipher.encrypt(input.apiKey))
      } else {
        this.encryptedKeys.delete(kind)
      }
    }

    await this.persistCurrent()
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
        contextLength: profile.contextTokens,
        maxOutputTokens: profile.maxOutputTokens,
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
  private readonly onRetry?: (event: LLMRetryEvent) => void

  constructor(
    private readonly fetchImpl: FetchLike = globalThis.fetch,
    options: RimeOpticsLLMBackendOptions = {},
  ) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 60_000
    this.idleTimeoutMs = options.idleTimeoutMs ?? 120_000
    this.errorBodyTimeoutMs = options.errorBodyTimeoutMs ?? Math.min(this.idleTimeoutMs, 10_000)
    this.maxErrorBodyBytes = options.maxErrorBodyBytes ?? 8192
    this.maxRetries = options.maxRetries ?? 4
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500
    this.onRetry = options.onRetry
  }

  private computeRetryDelayMs(attempt: number): number {
    return Math.min(8_000, this.retryBaseDelayMs * 2 ** Math.min(attempt, 6))
  }

  private normalizeTransportError(err: unknown, fallbackMessage: string): NormalizedError {
    const normalized = normalizeError(err)
    if (normalized.category === 'provider' && !normalized.retryable && isRetryableTransportError(err)) {
      return {
        category: 'provider',
        message: normalized.message || fallbackMessage,
        retryable: true,
        cause: err,
      }
    }
    return normalized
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
    startingAttempt = 0,
  ): Promise<
    | { ok: true; response: Response; controller: AbortController; cleanupSignalLink: () => void; nextAttempt: number }
    | { ok: false; chunk: StreamChunk }
  > {
    for (let attempt = startingAttempt; attempt <= this.maxRetries; attempt++) {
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
          cache: 'no-store',
          signal: controller.signal,
        })
      } catch (err) {
        clearTimeout(connectTimer)
        cleanupSignalLink()
        const effectiveErr = timedOutConnect && !signal?.aborted
          ? new Error(`LLM connection timed out after ${this.connectTimeoutMs}ms`)
          : err
        const msg = effectiveErr instanceof Error ? effectiveErr.message : 'Network error'
        if (!signal?.aborted && attempt < this.maxRetries) {
          const waitMs = this.computeRetryDelayMs(attempt)
          this.onRetry?.({ attempt: attempt + 1, maxRetries: this.maxRetries, delayMs: waitMs, reason: msg })
          try {
            await abortableDelay(waitMs, signal)
            continue
          } catch (abortErr) {
            const abortMsg = abortErr instanceof Error ? abortErr.message : 'Aborted'
            return { ok: false, chunk: { type: 'error', message: abortMsg, error: normalizeError(abortErr) } }
          }
        }
        return { ok: false, chunk: { type: 'error', message: msg, error: this.normalizeTransportError(effectiveErr, msg) } }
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
          const waitMs = parseRetryAfterMs(response.headers, this.computeRetryDelayMs(attempt))
          this.onRetry?.({
            attempt: attempt + 1,
            maxRetries: this.maxRetries,
            delayMs: waitMs,
            reason: `HTTP ${response.status}`,
          })
          try {
            await abortableDelay(waitMs, signal)
            continue
          } catch (abortErr) {
            const msg = abortErr instanceof Error ? abortErr.message : 'Aborted'
            return { ok: false, chunk: { type: 'error', message: msg, error: normalizeError(abortErr) } }
          }
        }
        const message = `API error ${response.status}: ${text.slice(0, 1200)}`
        if (isProviderContextOverflowError(response.status, text)) {
          return {
            ok: false,
            chunk: {
              type: 'error',
              message,
              error: { category: 'context_overflow', message, retryable: true },
            },
          }
        }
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
        if (!signal?.aborted && attempt < this.maxRetries) {
          const waitMs = this.computeRetryDelayMs(attempt)
          this.onRetry?.({ attempt: attempt + 1, maxRetries: this.maxRetries, delayMs: waitMs, reason: 'No response body' })
          try {
            await abortableDelay(waitMs, signal)
            continue
          } catch (abortErr) {
            const msg = abortErr instanceof Error ? abortErr.message : 'Aborted'
            return { ok: false, chunk: { type: 'error', message: msg, error: normalizeError(abortErr) } }
          }
        }
        const errMsg = 'LLM stream closed unexpectedly: No response body'
        return {
          ok: false,
          chunk: { type: 'error', message: errMsg, error: this.normalizeTransportError(errMsg, errMsg) },
        }
      }

      return { ok: true, response, controller, cleanupSignalLink, nextAttempt: attempt }
    }

    const exhaustedMsg = 'Exhausted LLM request retries'
    return {
      ok: false,
      chunk: { type: 'error', message: exhaustedMsg, error: this.normalizeTransportError(exhaustedMsg, exhaustedMsg) },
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

  private teardownSSEStream(
    response: Response,
    reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
    controller: AbortController,
    cleanupSignalLink: () => void,
  ): void {
    try {
      if (reader) {
        void reader.cancel().catch(() => {})
      } else if (response.body && !response.body.locked) {
        void response.body.cancel().catch(() => {})
      }
      if (!controller.signal.aborted) {
        controller.abort()
      }
      if (reader) {
        try {
          reader.releaseLock()
        } catch {
          // Lock may already be released or still settling cancel.
        }
      }
    } finally {
      cleanupSignalLink()
    }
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
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'Cache-Control': 'no-cache',
    }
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
    let bodyJson = JSON.stringify(body)
    let retriedWithoutMaxTokens = false
    const finalizeCalls = (calls: readonly ToolCall[]) => this.finalizeToolCalls(calls, sanitizedMessages)

    let attempt = 0
    while (true) {
      const opened = await this.openSSEStream(url, headers, bodyJson, signal, attempt)
      if (!opened.ok) {
        if (
          !retriedWithoutMaxTokens &&
          body.max_tokens !== undefined &&
          opened.chunk.type === 'error' &&
          opened.chunk.error?.category !== 'context_overflow' &&
          /API error 400:/i.test(opened.chunk.message) &&
          MAX_TOKENS_PARAM_ERROR_RE.test(opened.chunk.message)
        ) {
          retriedWithoutMaxTokens = true
          delete body.max_tokens
          bodyJson = JSON.stringify(body)
          continue
        }
        yield opened.chunk
        return
      }
      attempt = opened.nextAttempt

      const { response, controller, cleanupSignalLink } = opened
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      const decoder = new TextDecoder()
      let buffer = ''
      let emittedContentDelta = false
      let emittedSubstantiveContent = false
      let emittedToolCalls = false
      let sawReasoningDelta = false
      let receivedTerminalSignal = false
      const pendingToolCalls = new Map<number, ToolCall>()
      const callIdToIndex = new Map<string, number>()

      function* processLines(rawLines: string[]): Generator<StreamChunk, boolean, undefined> {
        for (const rawLine of rawLines) {
          const line = rawLine.trim()
          if (!line || line.startsWith(':')) continue
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') {
            receivedTerminalSignal = true
            if (pendingToolCalls.size > 0) {
              if (hasIncompleteToolCallArgs(pendingToolCalls.values())) {
                throw new Error('LLM stream closed unexpectedly with incomplete tool call arguments')
              }
              emittedToolCalls = true
              yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
              pendingToolCalls.clear()
            }
            if (!emittedSubstantiveContent && !emittedToolCalls) {
              throw new Error(
                sawReasoningDelta
                  ? 'LLM returned an empty response after reasoning (no visible text or tool calls)'
                  : 'LLM returned an empty response (no text or tool calls)',
              )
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
            receivedTerminalSignal = true
            const message = typeof parsed.error?.message === 'string' ? parsed.error.message : JSON.stringify(parsed.error)
            const errObj = CONTEXT_OVERFLOW_MSG_RE.test(message)
              ? { category: 'context_overflow' as const, message, retryable: true }
              : normalizeError(parsed.error)
            yield { type: 'error', message, error: errObj }
            return true
          }
          const choice = parsed?.choices?.[0]
          const delta = choice?.delta ?? choice?.message
          if (
            (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) ||
            (typeof delta?.reasoning === 'string' && delta.reasoning.length > 0)
          ) {
            sawReasoningDelta = true
          }
          if (typeof delta?.content === 'string' && delta.content.length > 0) {
            emittedContentDelta = true
            if (delta.content.trim().length > 0) emittedSubstantiveContent = true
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
            receivedTerminalSignal = true
            if (pendingToolCalls.size > 0) {
              if (finishReason === 'length' && hasIncompleteToolCallArgs(pendingToolCalls.values())) {
                throw new Error('LLM tool call arguments truncated by max_tokens')
              }
              emittedToolCalls = true
              yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
              pendingToolCalls.clear()
            }
            if (!emittedSubstantiveContent && !emittedToolCalls) {
              if (finishReason === 'length') {
                throw new Error(
                  sawReasoningDelta
                    ? 'LLM response hit max_tokens during reasoning before producing visible output or tool calls'
                    : 'LLM response hit max_tokens with empty output',
                )
              }
              throw new Error(`LLM returned an empty response (finish_reason=${finishReason}, no text or tool calls)`)
            }
            yield { type: 'done', usage }
            return true
          }
        }
        return false
      }

      let shouldRetry = false
      let retryWaitMs = 0
      try {
        reader = response.body!.getReader()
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
        if (!receivedTerminalSignal) {
          if (!emittedContentDelta && pendingToolCalls.size === 0) {
            throw new Error('LLM stream closed unexpectedly before receiving any response')
          }
          if (pendingToolCalls.size > 0 && hasIncompleteToolCallArgs(pendingToolCalls.values())) {
            throw new Error('LLM stream closed unexpectedly with incomplete tool call arguments')
          }
          throw new Error('LLM stream closed unexpectedly before completion marker')
        }
        if (pendingToolCalls.size > 0) {
          yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
        }
        yield { type: 'done' }
        return
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Stream interrupted'
        if (!signal?.aborted && !emittedContentDelta && attempt < this.maxRetries && isRetryableTransportError(err)) {
          retryWaitMs = this.computeRetryDelayMs(attempt)
          this.onRetry?.({ attempt: attempt + 1, maxRetries: this.maxRetries, delayMs: retryWaitMs, reason: msg })
          attempt++
          shouldRetry = true
        } else {
          yield { type: 'error', message: msg, error: this.normalizeTransportError(err, msg) }
          return
        }
      } finally {
        this.teardownSSEStream(response, reader, controller, cleanupSignalLink)
      }

      if (shouldRetry) {
        try {
          await abortableDelay(retryWaitMs, signal)
        } catch (abortErr) {
          const abortMsg = abortErr instanceof Error ? abortErr.message : 'Aborted'
          yield { type: 'error', message: abortMsg, error: normalizeError(abortErr) }
          return
        }
      }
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
      Accept: 'text/event-stream',
      'Cache-Control': 'no-cache',
      'anthropic-version': '2023-06-01',
    }
    if (config.apiKey.trim().length > 0) {
      headers['x-api-key'] = config.apiKey
    }
    const bodyJson = JSON.stringify(body)

    let attempt = 0
    while (true) {
      const opened = await this.openSSEStream(url, headers, bodyJson, signal, attempt)
      if (!opened.ok) {
        yield opened.chunk
        return
      }
      attempt = opened.nextAttempt

      const { response, controller, cleanupSignalLink } = opened
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      const decoder = new TextDecoder()
      let buffer = ''
      let currentEvent = ''
      let emittedContentDelta = false
      let emittedSubstantiveContent = false
      let emittedToolCalls = false
      let sawReasoningDelta = false
      let receivedTerminalSignal = false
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
            if (cb?.type === 'thinking') {
              sawReasoningDelta = true
            } else if (cb?.type === 'tool_use' && typeof cb.name === 'string' && cb.name.length > 0) {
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
            if (delta?.type === 'thinking_delta') {
              sawReasoningDelta = true
            } else if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
              emittedContentDelta = true
              if (delta.text.trim().length > 0) emittedSubstantiveContent = true
              yield { type: 'content_delta', delta: delta.text }
            } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
              const idx = typeof parsed.index === 'number' ? parsed.index : fallbackIndex - 1
              const tc = pendingToolCalls.get(idx)
              if (tc) tc.function.arguments += delta.partial_json
            }
          } else if (eventKind === 'message_delta') {
            const stopReason = parsed?.delta?.stop_reason
            if (stopReason === 'tool_use' || stopReason === 'end_turn' || stopReason === 'stop_sequence' || stopReason === 'max_tokens') {
              receivedTerminalSignal = true
              if (pendingToolCalls.size > 0) {
                if (stopReason === 'max_tokens' && hasIncompleteToolCallArgs(pendingToolCalls.values(), initialInputArgs)) {
                  throw new Error('LLM tool call arguments truncated by max_tokens')
                }
                emittedToolCalls = true
                yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
                pendingToolCalls.clear()
              }
              if (!emittedSubstantiveContent && !emittedToolCalls) {
                if (stopReason === 'max_tokens') {
                  throw new Error(
                    sawReasoningDelta
                      ? 'LLM response hit max_tokens during reasoning before producing visible output or tool calls'
                      : 'LLM response hit max_tokens with empty output',
                  )
                }
                throw new Error(`LLM returned an empty response (stop_reason=${stopReason}, no text or tool calls)`)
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
            receivedTerminalSignal = true
            if (pendingToolCalls.size > 0) {
              if (hasIncompleteToolCallArgs(pendingToolCalls.values(), initialInputArgs)) {
                throw new Error('LLM stream closed unexpectedly with incomplete tool call arguments')
              }
              emittedToolCalls = true
              yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
              pendingToolCalls.clear()
            }
            if (!emittedSubstantiveContent && !emittedToolCalls) {
              throw new Error(
                sawReasoningDelta
                  ? 'LLM returned an empty response after reasoning (no visible text or tool calls)'
                  : 'LLM returned an empty response (no text or tool calls)',
              )
            }
            yield { type: 'done' }
            return true
          } else if (eventKind === 'error') {
            receivedTerminalSignal = true
            const message = typeof parsed?.error?.message === 'string' ? parsed?.error?.message : 'Anthropic API error'
            const errObj = CONTEXT_OVERFLOW_MSG_RE.test(message)
              ? { category: 'context_overflow' as const, message, retryable: true }
              : normalizeError(parsed?.error ?? message)
            yield { type: 'error', message, error: errObj }
            return true
          }
        }
        return false
      }

      let shouldRetry = false
      let retryWaitMs = 0
      try {
        reader = response.body!.getReader()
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
        if (!receivedTerminalSignal) {
          if (!emittedContentDelta && pendingToolCalls.size === 0) {
            throw new Error('LLM stream closed unexpectedly before receiving any response')
          }
          if (pendingToolCalls.size > 0 && hasIncompleteToolCallArgs(pendingToolCalls.values(), initialInputArgs)) {
            throw new Error('LLM stream closed unexpectedly with incomplete tool call arguments')
          }
          throw new Error('LLM stream closed unexpectedly before completion marker')
        }
        if (pendingToolCalls.size > 0) {
          yield { type: 'tool_calls_complete', toolCalls: finalizeCalls(Array.from(pendingToolCalls.values())) }
        }
        yield { type: 'done' }
        return
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Stream interrupted'
        if (!signal?.aborted && !emittedContentDelta && attempt < this.maxRetries && isRetryableTransportError(err)) {
          retryWaitMs = this.computeRetryDelayMs(attempt)
          this.onRetry?.({ attempt: attempt + 1, maxRetries: this.maxRetries, delayMs: retryWaitMs, reason: msg })
          attempt++
          shouldRetry = true
        } else {
          yield { type: 'error', message: msg, error: this.normalizeTransportError(err, msg) }
          return
        }
      } finally {
        this.teardownSSEStream(response, reader, controller, cleanupSignalLink)
      }

      if (shouldRetry) {
        try {
          await abortableDelay(retryWaitMs, signal)
        } catch (abortErr) {
          const abortMsg = abortErr instanceof Error ? abortErr.message : 'Aborted'
          yield { type: 'error', message: abortMsg, error: normalizeError(abortErr) }
          return
        }
      }
    }
  }
}
