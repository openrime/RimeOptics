import { DEFAULT_DESIGN_BRIEF, type DesignBrief, type PinnedResourceRef } from './agent-context'

export const AGENT_PROVIDER_KINDS = ['openai_compatible', 'anthropic', 'ollama'] as const
export type AgentProviderKind = (typeof AGENT_PROVIDER_KINDS)[number]

export const MIN_AGENT_CONTEXT_TOKENS = 16_384
export const MAX_AGENT_CONTEXT_TOKENS = 2_000_000
export const DEFAULT_AGENT_CONTEXT_TOKENS = 1_000_000
export const DEFAULT_OLLAMA_CONTEXT_TOKENS = 131_072
export const MIN_AGENT_MAX_OUTPUT_TOKENS = 1_024
export const MAX_AGENT_MAX_OUTPUT_TOKENS = 131_072
export const DEFAULT_AGENT_MAX_OUTPUT_TOKENS = 32_768
export const DEFAULT_OLLAMA_MAX_OUTPUT_TOKENS = 16_384

export const DEFAULT_AGENT_PROVIDERS: Record<
  AgentProviderKind,
  { baseUrl: string; model: string; contextTokens: number; maxOutputTokens: number }
> = {
  openai_compatible: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1',
    contextTokens: DEFAULT_AGENT_CONTEXT_TOKENS,
    maxOutputTokens: DEFAULT_AGENT_MAX_OUTPUT_TOKENS,
  },
  anthropic: {
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    contextTokens: DEFAULT_AGENT_CONTEXT_TOKENS,
    maxOutputTokens: DEFAULT_AGENT_MAX_OUTPUT_TOKENS,
  },
  ollama: {
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    contextTokens: DEFAULT_OLLAMA_CONTEXT_TOKENS,
    maxOutputTokens: DEFAULT_OLLAMA_MAX_OUTPUT_TOKENS,
  },
}

export interface AgentProviderProfileView {
  provider: AgentProviderKind
  baseUrl: string
  model: string
  contextTokens?: number
  maxOutputTokens?: number
  hasApiKey: boolean
  maskedApiKey: string
  ready: boolean
}

export interface AgentProviderView extends AgentProviderProfileView {
  profiles: Record<AgentProviderKind, AgentProviderProfileView>
  encryptionAvailable: boolean
}

export interface AgentProviderUpdate {
  provider: AgentProviderKind
  baseUrl: string
  model: string
  contextTokens?: number
  maxOutputTokens?: number
  apiKey?: string
  clearApiKey?: boolean
}

export interface AgentUiContextInput {
  selectedEntityId: string | null
  pinnedResource: PinnedResourceRef | null
  brief: DesignBrief
}

export interface AgentProposalFieldDiff {
  label: string
  before: string
  after: string
}

export interface AgentProposalPayload {
  kind: 'pose_edit' | 'model_edit' | 'adopt_optimization' | 'prepare_runtime' | 'load_resource' | 'apply_design' | 'checkout_design_node'
  toolName: string
  summary: string
  fields: AgentProposalFieldDiff[]
  scopeNote?: string
  warning?: string
  auditDetails?: string
}

export interface AgentPendingApproval {
  runId: string
  toolCallId: string
  toolName: string
  argumentsJson: string
  reason: string
  proposalDigest?: string
  proposal?: AgentProposalPayload
}

export type AgentChatItem =
  | { kind: 'user'; id: string; ts: number; content: string }
  | { kind: 'assistant'; id: string; ts: number; content: string; toolCalls?: { id: string; name: string; arguments: string }[] }
  | { kind: 'tool_result'; id: string; ts: number; toolCallId: string; toolName: string; success: boolean; message: string }
  | { kind: 'system_note'; id: string; ts: number; tone: 'info' | 'warning' | 'error'; text: string }

export interface AgentSessionSummary {
  sessionId: string
  title: string
  updatedAt: number
  entryCount: number
}

export interface AgentContextStatus {
  contextTokens: number
  reserveOutputTokens: number
  triggerTokens: number
  estimatedUsedTokens: number
  compactionCount: number
  compactedEntryCount: number
  artifactCount: number
}

