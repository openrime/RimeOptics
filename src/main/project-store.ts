import { readNotices } from './resource-notices'
import { open, readFile, rename, unlink, lstat, writeFile, link } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ProjectSnapshot } from '../shared/project'

export async function assertNewProjectDestination(path: string, preparedManifest?: Buffer): Promise<void> {
  for (const candidate of [path, `${path}.notices.json`, `${path}.resources.json`]) {
    try {
      const stat = await lstat(candidate)
      if (candidate === `${path}.resources.json` && preparedManifest && stat.isFile() && !stat.isSymbolicLink() && stat.size === preparedManifest.length && (await readFile(candidate)).equals(preparedManifest)) continue
      throw new Error('Save As requires a NEW project filename and no existing sidecars.')
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error }
  }
}

export const MAX_PROJECT_BYTES = 8 * 1024 * 1024

export function inspectBytes(bytes: Buffer): string {
  if (bytes.length > MAX_PROJECT_BYTES) throw new Error('Project exceeds the 8 MiB inspection limit.')
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('Project must be valid UTF-8 JSON.') }
  try { JSON.parse(text) } catch { throw new Error('Project is not valid JSON. The current file was not changed.') }
  return text
}

async function readBounded(path: string): Promise<Buffer> {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error('Select a regular JSON file.')
    if (stat.size > MAX_PROJECT_BYTES) throw new Error('Project exceeds the 8 MiB inspection limit.')
    const buffer = Buffer.alloc(MAX_PROJECT_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > MAX_PROJECT_BYTES) throw new Error('Project exceeds the 8 MiB inspection limit.')
    return buffer.subarray(0, length)
  } finally { await file.close() }
}

