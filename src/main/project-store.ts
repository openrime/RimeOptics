import { readNotices } from './resource-notices'
import { open, readFile, rename, unlink, lstat, writeFile, link } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { ProjectSnapshot } from '../shared/project'

function validateNoticesBuffer(b: Buffer): void {
  if (b.length > 4 * 1024 * 1024) throw new Error('Invalid origin notices sidecar.')
  let v: any
  try { v = JSON.parse(b.toString('utf8')) } catch { throw new Error('Invalid origin notices sidecar.') }
  const payloadDigest = createHash('sha256').update(Buffer.from(JSON.stringify(v?.payload))).digest('hex')
  if (
    v?.payload?.format !== 'rimeoptics-origin' ||
    v.payload.version !== 1 ||
    !/^[a-f0-9]{64}$/.test(String(v.payload.originProjectSha256 ?? '')) ||
    v.sha256 !== payloadDigest
  ) {
    throw new Error('Origin notices hash mismatch.')
  }
}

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
  private undoEntries: { bytes: Buffer; notices?: Buffer | null }[] = []
  private redoEntries: { bytes: Buffer; notices?: Buffer | null }[] = []
  get loaded(): boolean { return !!this.current }
  get path(): string | undefined { return this.current?.path }
  bytes(): Buffer {
    if (!this.current) throw new Error('Open a project first.')
    return Buffer.from(this.current.bytes)
  }
  snapshot(): ProjectSnapshot {
    if (!this.current) throw new Error('Open a project first.')
    return { sessionId: this.current.sessionId, name: basename(this.current.path), text: this.current.text, byteLength: this.current.bytes.length, canUndo: this.undoEntries.length > 0, canRedo: this.redoEntries.length > 0 }
  }
  async load(path: string): Promise<ProjectSnapshot> {
    const bytes = await readBounded(path)
    const text = inspectBytes(bytes)
    await readNotices(path)
    this.current = { path, bytes, text, sessionId: randomUUID() }
    this.undoEntries = []; this.redoEntries = []
    return this.snapshot()
  }
  async replaceFromEngine(text: string, nextNotices?: Buffer): Promise<ProjectSnapshot> {
    if (!this.current) throw new Error('Open a project first.')
    await this.assertUnchanged()
    const bytes = Buffer.from(text, 'utf8')
    inspectBytes(bytes)
    let previousNotices: Buffer | undefined
    if (nextNotices !== undefined) {
      validateNoticesBuffer(nextNotices)
      previousNotices = await readNotices(this.current.path)
    }
    await writeFile(`${this.current.path}.backup-${randomUUID()}`, this.current.bytes, { flag: 'wx' })
    await this.assertUnchanged()
    await this.writeProjectManifestAndNotices(
      this.current.path,
      this.current.bytes,
      bytes,
      this.current.text,
      text,
      previousNotices,
      nextNotices,
    )
    this.undoEntries.push({
      bytes: Buffer.from(this.current.bytes),
      ...(nextNotices !== undefined ? { notices: previousNotices ? Buffer.from(previousNotices) : null } : {}),
    })
    this.undoEntries = this.undoEntries.slice(-32)
    this.redoEntries = []
    this.current = { ...this.current, bytes, text }
    return this.snapshot()
  }
  async replaceFromEngineTransactional(
    text: string,
    afterCommit: () => Promise<void>,
    nextNotices?: Buffer,
  ): Promise<ProjectSnapshot> {
    if (!this.current) throw new Error('Open a project first.')
    const previousCurrent = {
      ...this.current,
      bytes: Buffer.from(this.current.bytes),
    }
    const previousUndo = this.undoEntries.map(entry => ({
      bytes: Buffer.from(entry.bytes),
      ...(entry.notices !== undefined ? { notices: entry.notices ? Buffer.from(entry.notices) : null } : {}),
    }))
    const previousRedo = this.redoEntries.map(entry => ({
      bytes: Buffer.from(entry.bytes),
      ...(entry.notices !== undefined ? { notices: entry.notices ? Buffer.from(entry.notices) : null } : {}),
    }))
    const manifestPath = `${previousCurrent.path}.resources.json`
    let previousManifest: Buffer | undefined
    try {
      previousManifest = await readFile(manifestPath)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    const previousNotices = nextNotices !== undefined ? await readNotices(previousCurrent.path) : undefined

    const updated = await this.replaceFromEngine(text, nextNotices)
    try {
      await afterCommit()
      return updated
    } catch (commitErr) {
      const failures: unknown[] = [commitErr]
      let rolledBack = false
      try {
        await this.assertUnchanged()
        await atomicWrite(previousCurrent.path, previousCurrent.bytes)
        if (previousManifest !== undefined) {
          await atomicWrite(manifestPath, previousManifest)
        }
        if (nextNotices !== undefined) {
          const noticesPath = `${previousCurrent.path}.notices.json`
          if (previousNotices) {
            await atomicWrite(noticesPath, previousNotices)
          } else {
            await unlink(noticesPath).catch(e => {
              if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
            })
          }
        }
        this.current = previousCurrent
        this.undoEntries = previousUndo
        this.redoEntries = previousRedo
        rolledBack = true
      } catch (rollbackErr) {
        failures.push(rollbackErr)
      }
      if (!rolledBack) {
        throw new AggregateError(failures, 'Post-commit step failed and transactional rollback was incomplete. Reopen before editing.')
      }
      throw commitErr
    }
  }
  private async writeProjectManifestAndNotices(
    path: string,
    previous: Buffer,
    next: Buffer,
    previousText: string,
    nextText: string,
    previousNotices: Buffer | undefined,
    nextNotices: Buffer | null | undefined,
  ) {
    const manifestPath = `${path}.resources.json`
    let previousManifest: Buffer | undefined
    if (nextNotices !== undefined) {
      try { previousManifest = await readFile(manifestPath) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    }
    await this.writeProjectAndManifest(path, previous, next, previousText, nextText)
    if (nextNotices === undefined) return
    const noticesPath = `${path}.notices.json`
    try {
      if (nextNotices === null) {
        await unlink(noticesPath).catch(e => { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e })
      } else {
        await atomicWrite(noticesPath, nextNotices)
      }
    } catch (noticesError) {
      const failures: unknown[] = [noticesError]
      try { await atomicWrite(path, previous) } catch (rollback) { failures.push(rollback) }
      if (previousManifest) {
        try { await atomicWrite(manifestPath, previousManifest) } catch (rollback) { failures.push(rollback) }
      }
      try {
        if (previousNotices) {
          const diskNotices = await readFile(noticesPath).catch(() => undefined)
          if (!diskNotices || !diskNotices.equals(previousNotices)) {
            await atomicWrite(noticesPath, previousNotices)
          }
        } else {
          await unlink(noticesPath).catch(e => { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e })
        }
      } catch (rollback) {
        failures.push(rollback)
      }
      if (failures.length > 1) {
        throw new AggregateError(failures, 'Notices write failed and rollback was incomplete. Reopen before editing.')
      }
      throw noticesError
    }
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
    const from = direction === 'undo' ? this.undoEntries : this.redoEntries
    const to = direction === 'undo' ? this.redoEntries : this.undoEntries
    if (!from.length) throw new Error(`Nothing to ${direction}.`)
    const target = from[from.length - 1]!
    const bytes = Buffer.from(target.bytes), text = inspectBytes(bytes)
    const currentNotices = target.notices !== undefined ? await readNotices(this.current!.path) : undefined
    await writeFile(`${this.current!.path}.backup-${randomUUID()}`, this.current!.bytes, { flag: 'wx' })
    await this.assertUnchanged()
    await this.writeProjectManifestAndNotices(
      this.current!.path,
      this.current!.bytes,
      bytes,
      this.current!.text,
      text,
      currentNotices,
      target.notices,
    )
    to.push({
      bytes: Buffer.from(this.current!.bytes),
      ...(target.notices !== undefined ? { notices: currentNotices ? Buffer.from(currentNotices) : null } : {}),
    })
    from.pop()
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

const TRANSIENT_WIN_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

async function renameWithWindowsRetry(from: string, to: string): Promise<void> {
  const maxRetries = process.platform === 'win32' ? 3 : 0
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (attempt >= maxRetries || !code || !TRANSIENT_WIN_RENAME_CODES.has(code)) {
        throw error
      }
      await new Promise(resolve => setTimeout(resolve, 15 * (attempt + 1)))
    }
  }
}

export async function atomicWrite(path: string, bytes: Buffer): Promise<void> {
  const temporary = join(dirname(path), `.rimeoptics-${randomUUID()}.tmp`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try { await file.writeFile(bytes); await file.sync() } finally { await file.close() }
    if (!(await readFile(temporary)).equals(bytes)) throw new Error('Write verification failed.')
    await renameWithWindowsRetry(temporary, path)
  } finally { await unlink(temporary).catch(() => {}) }
}