export interface AgentSessionView {
  sessionId: string
  sessions: AgentSessionSummary[]
  scopeMode: 'workbench' | 'project'
  projectName: string | null
  projectScopeId: string | null
  projectVersion: string | null
  state: 'idle' | 'running' | 'interrupted' | 'awaiting_approval' | 'settled'
  activeRunId: string | null
  resumableRunId: string | null
  staleBindingConflict: boolean
  pendingApproval: AgentPendingApproval | null
  autoApprove?: boolean
  contextStatus?: AgentContextStatus
  items: AgentChatItem[]
  provider: AgentProviderView
}

export type AgentStreamPacket =
  | { kind: 'run_started'; sessionId: string; runId: string; resumed: boolean }
  | { kind: 'text_delta'; sessionId: string; runId: string; delta: string }
  | { kind: 'tool_calls'; sessionId: string; runId: string; calls: { id: string; name: string; arguments: string }[] }
  | { kind: 'tool_result'; sessionId: string; runId: string; toolCallId: string; toolName: string; success: boolean; message: string }
  | { kind: 'state'; view: AgentSessionView }
  | { kind: 'calculation_completed'; report: unknown }
  | { kind: 'analysis_completed'; analysis: unknown }
  | { kind: 'tolerance_completed'; report: unknown }
  | { kind: 'dfx_completed'; report: unknown }
  | { kind: 'sweep_completed'; report: unknown }

export type AgentRequest =
  | { kind: 'getState' }
  | { kind: 'setProvider'; config: AgentProviderUpdate }
  | { kind: 'setAutoApprove'; autoApprove: boolean }
  | { kind: 'syncContext'; context: AgentUiContextInput }
  | { kind: 'send'; message: string; context?: AgentUiContextInput }
  | { kind: 'resume'; runId: string; context?: AgentUiContextInput }
  | { kind: 'resolveApproval'; toolCallId: string; decision: 'allow' | 'deny'; note?: string; context?: AgentUiContextInput }
  | { kind: 'abort' }
  | { kind: 'compact' }
  | { kind: 'newSession' }
  | { kind: 'selectSession'; sessionId: string }

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function extractAgentErrorMessage(error: unknown, fallback = 'Agent request failed.'): string {
  if (error instanceof AggregateError && Array.isArray(error.errors) && error.errors.length > 0) {
    const outer = error.message.trim()
    const inner = extractAgentErrorMessage(error.errors[0], '')
    if (outer && inner && !outer.includes(inner)) return `${outer}: ${inner}`
    if (inner) return inner
    if (outer) return outer
  }
  if (error instanceof Error) {
    const trimmed = error.message.trim()
    if (trimmed.length > 0) return trimmed
  }
  if (typeof error === 'string') {
    const trimmed = error.trim()
    if (trimmed.length > 0) return trimmed
  }
  if (isPlainObject(error)) {
    if (typeof error.message === 'string' && error.message.trim().length > 0) {
      return error.message.trim()
    }
    if (isPlainObject(error.error) && typeof error.error.message === 'string' && error.error.message.trim().length > 0) {
      return error.error.message.trim()
    }
  }
  return fallback
}

function hasExactKeys(v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional])
  return required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => allowed.has(k))
}

function isBoundedString(v: unknown, max: number, allowEmpty = false): v is string {
  return typeof v === 'string' && (allowEmpty ? v.length >= 0 : v.trim().length > 0) && v.length <= max
}

function isNoControlString(v: unknown, max: number, allowEmpty = true): v is string {
  return typeof v === 'string' && (allowEmpty || v.trim().length > 0) && v.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v)
}

export function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

export function validateAgentBaseUrl(rawUrl: unknown): string {
  if (!isNoControlString(rawUrl, 512, false)) throw new Error('Invalid provider Base URL.')
  const trimmed = rawUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Base URL must be a valid HTTP or HTTPS URL.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Base URL protocol must be https: or http:.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Base URL must not embed credentials.')
  }
  return trimmed.replace(/\/+$/, '')
}

