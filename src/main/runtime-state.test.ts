import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { RuntimeState } from './runtime-state'

const versions = { 'os-optics': '1', 'os-optics-kit': '2', 'os-optics-lens': '3', 'os-optics-lc': '4' }

async function fixture() {
  const base = resolve(await mkdtemp(join(tmpdir(), 'rime-runtime-state-')))
  const state = new RuntimeState(base), envId = 'candidate-test', root = state.candidateRoot(envId)
  await mkdir(root, { recursive: true })
  const report = { passed: true, envId, packages: versions }
  const { createHash } = await import('node:crypto')
  const reportBytes = Buffer.from(JSON.stringify(report))
  await writeFile(join(root, 'validation.json'), reportBytes)
  const manifest = { formatVersion: 1, envId, root, state: 'validated', switchable: true, versions: { ...versions }, createdAt: new Date().toISOString(), validation: { passed: true, file: 'validation.json', sha256: createHash('sha256').update(reportBytes).digest('hex') } }
  await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(state.activeFile, JSON.stringify({ formatVersion: 1, envId, root, previous: null, switchedAt: new Date().toISOString() }))
  return { state, root, manifest }
}

describe('runtime manifest schema parity', () => {
  const malformed: Array<[string, (manifest: any) => void]> = [
    ['formatVersion', m => { m.formatVersion = 999 }],
    ['switchable string', m => { m.switchable = 'true' }],
    ['switchable object', m => { m.switchable = {} }],
    ['wrong envId', m => { m.envId = 'other' }],
    ['wrong root', m => { m.root = '/wrong/root' }],
    ['missing version', m => { delete m.versions['os-optics'] }],
    ['wrong version type', m => { m.versions['os-optics-kit'] = 42 }],
  ]
  it.each(malformed)('rejects %s through manifest(), active(), and activeSync()', async (_name, mutate) => {
    const { state, root, manifest } = await fixture()
    mutate(manifest)
    await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest))
    await expect(state.manifest(root)).rejects.toThrow()
    await expect(state.active()).rejects.toThrow()
    expect(() => state.activeSync()).toThrow()
  })
  it('accepts the same valid manifest through all three entry points', async () => {
    const { state, root, manifest } = await fixture()
    await expect(state.manifest(root)).resolves.toMatchObject(manifest)
    await expect(state.active()).resolves.toEqual({ envId: manifest.envId, root })
    expect(state.activeSync()).toEqual({ envId: manifest.envId, root })
  })
  it('rejects manifests and active pointers outside the candidate root', async () => {
    const { state, manifest } = await fixture()
    const outside = resolve(await mkdtemp(join(tmpdir(), 'rime-runtime-outside-')))
    await writeFile(join(outside, 'manifest.json'), JSON.stringify({ ...manifest, root: outside }))
    await expect(state.manifest(outside)).rejects.toThrow()
    await writeFile(state.activeFile, JSON.stringify({ formatVersion: 1, envId: manifest.envId, root: outside, previous: null, switchedAt: new Date().toISOString() }))
    await expect(state.active()).rejects.toThrow()
    expect(() => state.activeSync()).toThrow()
  })
})