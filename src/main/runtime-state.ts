import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, mkdir, open } from 'node:fs/promises'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

export interface EnvironmentPointer { envId: string; root: string }
export interface RuntimeManifest {
  formatVersion: 1
  envId: string
  root: string
  state: 'installed-not-activated' | 'validated' | 'failed' | 'active'
  switchable: boolean
  versions: Record<string, string>
  createdAt: string
  validation?: Record<string, unknown>
  [key: string]: unknown
}
interface ActivePointer { formatVersion: 1; envId: string; root: string; previous: EnvironmentPointer | null; switchedAt: string }

const validEnvId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value)
const requiredPackageNames = ['os-optics', 'os-optics-kit', 'os-optics-lens'] as const
const optionalPackageNames = ['os-optics-lc'] as const

function validVersionMap(versions: unknown): versions is Record<string, string> {
  if (!versions || typeof versions !== 'object' || Array.isArray(versions)) return false
  const rec = versions as Record<string, unknown>
  return (
    requiredPackageNames.every(name => typeof rec[name] === 'string' && rec[name].length > 0) &&
    optionalPackageNames.every(name => rec[name] === undefined || (typeof rec[name] === 'string' && rec[name].length > 0))
  )
}

function parseManifest(value: unknown, expectedId: string, expectedRoot: string): RuntimeManifest {
  const root = resolve(expectedRoot)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid environment manifest.')
  const manifest = value as Partial<RuntimeManifest>
  if (manifest.formatVersion !== 1 || manifest.envId !== expectedId || !validEnvId(manifest.envId) || typeof manifest.root !== 'string' || resolve(manifest.root) !== root || !['installed-not-activated', 'validated', 'failed', 'active'].includes(manifest.state as string) || typeof manifest.switchable !== 'boolean' || !validVersionMap(manifest.versions)) throw new Error('Invalid environment manifest.')
  return manifest as RuntimeManifest
}