export function validateAgentProviderUpdate(value: unknown): AgentProviderUpdate {
  if (
    !isPlainObject(value) ||
    !hasExactKeys(value, ['provider', 'baseUrl', 'model'], ['contextTokens', 'maxOutputTokens', 'apiKey', 'clearApiKey'])
  ) {
    throw new Error('Invalid provider configuration schema.')
  }
  if (typeof value.provider !== 'string' || !(AGENT_PROVIDER_KINDS as readonly string[]).includes(value.provider)) {
    throw new Error('Unsupported LLM provider kind.')
  }
  const baseUrl = validateAgentBaseUrl(value.baseUrl)
  if (!isNoControlString(value.model, 200, false)) {
    throw new Error('Enter a valid model identifier.')
  }
  if (value.contextTokens !== undefined) {
    if (
      typeof value.contextTokens !== 'number' ||
      !Number.isSafeInteger(value.contextTokens) ||
      value.contextTokens < MIN_AGENT_CONTEXT_TOKENS ||
      value.contextTokens > MAX_AGENT_CONTEXT_TOKENS
    ) {
      throw new Error(`Context window must be an integer between ${MIN_AGENT_CONTEXT_TOKENS} and ${MAX_AGENT_CONTEXT_TOKENS} tokens.`)
    }
  }
  if (value.maxOutputTokens !== undefined) {
    if (
      typeof value.maxOutputTokens !== 'number' ||
      !Number.isSafeInteger(value.maxOutputTokens) ||
      value.maxOutputTokens < MIN_AGENT_MAX_OUTPUT_TOKENS ||
      value.maxOutputTokens > MAX_AGENT_MAX_OUTPUT_TOKENS
    ) {
      throw new Error(`Max output tokens must be an integer between ${MIN_AGENT_MAX_OUTPUT_TOKENS} and ${MAX_AGENT_MAX_OUTPUT_TOKENS}.`)
    }
  }
  if (
    value.contextTokens !== undefined &&
    value.maxOutputTokens !== undefined &&
    value.maxOutputTokens >= value.contextTokens
  ) {
    throw new Error('Max output tokens must be strictly smaller than the context window.')
  }
  if (value.apiKey !== undefined && (!isNoControlString(value.apiKey, 4096, true))) {
    throw new Error('Invalid API key format.')
  }
  if (value.clearApiKey !== undefined && typeof value.clearApiKey !== 'boolean') {
    throw new Error('Invalid clearApiKey flag.')
  }
  return {
    provider: value.provider as AgentProviderKind,
    baseUrl,
    model: value.model.trim(),
    ...(value.contextTokens !== undefined ? { contextTokens: value.contextTokens } : {}),
    ...(value.maxOutputTokens !== undefined ? { maxOutputTokens: value.maxOutputTokens } : {}),
    ...(value.apiKey !== undefined && value.apiKey.trim().length > 0 ? { apiKey: value.apiKey.trim() } : {}),
    ...(value.clearApiKey === true ? { clearApiKey: true } : {}),
  }
}

export function validateAgentUiContext(value: unknown): AgentUiContextInput {
  if (!isPlainObject(value) || !hasExactKeys(value, ['selectedEntityId', 'pinnedResource', 'brief'])) {
    throw new Error('Invalid Agent UI context.')
  }
  if (value.selectedEntityId !== null && !isNoControlString(value.selectedEntityId, 200, false)) {
    throw new Error('Invalid selectedEntityId.')
  }
  let pinnedResource: PinnedResourceRef | null = null
  if (value.pinnedResource !== null) {
    if (!isPlainObject(value.pinnedResource) || !hasExactKeys(value.pinnedResource, ['kind', 'id', 'configuration', 'title'], ['summary'])) {
      throw new Error('Invalid pinned resource reference.')
    }
    const pr = value.pinnedResource
    if ((pr.kind !== 'lens' && pr.kind !== 'case') || !isNoControlString(pr.id, 120, false) || !isNoControlString(pr.title, 300, false)) {
      throw new Error('Invalid pinned resource fields.')
    }
    if (pr.configuration !== null && !isNoControlString(pr.configuration, 120, false)) {
      throw new Error('Invalid pinned resource configuration.')
    }
    if (pr.summary !== undefined && !isNoControlString(pr.summary, 1000, true)) {
      throw new Error('Invalid pinned resource summary.')
    }
    pinnedResource = {
      kind: pr.kind,
      id: pr.id,
      configuration: pr.configuration as string | null,
      title: pr.title,
      ...(typeof pr.summary === 'string' ? { summary: pr.summary } : {}),
    }
  }
  if (!isPlainObject(value.brief) || !hasExactKeys(value.brief, ['kind', 'eflMm', 'fNumber', 'imageFormat', 'band', 'maxTtlMm', 'notes'])) {
    throw new Error('Invalid DesignBrief schema.')
  }
  const b = value.brief
  if ((b.kind !== 'imaging' && b.kind !== 'free_space') ||
    !['', 'full_frame', 'aps_c', 'one_inch'].includes(String(b.imageFormat)) ||
    !['', 'visible', 'near_infrared'].includes(String(b.band)) ||
    !isNoControlString(b.eflMm, 64, true) ||
    !isNoControlString(b.fNumber, 64, true) ||
    !isNoControlString(b.maxTtlMm, 64, true) ||
    !isBoundedString(b.notes, 4000, true)) {
    throw new Error('Invalid DesignBrief values.')
  }
  return {
    selectedEntityId: value.selectedEntityId as string | null,
    pinnedResource,
    brief: {
      ...DEFAULT_DESIGN_BRIEF,
      kind: b.kind,
      eflMm: b.eflMm,
      fNumber: b.fNumber,
      imageFormat: b.imageFormat as DesignBrief['imageFormat'],
      band: b.band as DesignBrief['band'],
      maxTtlMm: b.maxTtlMm,
      notes: b.notes,
    },
  }
}

