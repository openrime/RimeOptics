import { describe, expect, it } from 'vitest'
import type { ProjectBridge, ServiceResult } from '../shared/contracts'
import { historyReader } from './science-history'

describe('session-local pending history reads', () => {
  it('shares effect replay, then reads again after settlement (including BUSY)', async () => {
    const read = historyReader()
    let resolve!: (v: ServiceResult) => void
    let calls = 0
    const bridge = { history: () => { calls++; return new Promise<ServiceResult>(r => { resolve = r }) } } as ProjectBridge
    const first = read(bridge, 'session-a')
    expect(read(bridge, 'session-a')).toBe(first)
    expect(calls).toBe(1)
    resolve({ status: 'error', code: 'BUSY', message: 'busy' })
    await first
    const retry = read(bridge, 'session-a')
    expect(calls).toBe(2)
    resolve({ status: 'ok', value: ['pin'] })
    await retry
    expect(read(bridge, 'session-a')).not.toBe(retry)
    resolve({ status: 'ok', value: [] })
  })
  it('deduplicates every pending bridge/session pair across rapid A → B → A changes', async () => {
    const read = historyReader()
    const resolves: ((v: ServiceResult) => void)[] = []
    let calls = 0
    const bridge = { history: () => { calls++; return new Promise<ServiceResult>(r => resolves.push(r)) } } as ProjectBridge
    const a1 = read(bridge, 'a')
    const b = read(bridge, 'b')
    const a2 = read(bridge, 'a')
    expect(a2).toBe(a1)
    expect(b).not.toBe(a1)
    expect(calls).toBe(2)

    resolves[0]({ status: 'ok', value: ['old-project'] })
    await a1
    const a3 = read(bridge, 'a')
    expect(a3).not.toBe(a1)
    expect(calls).toBe(3)
    expect(read(bridge, 'b')).toBe(b)

    resolves[1]({ status: 'ok', value: ['other-project'] })
    resolves[2]({ status: 'ok', value: ['refreshed-a'] })
    await Promise.all([b, a3])
  })

  it('isolates equal sessions by bridge and never caches settled results', async () => {
    const read = historyReader()
    const resolves: ((v: ServiceResult) => void)[] = []
    const makeBridge = () => ({ history: () => new Promise<ServiceResult>(r => resolves.push(r)) }) as ProjectBridge
    const bridgeA = makeBridge(), bridgeB = makeBridge()
    const first = read(bridgeA, 'same-session')
    const separateBridge = read(bridgeB, 'same-session')
    expect(separateBridge).not.toBe(first)
    resolves[0]({ status: 'ok', value: [] })
    await first
    const settledAgain = read(bridgeA, 'same-session')
    expect(settledAgain).not.toBe(first)
    resolves[1]({ status: 'ok', value: [] })
    resolves[2]({ status: 'ok', value: [] })
    await Promise.all([separateBridge, settledAgain])
  })
})