export class RuntimeState {
  readonly baseRoot: string
  readonly candidatesRoot: string
  readonly activeFile: string
  constructor(baseRoot: string) {
    this.baseRoot = resolve(baseRoot)
    this.candidatesRoot = join(this.baseRoot, 'candidates')
    this.activeFile = join(this.baseRoot, 'active.json')
  }
  candidateRoot(envId: string): string {
    if (!validEnvId(envId)) throw new Error('Invalid environment identity.')
    return join(this.candidatesRoot, envId)
  }
  async manifest(root: string): Promise<RuntimeManifest> {
    const normalized = resolve(root)
    const rootStat = await (await import('node:fs/promises')).lstat(normalized)
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Environment root must be a regular app-relative directory.')
    const path = join(normalized, 'manifest.json')
    const stat = await (await import('node:fs/promises')).lstat(path)
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid environment manifest.')
    const manifestStat = await (await import('node:fs/promises')).lstat(path)
    if (manifestStat.isSymbolicLink()) throw new Error('Invalid environment manifest.')
    let expectedId: string
    if (normalized === this.baseRoot) expectedId = 'runtime-default'
    else {
      const candidateId = relative(this.candidatesRoot, normalized)
      if (!candidateId || candidateId === '..' || candidateId.startsWith(`..${sep}`) || resolve(this.candidatesRoot, candidateId) !== normalized || !validEnvId(candidateId)) throw new Error('Invalid environment manifest.')
      expectedId = candidateId
    }
    return parseManifest(JSON.parse(await readFile(path, 'utf8')), expectedId, normalized)
  }
  private async readPointer(): Promise<ActivePointer | null> {
    let text: string
    try {
      const stat = await (await import('node:fs/promises')).lstat(this.activeFile)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) throw new Error('Invalid active environment pointer.')
      text = await readFile(this.activeFile, 'utf8')
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
    if (text.length > 64 * 1024) throw new Error('Invalid active environment pointer.')
    const value = JSON.parse(text) as ActivePointer
    if (value.formatVersion !== 1 || !validEnvId(value.envId) || typeof value.root !== 'string' || !(value.previous === null || (value.previous && validEnvId(value.previous.envId) && typeof value.previous.root === 'string'))) throw new Error('Invalid active environment pointer.')
    this.assertAllowedRoot(value.root, value.envId)
    if (value.previous) this.assertAllowedRoot(value.previous.root, value.previous.envId)
    return value
  }
  private assertAllowedRoot(root: string, envId: string): void {
    const normalized = resolve(root)
    if (envId === 'runtime-default' && normalized === this.baseRoot) return
    const rel = relative(this.candidatesRoot, normalized)
    if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || resolve(this.candidatesRoot, rel) !== normalized || rel !== envId) throw new Error('Active environment pointer escapes the app-relative runtime directory.')
  }
  async rollbackTarget(): Promise<EnvironmentPointer | null> {
    const pointer = await this.readPointer()
    return pointer?.previous ?? null
  }
  private async reportMatches(root: string, manifest: RuntimeManifest): Promise<boolean> {
    if (manifest.envId === 'runtime-default' && resolve(root) === this.baseRoot && manifest.validation?.source === 'existing managed runtime; doctor and installed package identity checked') return true
    if (manifest.validation?.passed !== true || manifest.validation.file !== 'validation.json' || typeof manifest.validation.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.validation.sha256)) return false
    try {
      const path = join(root, 'validation.json'), stat = await (await import('node:fs/promises')).lstat(path)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) return false
      const bytes = await readFile(path)
      const report = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
      const packages = report.packages as Record<string, string> | undefined
      const versionsMatch =
        !!packages &&
        requiredPackageNames.every(name => packages[name] === manifest.versions[name]) &&
        optionalPackageNames.every(name => manifest.versions[name] === undefined || packages[name] === manifest.versions[name])
      return createHash('sha256').update(bytes).digest('hex') === manifest.validation.sha256 && report.passed === true && report.envId === manifest.envId && versionsMatch
    } catch { return false }
  }
  async active(): Promise<EnvironmentPointer> {
    const pointer = await this.readPointer()
    if (!pointer) return { envId: 'runtime-default', root: this.baseRoot }
    const manifest = await this.manifest(pointer.root)
    if (manifest.envId !== pointer.envId || !['validated', 'active'].includes(manifest.state) || !manifest.switchable || !(await this.reportMatches(pointer.root, manifest))) throw new Error('Active environment manifest does not match its pointer.')
    return { envId: pointer.envId, root: pointer.root }
  }
  activeSync(): EnvironmentPointer {
    if (!existsSync(this.activeFile)) return { envId: 'runtime-default', root: this.baseRoot }
    try {
      const value = JSON.parse(readFileSync(this.activeFile, 'utf8')) as ActivePointer
      if (value.formatVersion !== 1 || !validEnvId(value.envId) || typeof value.root !== 'string') throw new Error()
      this.assertAllowedRoot(value.root, value.envId)
      const rootStat = lstatSync(resolve(value.root)), manifestPath = join(resolve(value.root), 'manifest.json'), manifestStat = lstatSync(manifestPath)
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.size > 1024 * 1024) throw new Error()
      const manifest = parseManifest(JSON.parse(readFileSync(manifestPath, 'utf8')), value.envId, resolve(value.root))
      const reportMatches = (manifest.envId === 'runtime-default' && resolve(value.root) === this.baseRoot && manifest.validation?.source === 'existing managed runtime; doctor and installed package identity checked') || (() => {
        if (manifest.validation?.passed !== true || manifest.validation.file !== 'validation.json' || typeof manifest.validation.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.validation.sha256)) return false
        const reportPath = join(resolve(value.root), 'validation.json'), reportStat = lstatSync(reportPath)
        if (!reportStat.isFile() || reportStat.isSymbolicLink() || reportStat.size > 8 * 1024 * 1024) return false
        const bytes = readFileSync(reportPath), report = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
        const packages = report.packages as Record<string, string> | undefined
        const versionsMatch =
          !!packages &&
          requiredPackageNames.every(name => packages[name] === manifest.versions[name]) &&
          optionalPackageNames.every(name => manifest.versions[name] === undefined || packages[name] === manifest.versions[name])
        return createHash('sha256').update(bytes).digest('hex') === manifest.validation.sha256 && report.passed === true && report.envId === manifest.envId && versionsMatch
      })()
      if (manifest.envId !== value.envId || resolve(manifest.root) !== resolve(value.root) || !manifest.switchable || !reportMatches || !['validated', 'active'].includes(manifest.state)) throw new Error()
      return { envId: value.envId, root: resolve(value.root) }
    } catch { throw new Error('Invalid active environment pointer.') }
  }
  async ensureDefaultManifest(versions: Record<string, string>): Promise<RuntimeManifest> {
    const path = join(this.baseRoot, 'manifest.json')
    try { return await this.manifest(this.baseRoot) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (!validVersionMap(versions)) throw new Error('Current environment package identity is incomplete.')
    const manifest: RuntimeManifest = { formatVersion: 1, envId: 'runtime-default', root: this.baseRoot, state: 'validated', switchable: true, versions, createdAt: new Date().toISOString(), validation: { passed: true, source: 'existing managed runtime; doctor and installed package identity checked' } }
    await writeAtomicJson(path, manifest)
    return manifest
  }
  async writeManifest(root: string, manifest: RuntimeManifest): Promise<void> {
    if (resolve(manifest.root) !== resolve(root)) throw new Error('Environment manifest root mismatch.')
    await writeAtomicJson(join(root, 'manifest.json'), manifest)
  }
  async activate(envId: string, busy: boolean): Promise<EnvironmentPointer> {
    if (busy) throw new Error('Environment switching is blocked while a Workspace task is active.')
    const root = this.candidateRoot(envId), candidate = await this.manifest(root)
    if (candidate.envId !== envId || candidate.state !== 'validated' || !candidate.switchable || !(await this.reportMatches(root, candidate))) throw new Error('Candidate is not validated and switchable.')
    const current = await this.active()
    const currentManifest = await this.manifest(current.root)
    if (!['validated', 'active'].includes(currentManifest.state) || !currentManifest.switchable || !(await this.reportMatches(current.root, currentManifest))) throw new Error('Current environment is not a validated rollback target.')
    const pointer: ActivePointer = { formatVersion: 1, envId, root, previous: current, switchedAt: new Date().toISOString() }
    await writeAtomicJson(this.activeFile, pointer)
    return { envId, root }
  }
  async rollback(busy: boolean): Promise<EnvironmentPointer> {
    if (busy) throw new Error('Environment switching is blocked while a Workspace task is active.')
    const pointer = await this.readPointer()
    if (!pointer?.previous) throw new Error('No prior validated environment is available for rollback.')
    const prior = await this.manifest(pointer.previous.root)
    if (prior.envId !== pointer.previous.envId || !prior.switchable || !['validated', 'active'].includes(prior.state) || !(await this.reportMatches(pointer.previous.root, prior))) throw new Error('Prior environment is not a validated rollback target.')
    const current = await this.active()
    await writeAtomicJson(this.activeFile, { formatVersion: 1, envId: prior.envId, root: pointer.previous.root, previous: current, switchedAt: new Date().toISOString() } satisfies ActivePointer)
    return pointer.previous
  }
  async candidates(): Promise<RuntimeManifest[]> {
    let names: string[]
    try { names = (await (await import('node:fs/promises')).readdir(this.candidatesRoot)) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
    const result: RuntimeManifest[] = []
    for (const name of names) { try { result.push(await this.manifest(this.candidateRoot(name))) } catch { /* Ignore incomplete candidate directories. */ } }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
}

async function writeAtomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  const file = await open(temporary, 'wx')
  try { await file.writeFile(JSON.stringify(value, null, 2)); await file.sync() } finally { await file.close() }
  try { await rename(temporary, path) }
  catch (error) { const { unlink } = await import('node:fs/promises'); await unlink(temporary).catch(() => {}); throw error }
}