export function validateAgentRequest(value: unknown): AgentRequest {
  if (!isPlainObject(value) || typeof value.kind !== 'string') {
    throw new Error('Invalid Agent request.')
  }
  switch (value.kind) {
    case 'getState':
    case 'abort':
    case 'compact':
    case 'newSession':
      if (!hasExactKeys(value, ['kind'])) throw new Error('Invalid Agent request keys.')
      return { kind: value.kind }
    case 'setProvider':
      if (!hasExactKeys(value, ['kind', 'config'])) throw new Error('Invalid setProvider request.')
      return { kind: 'setProvider', config: validateAgentProviderUpdate(value.config) }
    case 'setAutoApprove':
      if (!hasExactKeys(value, ['kind', 'autoApprove']) || typeof value.autoApprove !== 'boolean') {
        throw new Error('Invalid setAutoApprove request.')
      }
      return { kind: 'setAutoApprove', autoApprove: value.autoApprove }
    case 'syncContext':
      if (!hasExactKeys(value, ['kind', 'context'])) throw new Error('Invalid syncContext request.')
      return { kind: 'syncContext', context: validateAgentUiContext(value.context) }
    case 'send':
      if (!hasExactKeys(value, ['kind', 'message'], ['context'])) throw new Error('Invalid send request.')
      if (!isBoundedString(value.message, 32000, false)) throw new Error('Message must be 1–32,000 characters.')
      return {
        kind: 'send',
        message: value.message.trim(),
        ...(value.context !== undefined ? { context: validateAgentUiContext(value.context) } : {}),
      }
    case 'resume':
      if (!hasExactKeys(value, ['kind', 'runId'], ['context'])) throw new Error('Invalid resume request.')
      if (typeof value.runId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.runId)) throw new Error('Invalid runId.')
      return {
        kind: 'resume',
        runId: value.runId,
        ...(value.context !== undefined ? { context: validateAgentUiContext(value.context) } : {}),
      }
    case 'resolveApproval':
      if (!hasExactKeys(value, ['kind', 'toolCallId', 'decision'], ['note', 'context'])) {
        throw new Error('Invalid resolveApproval request.')
      }
      if (!isNoControlString(value.toolCallId, 200, false)) throw new Error('Invalid toolCallId.')
      if (value.decision !== 'allow' && value.decision !== 'deny') throw new Error('Invalid approval decision.')
      if (value.note !== undefined && !isBoundedString(value.note, 1000, true)) throw new Error('Invalid approval note.')
      return {
        kind: 'resolveApproval',
        toolCallId: value.toolCallId,
        decision: value.decision,
        ...(typeof value.note === 'string' && value.note.trim() ? { note: value.note.trim() } : {}),
        ...(value.context !== undefined ? { context: validateAgentUiContext(value.context) } : {}),
      }
    case 'selectSession':
      if (!hasExactKeys(value, ['kind', 'sessionId'])) throw new Error('Invalid selectSession request.')
      if (typeof value.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.sessionId)) {
        throw new Error('Invalid sessionId.')
      }
      return { kind: 'selectSession', sessionId: value.sessionId }
    default:
      throw new Error('Unsupported Agent request kind.')
  }
}
