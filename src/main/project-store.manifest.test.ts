import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { ProjectStore } from './project-store'
import { saveAsWithResources, validateSaveAsManifest } from './portable-project'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: vi.fn(actual.rename) }
})
afterEach(() => { vi.mocked(rename).mockReset(); vi.mocked(rename).mockImplementation(realRename) })
const { rename: realRename } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function fixture() {
  const root = join(process.cwd(), '.thinkrail/context/_manifest-regression', randomUUID())
  const source = join(root, 'source'), destination = join(root, 'saved')
  await mkdir(source, { recursive: true }); await mkdir(destination)
  const resource = Buffer.from('exact declared FILE resource bytes')
  const document = { format_version: 1, pattern: { kind: 'FILE', file_name: 'pattern.npy', sha256: hash(resource) }, value: 0 }
  const text = (value: number) => JSON.stringify({ ...document, value }, null, 2) + '\r\n'
  const original = Buffer.from(text(0)), path = join(destination, 'project.json'), sidecar = `${path}.resources.json`
  await writeFile(join(source, 'pattern.npy'), resource)
  await writeFile(join(source, 'original.json'), original)
  const store = new ProjectStore()
  await store.load(join(source, 'original.json'))
  await saveAsWithResources(source, destination, 'project.json', store.bytes(), manifest => { const release = store.prepareSaveAs(path, manifest); return store.save(path, manifest).finally(release) })
  async function reopen(expected: Buffer) {
    await validateSaveAsManifest(destination, 'project.json')
    const reopened = new ProjectStore()
    await reopened.load(path)
    expect(reopened.bytes()).toEqual(expected)
    expect(await readFile(path)).toEqual(expected)
    expect(await readFile(join(destination, 'pattern.npy'))).toEqual(resource)
    const manifest = JSON.parse(await readFile(sidecar, 'utf8'))
    expect(manifest.projectSha256).toBe(hash(expected))
    expect(manifest.resources).toEqual([{ name: 'pattern.npy', expectedSha256: hash(resource), status: 'ready', bytes: resource.length }])
  }
  return { store, path, sidecar, destination, original, text, reopen }
}

describe('rc_d8306611 transactional Save As manifest regression', () => {
  it('reopens resource-bearing Save As after trusted Engine replacement, save, exact undo and redo', async () => {
    const f = await fixture()
    await f.reopen(f.original)
    await f.store.replaceFromEngine(f.text(1))
    await f.store.save()
    await f.reopen(Buffer.from(f.text(1)))
    await f.store.travel('undo'); await f.store.save(); await f.reopen(f.original)
    await f.store.travel('redo'); await f.store.save(); await f.reopen(Buffer.from(f.text(1)))
  })

  it.each((['edit', 'undo', 'redo'] as const).flatMap(action =>
    (['before', 'after'] as const).map(publication => ({ action, publication }))
  ))('rolls back native and sidecar bytes and preserves both history stacks on failed $action ($publication publication)', async ({ action, publication }) => {
    const f = await fixture()
    await f.store.replaceFromEngine(f.text(1)); await f.store.replaceFromEngine(f.text(2)); await f.store.travel('undo')
    const snapshot = f.store.snapshot(), bytes = f.store.bytes(), manifest = await readFile(f.sidecar)
    expect(snapshot).toMatchObject({ canUndo: true, canRedo: true })
    let injected = false
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (String(to) === f.sidecar && !injected) {
        injected = true
        if (publication === 'after') {
          await realRename(from, to)
          // Restoring only native bytes cannot pass after publication.
          expect(await readFile(f.sidecar)).not.toEqual(manifest)
        }
        throw new Error('injected manifest publication failure')
      }
      await realRename(from, to)
    })
    const attempt = action === 'edit' ? f.store.replaceFromEngine(f.text(3)) : f.store.travel(action)
    await expect(attempt).rejects.toThrow('injected manifest publication failure')
    expect(injected).toBe(true)
    expect(f.store.snapshot()).toEqual(snapshot)
    expect(f.store.bytes()).toEqual(bytes)
    expect(await readFile(f.sidecar)).toEqual(manifest)
    await f.reopen(bytes)
    // Check actual stack contents, not just canUndo/canRedo flags.
    await f.store.travel('redo'); await f.reopen(Buffer.from(f.text(2)))
    await f.store.travel('undo'); await f.reopen(Buffer.from(f.text(1)))
    await f.store.travel('undo'); await f.reopen(f.original)
    await expect(f.store.travel('undo')).rejects.toThrow('Nothing to undo')
    await f.store.travel('redo'); await f.reopen(Buffer.from(f.text(1)))
    await f.store.travel('redo'); await f.reopen(Buffer.from(f.text(2)))
    await expect(f.store.travel('redo')).rejects.toThrow('Nothing to redo')
  }, 30_000)

  it('reports incomplete rollback and still attempts sidecar restoration without advancing history', async () => {
    const f = await fixture(), snapshot = f.store.snapshot(), manifest = await readFile(f.sidecar)
    let publicationFailed = false, sidecarRestored = false
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (String(to) === f.path && publicationFailed) throw new Error('injected native rollback failure')
      await realRename(from, to)
      if (String(to) === f.sidecar) {
        if (publicationFailed) sidecarRestored = true
        else { publicationFailed = true; throw new Error('injected manifest publication failure') }
      }
    })
    await expect(f.store.replaceFromEngine(f.text(1))).rejects.toThrow('rollback was incomplete')
    expect(sidecarRestored).toBe(true)
    expect(await readFile(f.sidecar)).toEqual(manifest)
    expect(f.store.snapshot()).toEqual(snapshot)
    expect(f.store.bytes()).toEqual(f.original)
    await expect(f.store.save()).rejects.toThrow('changed on disk')
    await expect(f.store.replaceFromEngine(f.text(2))).rejects.toThrow('changed on disk')
  })

  it.each(['declared hash', 'resource bytes', 'sidecar hash'] as const)('does not silently refresh the manifest after tampering with %s', async target => {
    const f = await fixture(), snapshot = f.store.snapshot(), manifest = await readFile(f.sidecar)
    let next = f.text(1)
    if (target === 'declared hash') {
      const changed = Buffer.from('different bytes with a matching new declaration')
      await writeFile(join(f.destination, 'pattern.npy'), changed)
      const document = JSON.parse(next); document.pattern.sha256 = hash(changed); next = JSON.stringify(document)
    } else if (target === 'resource bytes') {
      await writeFile(join(f.destination, 'pattern.npy'), 'external corruption')
    } else {
      const document = JSON.parse(manifest.toString()); document.projectSha256 = '0'.repeat(64)
      await writeFile(f.sidecar, JSON.stringify(document))
    }
    const beforeManifest = await readFile(f.sidecar)
    await expect(f.store.replaceFromEngine(next)).rejects.toThrow()
    expect(f.store.snapshot()).toEqual(snapshot)
    expect(f.store.bytes()).toEqual(f.original)
    expect(await readFile(f.path)).toEqual(f.original)
    expect(await readFile(f.sidecar)).toEqual(beforeManifest)
    // A normal save must not refresh or bless the invalid sidecar either.
    await f.store.save()
    expect(await readFile(f.sidecar)).toEqual(beforeManifest)
    if (target !== 'declared hash') await expect(validateSaveAsManifest(f.destination, 'project.json')).rejects.toThrow('validation')
    else expect(beforeManifest).toEqual(manifest)
  })
})
