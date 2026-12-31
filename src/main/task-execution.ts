import { AsyncLocalStorage } from 'node:async_hooks'
import type { CommandRecord } from '../shared/tasks'

export interface ExecutionContext {
  signal?: AbortSignal
  onCommand?: (record: CommandRecord) => void
}

const storage = new AsyncLocalStorage<ExecutionContext>()

export function withExecutionContext<T>(context: ExecutionContext, work: () => T): T {
  return storage.run(context, work)
}

export function executionContext(): ExecutionContext | undefined {
  return storage.getStore()
}

/** Classifies process completion separately from scientific/goal validity. */
export function classifyTaskResult(value: unknown, abortRequested: boolean): 'succeeded' | 'failed' | 'cancelled' {
  if (value && typeof value === 'object' && (value as Record<string, unknown>).status === 'ok') value = (value as Record<string, unknown>).value
  if (hasError(value)) return 'failed'
  if (abortRequested && hasCancelledCommand(value)) return 'cancelled'
  if (isCompletedEngineExecution(value)) return 'succeeded'
  return abortRequested ? 'cancelled' : 'failed'
}

function hasError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return Boolean(v.error) || v.success === false
}

function hasCancelledCommand(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (v.cancelled === true) return true
  const commands = Array.isArray(v.commands) ? v.commands : Array.isArray(v.commandRecords) ? v.commandRecords : v.command ? [v.command] : []
  return commands.some(command => !!command && typeof command === 'object' && (command as Record<string, unknown>).cancelled === true)
}

function isCompletedEngineExecution(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const root = value as Record<string, unknown>
  const manifest = root.manifest && typeof root.manifest === 'object' ? root.manifest as Record<string, unknown> : root
  const summary = root.summary && typeof root.summary === 'object' ? root.summary as Record<string, unknown> : undefined
  const execution = manifest.execution && typeof manifest.execution === 'object'
    ? manifest.execution as Record<string, unknown>
    : summary?.execution && typeof summary.execution === 'object' ? summary.execution as Record<string, unknown> : undefined
  const complete = execution?.complete === true || execution?.completed === true
  const exitCode = execution?.exit_code ?? execution?.exitCode ?? root.exitCode
  if (root.execution === 'completed' || root.execution === 'planned') return true
  return complete && typeof exitCode === 'number' && exitCode >= 0 && exitCode <= 3
}
