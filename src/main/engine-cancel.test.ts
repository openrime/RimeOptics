import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execute } from './engine'

const node = process.execPath
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('execute cancellation', () => {
  it('rejects an already-aborted signal without spawning', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'engine-cancel-'))
    const marker = join(dir, 'started')
    const controller = new AbortController(); controller.abort()
    await expect(execute(node, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'yes')`], dir, process.env, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    await rm(dir, { recursive: true, force: true })
  })

  it('cancels a running process and preserves its exit code', async () => {
    const controller = new AbortController()
    const result = execute(node, ['-e', 'setTimeout(() => {}, 10000)'], process.cwd(), process.env, undefined, controller.signal)
    await wait(100)
    controller.abort()
    const record = await result
    expect(record.cancelled).toBe(true)
  })

  it('does not label a process cancelled after it has completed', async () => {
    const controller = new AbortController()
    const record = await execute(node, ['-e', 'process.exit(7)'], process.cwd(), process.env, undefined, controller.signal)
    controller.abort()
    expect(record.exitCode).toBe(7)
    expect(record.cancelled).toBeUndefined()
  })

  it('decodes UTF-8 split across output chunks', async () => {
    const record = await execute(node, ['-e', "const b=Buffer.from('€'); process.stdout.write(b.subarray(0,1)); setTimeout(()=>process.stdout.write(b.subarray(1)),10)"], process.cwd())
    expect(record.stdout).toBe('€')
  })

  it('rejects a failed spawn without leaking a killer error', async () => {
    await expect(execute(join(tmpdir(), 'missing-executable-engine-test'), [], process.cwd())).rejects.toThrow('Cannot start the private runtime')
  })
})