// Main owns bytes and paths; renderer can only request validated native operations.
export class ProjectStore {
  private current?: { path: string; bytes: Buffer; text: string; sessionId: string }
  private preparedSaveAs?: { path: string; manifest: Buffer }
  private undoBytes: Buffer[] = []
  private redoBytes: Buffer[] = []
  get loaded(): boolean { return !!this.current }
  get path(): string | undefined { return this.current?.path }
  bytes(): Buffer {
    if (!this.current) throw new Error('Open a project first.')
    return Buffer.from(this.current.bytes)
  }
  snapshot(): ProjectSnapshot {
    if (!this.current) throw new Error('Open a project first.')
    return { sessionId: this.current.sessionId, name: basename(this.current.path), text: this.current.text, byteLength: this.current.bytes.length, canUndo: this.undoBytes.length > 0, canRedo: this.redoBytes.length > 0 }
  }
  async load(path: string): Promise<ProjectSnapshot> {
    const bytes = await readBounded(path)
    const text = inspectBytes(bytes)
    await readNotices(path)
    this.current = { path, bytes, text, sessionId: randomUUID() }
    this.undoBytes = []; this.redoBytes = []
    return this.snapshot()
  }
  async replaceFromEngine(text: string): Promise<ProjectSnapshot> {
    if (!this.current) throw new Error('Open a project first.')
    await this.assertUnchanged()
    const bytes = Buffer.from(text, 'utf8')
    inspectBytes(bytes)
    await writeFile(`${this.current.path}.backup-${randomUUID()}`, this.current.bytes, { flag: 'wx' })
    await this.assertUnchanged()
    await this.writeProjectAndManifest(this.current.path, this.current.bytes, bytes, this.current.text, text)
    this.undoBytes.push(Buffer.from(this.current.bytes)); this.undoBytes = this.undoBytes.slice(-32)
    this.redoBytes = []
    this.current = { ...this.current, bytes, text }
    return this.snapshot()
  }
  private async writeProjectAndManifest(path: string, previous: Buffer, next: Buffer, previousText: string, nextText: string) {
    const { resourceReferences, inspectResources, writeResourceManifest } = await import('./project-resources')
    const manifestPath = `${path}.resources.json`
    let manifest: Buffer | undefined
    try { manifest = await readFile(manifestPath) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    if (!manifest) { await atomicWrite(path, next); return }
    const before = resourceReferences(previousText), after = resourceReferences(nextText)
    // Validate the existing binding before refreshing it; never bless external tampering.
    const { validateSaveAsManifest } = await import('./portable-project')
    await validateSaveAsManifest(dirname(path), basename(path))
    const entries = await inspectResources(dirname(path), nextText)
    if (JSON.stringify(before) !== JSON.stringify(after) || entries.some(r => r.status !== 'ready')) {
      throw new Error('Save refused: resource identities changed or are not verified.')
    }
    await atomicWrite(path, next)
    try {
      await writeResourceManifest(dirname(path), basename(path), entries, next)
    } catch (error) {
      const failures: unknown[] = [error]
      // Attempt both restorations even if one fails, and report incomplete recovery.
      try { await atomicWrite(path, previous) } catch (rollback) { failures.push(rollback) }
      try { await atomicWrite(manifestPath, manifest) } catch (rollback) { failures.push(rollback) }
      if (failures.length > 1) throw new AggregateError(failures, 'Manifest write failed and rollback was incomplete. Reopen before editing.')
      throw error
    }
  }
  private async assertUnchanged() {
    if (!this.current) throw new Error('Open a project first.')
    const stat = await lstat(this.current.path)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Project must remain a regular file, not a link.')
    if (!(await readBounded(this.current.path)).equals(this.current.bytes)) throw new Error('The file changed on disk. Reopen before editing.')
  }
  async travel(direction: 'undo' | 'redo'): Promise<ProjectSnapshot> {
    await this.assertUnchanged()
    const from = direction === 'undo' ? this.undoBytes : this.redoBytes
    const to = direction === 'undo' ? this.redoBytes : this.undoBytes
    if (!from.length) throw new Error(`Nothing to ${direction}.`)
    const bytes = Buffer.from(from[from.length-1]), text = inspectBytes(bytes)
    await writeFile(`${this.current!.path}.backup-${randomUUID()}`, this.current!.bytes, { flag: 'wx' })
    await this.assertUnchanged()
    await this.writeProjectAndManifest(this.current!.path, this.current!.bytes, bytes, this.current!.text, text)
    to.push(Buffer.from(this.current!.bytes)); from.pop()
    this.current = { ...this.current!, bytes, text }
    return this.snapshot()
  }
  async save(path = this.current?.path, preparedManifest?: Buffer): Promise<ProjectSnapshot> {
    if (!this.current || !path) throw new Error('Open a project first.')
    if (path === this.current.path) {
      const disk = await readBounded(path)
      if (!disk.equals(this.current.bytes)) throw new Error('The file changed on disk. Reopen it or use Save As to keep the loaded copy.')
      // Native transactions are committed atomically; unchanged save is a no-op.
      return this.snapshot()
    }
    const prepared = this.preparedSaveAs?.path === path && preparedManifest?.equals(this.preparedSaveAs.manifest) === true
    const preparedSidecar = prepared ? await readFile(`${path}.resources.json`).catch(() => undefined) : undefined
    if (!prepared || !preparedManifest || !preparedSidecar?.equals(preparedManifest)) await assertNewProjectDestination(path)
    else await assertNewProjectDestination(path, preparedManifest)
    const origin = await readNotices(this.current.path)
    const destinationNotices = `${path}.notices.json`
    let createdNotices = false
    const temporary = join(dirname(path), `.rimeoptics-${randomUUID()}.tmp`)
    try {
      const file = await open(temporary, 'wx', 0o600)
      try { await file.writeFile(this.current.bytes); await file.sync() } finally { await file.close() }
      const verified = await readFile(temporary)
      if (!verified.equals(this.current.bytes)) throw new Error('Could not verify the saved copy.')
      if(origin) { await writeFile(destinationNotices,origin,{flag:'wx'}); createdNotices=true }
      try { await link(temporary, path) } catch(e) { if(createdNotices) await unlink(destinationNotices); throw e }
    } finally { await unlink(temporary).catch(() => {}) }
    this.preparedSaveAs = undefined
    this.current = { ...this.current, path, sessionId: randomUUID() }
    return this.snapshot()
  }
  prepareSaveAs(path: string, manifest: Buffer): () => void {
    this.preparedSaveAs = { path, manifest: Buffer.from(manifest) }
    return () => { if (this.preparedSaveAs?.path === path) this.preparedSaveAs = undefined }
  }
}

export async function atomicWrite(path: string, bytes: Buffer): Promise<void> {
  const temporary = join(dirname(path), `.rimeoptics-${randomUUID()}.tmp`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try { await file.writeFile(bytes); await file.sync() } finally { await file.close() }
    if (!(await readFile(temporary)).equals(bytes)) throw new Error('Write verification failed.')
    await rename(temporary, path)
  } finally { await unlink(temporary).catch(() => {}) }
}
