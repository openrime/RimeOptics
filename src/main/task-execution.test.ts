import { describe, expect, it } from 'vitest'
import { classifyTaskResult, executionContext, withExecutionContext } from './task-execution'

describe('classifyTaskResult', () => {
  it('lets completed Engine execution with accepted exit codes win a late abort', () => {
    for (const exitCode of [0, 1, 2, 3]) expect(classifyTaskResult({ manifest: { execution: { complete: true, exitCode } } }, true)).toBe('succeeded')
  })
  it('treats explicitly stopped/cancelled execution as cancelled after abort', () => {
    expect(classifyTaskResult({ commands: [{ cancelled: true }] }, true)).toBe('cancelled')
  })
  it('classifies complete execution regardless of scientific goal validity', () => {
    expect(classifyTaskResult({ summary: { execution: { complete: true, exit_code: 2 }, goalsMet: false } }, false)).toBe('succeeded')
  })
  it('keeps errors failed even when abort was requested', () => {
    expect(classifyTaskResult({ error: 'failed' }, true)).toBe('failed')
  })
  it('classifies incomplete work as cancelled only when abort was requested', () => {
    expect(classifyTaskResult({ manifest: { execution: { complete: false } } }, true)).toBe('cancelled')
    expect(classifyTaskResult({ manifest: { execution: { complete: false } } }, false)).toBe('failed')
  })
})

describe('execution context', () => {
  it('isolates nested async call chains and preserves command hooks', async () => {
    const a = { onCommand: () => undefined }
    const b = { signal: new AbortController().signal }
    await Promise.all([
      withExecutionContext(a, async () => { await Promise.resolve(); expect(executionContext()).toBe(a) }),
      withExecutionContext(b, async () => { await Promise.resolve(); expect(executionContext()).toBe(b) }),
    ])
    expect(executionContext()).toBeUndefined()
  })
})
