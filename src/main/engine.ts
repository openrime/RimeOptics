import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { join as joinPath } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile, open, unlink, readdir, readFile, lstat, copyFile, rename, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { dirname, join, resolve, relative, sep } from 'node:path'
import { RuntimeState, type EnvironmentPointer, type RuntimeManifest } from './runtime-state'
import { executionContext } from './task-execution'
import type { CommandRecord as TaskCommandRecord } from '../shared/tasks'

export interface CommandRecord { executable: string; args: string[]; cwd: string; exitCode: number | null; stdout: string; stderr: string; truncated: boolean; cancelled?: boolean }
const LIMIT = 2 * 1024 * 1024
const UV_BOOTSTRAP_VERSION = '0.14.0'
const UV_BOOTSTRAP_SHA256 = '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f'
const UV_BOOTSTRAP_URL = `https://github.com/astral-sh/uv/releases/download/${UV_BOOTSTRAP_VERSION}/uv-x86_64-pc-windows-msvc.zip`
const taskEnvironment = new AsyncLocalStorage<EnvironmentPointer>()
export interface ProcessControlOps {
  readonly platform: NodeJS.Platform
  killProcessGroup(pgid: number, signal: NodeJS.Signals | 0): void
  killProcess(pid: number, signal: NodeJS.Signals | 0): void
}

const defaultProcessControlOps: ProcessControlOps = {
  platform: process.platform,
  killProcessGroup(pgid, signal) {
    process.kill(-pgid, signal)
  },
  killProcess(pid, signal) {
    process.kill(pid, signal)
  },
}

export interface ExecuteControlOptions {
  ops?: ProcessControlOps
  escalationDelayMs?: number
  reapPollIntervalMs?: number
  maxForceReapWaitMs?: number
}

interface ActiveSubprocessHandle {
  terminate(forceImmediate?: boolean): void
  closed: Promise<void>
}

const activeSubprocesses = new Set<ActiveSubprocessHandle>()

export function activeProcessCount(): number {
  return activeSubprocesses.size
}

function waitBounded(promises: Promise<unknown>[], timeoutMs: number): Promise<void> {
  if (promises.length === 0 || timeoutMs <= 0) return Promise.resolve()
  return new Promise<void>(resolve => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    timer.unref?.()
    void Promise.allSettled(promises).then(finish)
  })
}

export async function terminateActiveProcesses(options: { graceMs?: number; totalTimeoutMs?: number } = {}): Promise<void> {
  if (activeSubprocesses.size === 0) return
  const totalTimeoutMs = Math.max(100, options.totalTimeoutMs ?? 2400)
  const graceMs = Math.min(totalTimeoutMs, Math.max(50, options.graceMs ?? 600))
  const initial = [...activeSubprocesses]
  for (const handle of initial) {
    handle.terminate(false)
  }
  await waitBounded(initial.map(h => h.closed), graceMs)
  if (activeSubprocesses.size > 0) {
    const remaining = [...activeSubprocesses]
    for (const handle of remaining) {
      handle.terminate(true)
    }
    await waitBounded(remaining.map(h => h.closed), Math.max(50, totalTimeoutMs - graceMs))
  }
}

export async function execute(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  progress?: (text: string) => void,
  signal?: AbortSignal,
  controlOptions?: ExecuteControlOptions,
): Promise<CommandRecord> {
  const ops = controlOptions?.ops ?? defaultProcessControlOps
  const escalationDelayMs = Math.max(20, controlOptions?.escalationDelayMs ?? 1000)
  const reapPollIntervalMs = Math.max(10, controlOptions?.reapPollIntervalMs ?? 25)
  const maxForceReapWaitMs = Math.max(100, controlOptions?.maxForceReapWaitMs ?? 5000)
  const isWindows = ops.platform === 'win32'

  const context = executionContext()
  signal = signal ?? context?.signal
  if (signal?.aborted) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    let cancelled = false
    let childSettled = false
    let childSpawnFailed = false
    let groupSettled = false
    let forceKilledAt: number | null = null
    let killTimer: NodeJS.Timeout | undefined
    let reapPollTimer: NodeJS.Timeout | undefined
    let stdout = '', stderr = '', truncated = false
    const stdoutDecoder = new StringDecoder('utf8'), stderrDecoder = new StringDecoder('utf8')
    const append = (old: string, text: string) => { const result = old + text; if (result.length > LIMIT) truncated = true; return result.slice(0, LIMIT) }
    const pid = child.pid ?? 0
    const validPid = Number.isSafeInteger(pid) && pid > 0
    const pendingKillers = new Set<Promise<void>>()
    let resolveGroupClosed!: () => void
    const groupClosed = new Promise<void>(r => { resolveGroupClosed = r })

    const isPosixGroupAlive = (): boolean => {
      if (isWindows || !validPid || childSpawnFailed) return false
      try {
        ops.killProcessGroup(pid, 0)
        return true
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'EPERM') return true
        if (!childSettled && child.exitCode === null && child.signalCode === null) {
          try {
            ops.killProcess(pid, 0)
            return true
          } catch (innerErr) {
            return (innerErr as NodeJS.ErrnoException)?.code === 'EPERM'
          }
        }
        return false
      }
    }

    const finalizeGroup = () => {
      if (groupSettled) return
      groupSettled = true
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = undefined
      }
      if (reapPollTimer) {
        clearInterval(reapPollTimer)
        reapPollTimer = undefined
      }
      activeSubprocesses.delete(handle)
      resolveGroupClosed()
    }

    const tryFinalizeGroup = (): boolean => {
      if (groupSettled) return true
      if (!childSettled) return false
      if (childSpawnFailed) {
        finalizeGroup()
        return true
      }
      if (isWindows) {
        if (pendingKillers.size === 0) {
          finalizeGroup()
          return true
        }
        return false
      }
      if (!isPosixGroupAlive()) {
        finalizeGroup()
        return true
      }
      if (forceKilledAt !== null && Date.now() - forceKilledAt >= maxForceReapWaitMs) {
        finalizeGroup()
        return true
      }
      return false
    }

    const ensurePosixReapPolling = () => {
      if (isWindows || groupSettled || reapPollTimer) return
      reapPollTimer = setInterval(() => {
        tryFinalizeGroup()
      }, reapPollIntervalMs)
      reapPollTimer.unref?.()
    }

    const killProcessTree = (forceKill: boolean) => {
      if (groupSettled || childSpawnFailed) return
      if (isWindows) {
        if (validPid) {
          const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
          const killer = spawn(joinPath(systemRoot, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/t', '/f'], { shell: false, windowsHide: true, stdio: 'ignore' })
          const killerPromise = new Promise<void>(done => {
            let finished = false
            const complete = () => {
              if (finished) return
              finished = true
              done()
            }
            killer.on('error', complete)
            killer.on('close', complete)
          })
          pendingKillers.add(killerPromise)
          void killerPromise.finally(() => {
            pendingKillers.delete(killerPromise)
            tryFinalizeGroup()
          })
          killer.unref()
        }
        return
      }

      const sig: NodeJS.Signals = forceKill ? 'SIGKILL' : 'SIGTERM'
      if (forceKill && forceKilledAt === null) {
        forceKilledAt = Date.now()
      }
      if (validPid) {
        try {
          ops.killProcessGroup(pid, sig)
        } catch (err) {
          // Before setsid() completes in a freshly forked child, fallback to the direct PID if still running.
          if ((err as NodeJS.ErrnoException)?.code === 'ESRCH' && child.exitCode === null && child.signalCode === null) {
            try { ops.killProcess(pid, sig) } catch {}
          }
        }
      } else {
        try { child.kill(sig) } catch {}
      }
      ensurePosixReapPolling()
      tryFinalizeGroup()
    }

    const terminate = (forceImmediate = false) => {
      if (groupSettled || childSpawnFailed) return
      // Track process-group cleanup independently of child.exitCode / child.signalCode / childSettled:
      // a direct child may exit on SIGTERM while a SIGTERM-resistant descendant remains alive in -pid.
      if (!childSettled) {
        cancelled = true
      }
      if (forceImmediate) {
        if (killTimer) {
          clearTimeout(killTimer)
          killTimer = undefined
        }
        killProcessTree(true)
        return
      }
      killProcessTree(false)
      if (!killTimer && !groupSettled) {
        killTimer = setTimeout(() => {
          killTimer = undefined
          if (groupSettled) return
          killProcessTree(true)
        }, escalationDelayMs)
        killTimer.unref?.()
      }
    }

    const handle: ActiveSubprocessHandle = { terminate, closed: groupClosed }
    activeSubprocesses.add(handle)
    const onAbort = () => terminate(false)
    const removeAbort = () => signal?.removeEventListener('abort', onAbort)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout = append(stdout, stdoutDecoder.write(chunk)) })
    child.stderr.on('data', (chunk: Buffer) => { const text = stderrDecoder.write(chunk); stderr = append(stderr, text); progress?.(text.slice(0, 4096)) })
    child.on('error', () => {
      if (childSettled) return
      childSpawnFailed = true
      childSettled = true
      removeAbort()
      finalizeGroup()
      reject(new Error('Cannot start the private runtime. Open Environment and prepare it.'))
    })
    child.on('close', exitCode => {
      if (childSettled) return
      childSettled = true
      removeAbort()
      stdout = append(stdout, stdoutDecoder.end()); stderr = append(stderr, stderrDecoder.end())
      const record: CommandRecord = { executable, args, cwd, exitCode, stdout, stderr, truncated, ...(cancelled ? { cancelled: true } : {}) }
      context?.onCommand?.({ ...record, argv: [executable, ...args] } as TaskCommandRecord)
      // Only finalize the tracked group handle if no surviving descendants remain in the process group / pending killers.
      if (!tryFinalizeGroup()) {
        ensurePosixReapPolling()
      }
      resolve(record)
    })
  })
}
export function cliArgs(args: string[]): string[] { return ['-I', '-m', 'os_optics.cli', ...args] }
export function runArgs(input: string, output: string, resources: string): string[] {
  return ['project', 'run', input, '--out-dir', output, '--pattern-dir', resources, '--progress', 'json', '--status-contract', 'requirements']
}
export interface OfflineBundleManifest {
  schema: 'rimeoptics.offline_runtime_bundle'
  schemaVersion: 1
  pythonVersion: string
  packages: Record<string, string>
  hasWheelhouse: boolean
  hasManagedPython: boolean
  hasCatalog: boolean
  createdAt: string
}

export function validateOfflineBundleManifest(raw: unknown): OfflineBundleManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid offline runtime bundle manifest.')
  }
  const m = raw as Record<string, unknown>
  if (m.schema !== 'rimeoptics.offline_runtime_bundle' || m.schemaVersion !== 1) {
    throw new Error('Unsupported offline runtime bundle manifest schema.')
  }
  if (typeof m.pythonVersion !== 'string' || !m.pythonVersion.startsWith('3.12')) {
    throw new Error('Offline runtime bundle requires CPython 3.12.')
  }
  if (!m.packages || typeof m.packages !== 'object' || Array.isArray(m.packages)) {
    throw new Error('Offline runtime bundle packages map is missing.')
  }
  const pkgs = m.packages as Record<string, unknown>
  for (const req of ['os-optics', 'os-optics-kit', 'os-optics-lens'] as const) {
    if (typeof pkgs[req] !== 'string' || !pkgs[req]) {
      throw new Error(`Offline runtime bundle is missing required package '${req}'.`)
    }
  }
  if (pkgs['os-optics-lc'] !== undefined && typeof pkgs['os-optics-lc'] !== 'string') {
    throw new Error('Invalid optional os-optics-lc version in offline bundle.')
  }
  if (
    typeof m.hasWheelhouse !== 'boolean' ||
    typeof m.hasManagedPython !== 'boolean' ||
    typeof m.hasCatalog !== 'boolean' ||
    typeof m.createdAt !== 'string'
  ) {
    throw new Error('Offline runtime bundle flags are incomplete.')
  }
  return m as unknown as OfflineBundleManifest
}

export class Engine {
  readonly examples: string
  readonly uv: string
  readonly baseRoot: string
  readonly offlineBundleRoot: string
  readonly state: RuntimeState
  private readonly development: boolean
  private readonly appCwd: string
  private readonly fixture: boolean
  private readonly lockFile: string
  private readonly fetchImpl: typeof globalThis.fetch
  get root(): string { return this.state.activeSync().root }
  get python(): string { return this.pythonFor(this.root) }
  get lock(): string { return this.lockFile }
  private pythonFor(root: string): string { return join(root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python') }
  async activeEnvironment(): Promise<EnvironmentPointer> { return this.state.active() }
  constructor(executable: string, resources: string, development: boolean, cwd: string, fixtureRoot?: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch) {
    if (fixtureRoot && !development) throw new Error('Runtime fixture override is development/test only.')
    this.development = development
    this.appCwd = cwd
    this.fetchImpl = fetchImpl
    this.examples = join(development ? join(cwd, 'resources') : resources, 'examples')
    this.offlineBundleRoot = join(development ? join(cwd, 'resources') : resources, 'offline-runtime')
    this.fixture = !!fixtureRoot
    this.baseRoot = resolve(fixtureRoot ?? (development ? join(cwd, '.runtime') : join(dirname(executable), 'runtime')))
    this.state = new RuntimeState(this.baseRoot)
    const tool = process.platform === 'win32' ? 'uv.exe' : 'uv'
    const appTool = join(development ? join(cwd, 'resources') : resources, 'tools', tool)
    this.uv = development && !existsSync(appTool) && existsSync(join(cwd, '.thinkrail/context/_tools/uv-bin', tool)) ? join(cwd, '.thinkrail/context/_tools/uv-bin', tool) : appTool
    this.lockFile = join(development ? join(cwd, 'resources') : resources, 'runtime', 'requirements.lock')
  }
  private async writable(root = this.root) {
    try {
      await mkdir(root, { recursive: true })
      const path = join(root, `.write-check-${randomUUID()}`)
      const probe = await open(path, 'wx')
      await probe.close()
      await unlink(path)
    } catch { throw new Error('Software-directory runtime is not writable. Move/install RimeOptics in a writable directory or grant access; no userData fallback is used.') }
  }
  async inEnvironment<T>(environment: EnvironmentPointer, work: () => Promise<T>): Promise<T> { return taskEnvironment.run(environment, work) }
  currentEnvironment(): EnvironmentPointer | undefined { return taskEnvironment.getStore() }
  async command(args: string[], cwd: string, progress?: (text: string) => void, signal?: AbortSignal): Promise<CommandRecord> {
    const root = taskEnvironment.getStore()?.root ?? this.root
    return this.commandAt(root, args, cwd, progress, signal)
  }
  async commandAt(root: string, args: string[], cwd: string, progress?: (text: string) => void, signal?: AbortSignal): Promise<CommandRecord> {
    const normalized = resolve(root)
    if (normalized !== this.baseRoot) {
      const candidatePath = relative(this.state.candidatesRoot, normalized)
      if (!candidatePath || candidatePath === '..' || candidatePath.startsWith(`..${sep}`)) throw new Error('Runtime root is outside the app-relative environment directory.')
    }
    return execute(this.pythonFor(normalized), cliArgs(args), cwd, runtimeEnvironment(normalized), progress, signal)
  }
  async pythonCommand(args: string[], cwd: string, progress?: (text: string) => void, signal?: AbortSignal): Promise<CommandRecord> {
    const root = taskEnvironment.getStore()?.root ?? this.root
    return this.pythonCommandAt(root, args, cwd, progress, signal)
  }
  async pythonCommandAt(root: string, args: string[], cwd: string, progress?: (text: string) => void, signal?: AbortSignal): Promise<CommandRecord> {
    const normalized = resolve(root)
    if (normalized !== this.baseRoot) {
      const candidatePath = relative(this.state.candidatesRoot, normalized)
      if (!candidatePath || candidatePath === '..' || candidatePath.startsWith(`..${sep}`)) throw new Error('Runtime root is outside the app-relative environment directory.')
    }
    return execute(this.pythonFor(normalized), ['-I', ...args], cwd, runtimeEnvironment(normalized), progress, signal)
  }
  async doctor(): Promise<CommandRecord> {
    const active = await this.activeEnvironment()
    await this.writable(active.root)
    const result = await this.commandAt(active.root, ['doctor'], active.root)
    const doctor = JSON.parse(result.stdout)
    const versions = await execute(this.pythonFor(active.root), metadataArgs(this.fixture), active.root, runtimeEnvironment(active.root))
    if (versions.exitCode !== 0 || versions.truncated) throw new Error('Runtime package metadata check failed.')
    const v = JSON.parse(versions.stdout)
    // Core packages os-optics, os-optics-kit, and os-optics-lens are required; os-optics-lc is optional
    // (LCOS LUTs and DMD modulator profiles run directly on os-optics + os-optics-kit).
    if (result.exitCode !== 0 || result.truncated || !doctor.ready?.local_design || !doctor.engine?.version || !doctor.python?.version?.startsWith('3.12.') || !v['os-optics'] || !v['os-optics-kit'] || (!this.fixture && !v['os-optics-lens'])) {
      throw new Error('Runtime validation failed: Python 3.12 and required Engine, Kit, and Lens packages are unavailable.')
    }
    if (!this.fixture) await this.state.ensureDefaultManifest(v)
    return result
  }
  async updates(): Promise<{ current: Record<string, string>; available: Record<string, string>; active: EnvironmentPointer; candidates: RuntimeManifest[]; source: string; install: string }> {
    const active = await this.activeEnvironment()
    const result = await execute(this.pythonFor(active.root), metadataArgs(false), active.root, runtimeEnvironment(active.root))
    if (result.exitCode !== 0 || result.truncated) throw new Error('Cannot read the installed component versions. Prepare and validate the private runtime first.')
    const current = JSON.parse(result.stdout) as Record<string, string>
    const names = ['os-optics', 'os-optics-kit', 'os-optics-lens', 'os-optics-lc']
    const available: Record<string, string> = {}
    for (const name of names) {
      const signal = executionContext()?.signal
        ? AbortSignal.any([executionContext()!.signal!, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000)
      const response = await this.fetchImpl(`https://pypi.org/pypi/${name}/json`, { signal, headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`PyPI metadata check failed for ${name} (HTTP ${response.status}). The installed environment is unchanged.`)
      const metadata = await response.json() as { info?: { version?: unknown } }
      if (typeof metadata.info?.version !== 'string' || !/^\d+\.\d+\.\d+(?:[.+-][A-Za-z0-9.-]+)?$/.test(metadata.info.version)) throw new Error(`Invalid PyPI release metadata for ${name}.`)
      available[name] = metadata.info.version
    }
    await this.state.ensureDefaultManifest(current)
    return { current, available, active: await this.activeEnvironment(), candidates: await this.state.candidates(), source: 'PyPI JSON latest-release metadata only; no artifacts downloaded, resolved or installed.', install: 'Prepare candidate separately; metadata availability is not compatibility or validation evidence.' }
  }
  private async ensureUv(progress?: (text: string) => void): Promise<void> {
    if (existsSync(this.uv)) {
      try {
        const st = await lstat(this.uv)
        if (st.isFile() && !st.isSymbolicLink() && st.size > 0) return
      } catch { /* repair missing or broken uv below */ }
    }
    if (!this.development || process.platform !== 'win32' || process.arch !== 'x64') {
      throw new Error('Bundled uv is missing from application resources; reinstall RimeOptics. No system Python or PATH fallback is used.')
    }
    const ctxSignal = executionContext()?.signal
    ctxSignal?.throwIfAborted()
    progress?.(`Downloading official uv ${UV_BOOTSTRAP_VERSION}...\n`)
    const fetchHttps = async (url: string): Promise<Buffer> => {
      if (!url.startsWith('https://')) throw new Error('HTTPS required for uv bootstrap.')
      const signal = ctxSignal ? AbortSignal.any([ctxSignal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000)
      const res = await this.fetchImpl(url, { signal })
      if (!res.ok || (res.url && !res.url.startsWith('https://'))) throw new Error(`uv bootstrap download failed (${res.status}).`)
      return Buffer.from(await res.arrayBuffer())
    }
    const toolsDir = dirname(this.uv)
    await mkdir(toolsDir, { recursive: true })
    const scratchRoot = join(this.appCwd, '.thinkrail', 'context', '_runtime-bootstrap')
    await mkdir(scratchRoot, { recursive: true })
    const scratch = await mkdtemp(join(scratchRoot, 'download-'))
    const stagedUv = `${this.uv}.${randomUUID()}.tmp`
    try {
      const archive = await fetchHttps(UV_BOOTSTRAP_URL)
      if (createHash('sha256').update(archive).digest('hex') !== UV_BOOTSTRAP_SHA256) {
        throw new Error('uv archive SHA-256 mismatch; nothing extracted or installed.')
      }
      const zip = join(scratch, 'uv.zip'), expanded = join(scratch, 'expanded')
      await writeFile(zip, archive)
      const quote = (v: string) => `'${v.replaceAll("'", "''")}'`
      const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
      const psExe = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const extract = await execute(
        existsSync(psExe) ? psExe : 'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${quote(zip)}, ${quote(expanded)})`],
        scratch,
      )
      if (extract.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      if (extract.exitCode !== 0) throw new Error(`uv ZIP extraction failed: ${extract.stderr || extract.stdout}`)
      const extractedUv = join(expanded, 'uv.exe')
      if (!existsSync(extractedUv)) throw new Error('Official archive is missing uv.exe.')
      const idCheck = await execute(extractedUv, ['--version'], scratch)
      if (idCheck.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      if (idCheck.exitCode !== 0 || !idCheck.stdout.startsWith(`uv ${UV_BOOTSTRAP_VERSION} `)) {
        throw new Error('Unexpected uv executable version.')
      }
      for (const license of ['LICENSE-MIT', 'LICENSE-APACHE'] as const) {
        await writeFile(join(toolsDir, license), await fetchHttps(`https://raw.githubusercontent.com/astral-sh/uv/${UV_BOOTSTRAP_VERSION}/${license}`))
      }
      await copyFile(extractedUv, stagedUv)
      await rename(stagedUv, this.uv)
      await writeFile(join(toolsDir, 'provenance.json'), JSON.stringify({
        version: UV_BOOTSTRAP_VERSION,
        release: UV_BOOTSTRAP_URL,
        sha256: UV_BOOTSTRAP_SHA256,
        licenses: ['LICENSE-MIT', 'LICENSE-APACHE'],
      }, null, 2))
      progress?.(`Verified ${idCheck.stdout.trim()}\n`)
    } finally {
      await unlink(stagedUv).catch(() => {})
      await rm(scratch, { recursive: true, force: true }).catch(() => {})
    }
  }
  async prepareCandidate(progress?: (text: string) => void): Promise<RuntimeManifest> {
    if (this.fixture) throw new Error('Candidate updates are disabled for development fixture runtimes.')
    await this.ensureUv(progress)
    await this.writable(this.baseRoot)
    const current = await execute(this.pythonFor(this.baseRoot), metadataArgs(false), this.baseRoot, runtimeEnvironment(this.baseRoot))
    if (current.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    if (current.exitCode !== 0 || current.truncated) throw new Error('Cannot capture the current package identity; candidate was not created.')
    await this.state.ensureDefaultManifest(JSON.parse(current.stdout) as Record<string, string>)
    const envId = randomUUID(), candidate = this.state.candidateRoot(envId)
    const names = ['os-optics', 'os-optics-kit', 'os-optics-lens', 'os-optics-lc']
    const pins: string[] = []
    const ctxSignal = executionContext()?.signal
    for (const name of names) {
      ctxSignal?.throwIfAborted()
      let response: Response
      const fetchSignal = ctxSignal ? AbortSignal.any([ctxSignal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000)
      try { response = await this.fetchImpl(`https://pypi.org/pypi/${name}/json`, { signal: fetchSignal, headers: { accept: 'application/json' } }) }
      catch (err) {
        if (ctxSignal?.aborted) throw err
        throw new Error(`Cannot reach PyPI for ${name}; active environment is unchanged.`)
      }
      if (!response.ok) throw new Error(`PyPI returned HTTP ${response.status} for ${name}; active environment is unchanged.`)
      const metadata = await response.json() as { info?: { version?: unknown } }
      if (typeof metadata.info?.version !== 'string' || !/^\d+\.\d+\.\d+(?:[.+-][A-Za-z0-9.-]+)?$/.test(metadata.info.version)) throw new Error(`Invalid release version for ${name}.`)
      pins.push(`${name}==${metadata.info.version}`)
    }
    await mkdir(candidate, { recursive: true })
    await copyDirectorySnapshot(join(this.baseRoot, 'catalog'), join(candidate, 'catalog'))
    const req = join(candidate, 'requirements.in'), lock = join(candidate, 'requirements.lock')
    await writeFile(req, pins.join('\n') + '\n')
    const compile = await execute(this.uv, ['--no-config', 'pip', 'compile', '--generate-hashes', '--only-binary=:all:', '--index-url', 'https://pypi.org/simple', '--python-version', '3.12', req, '-o', lock], candidate, runtimeEnvironment(this.baseRoot), progress)
    if (compile.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    if (compile.exitCode !== 0 || compile.truncated) throw new Error(`Candidate lock generation failed: ${compile.stderr || compile.stdout || 'uv compile error'}.`)
    const python = this.pythonFor(candidate)
    for (const args of [ ['python','install','3.12','--no-bin','--no-registry'], ['venv','--allow-existing','--python','3.12','--managed-python',join(candidate,'venv')], ['pip','sync','--python',python,'--require-hashes','--only-binary=:all:','--index-url','https://pypi.org/simple',lock] ]) {
      const result = await execute(this.uv, ['--no-config', ...args], candidate, runtimeEnvironment(candidate), progress)
      if (result.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      if (result.exitCode !== 0 || result.truncated) throw new Error(`Candidate installation failed (exit ${result.exitCode}): ${result.stderr || result.stdout}`)
    }
    const manifest: RuntimeManifest = { formatVersion: 1, envId, root: candidate, versions: Object.fromEntries(pins.map(pin => { const [name, version] = pin.split('=='); return [name, version] })), state: 'installed-not-activated', switchable: false, createdAt: new Date().toISOString(), catalogSource: this.baseRoot }
    await this.state.writeManifest(candidate, manifest)
    return manifest
  }
  async validateCandidate(envId: string, progress?: (text: string) => void): Promise<RuntimeManifest> {
    if (this.fixture) throw new Error('Candidate updates are disabled for development fixture runtimes.')
    const root = this.state.candidateRoot(envId), manifest = await this.state.manifest(root)
    if (manifest.state === 'validated' && manifest.switchable && manifest.validation?.passed === true) return manifest
    if (manifest.state !== 'installed-not-activated' && manifest.state !== 'failed') throw new Error('Candidate must be installed before validation.')
    const python = this.pythonFor(root), env = runtimeEnvironment(root), records: CommandRecord[] = []
    const run = async (args: string[], cwd = root) => {
      const record = await execute(python, cliArgs(args), cwd, env, progress); records.push(record)
      if ((args[0] === 'project' && args[1] === 'run' ? ![0, 1, 2, 3].includes(record.exitCode ?? -1) : record.exitCode !== 0) || record.truncated) throw new Error(`Validation command failed: os-optics ${args.join(' ')} (exit ${record.exitCode}).`)
      return record
    }
    const pythonCode = async (code: string) => {
      const record = await execute(python, ['-I', '-c', code], root, env, progress); records.push(record)
      if (record.exitCode !== 0 || record.truncated) throw new Error(`Python adapter validation failed: ${record.stderr || record.stdout}`)
      return record
    }
    const report: Record<string, unknown> = { envId, startedAt: new Date().toISOString(), checks: {}, commands: records, passed: false }
    try {
      const requiredNames = ['os-optics', 'os-optics-kit', 'os-optics-lens'] as const
      const hasOptionalLc = typeof manifest.versions['os-optics-lc'] === 'string'
      const expectedNames = hasOptionalLc ? [...requiredNames, 'os-optics-lc'] : [...requiredNames]
      if (!requiredNames.every(name => typeof manifest.versions[name] === 'string')) throw new Error('Candidate package identity is incomplete.')
      const doctor = JSON.parse((await run(['doctor'])).stdout)
      if (!doctor.ready?.local_design || !doctor.python?.version?.startsWith('3.12.')) throw new Error('Candidate doctor did not report a supported local design runtime.')
      const packages = JSON.parse((await pythonCode(`import importlib.metadata as m,json; print(json.dumps({p:m.version(p) for p in ${JSON.stringify(expectedNames)}}))`)).stdout) as Record<string, string>
      for (const name of expectedNames) if (!packages[name] || packages[name] !== manifest.versions[name]) throw new Error(`Candidate package identity mismatch for ${name}.`)
      const capabilities = JSON.parse((await run(['capabilities'])).stdout)
      if (!capabilities.project_schema || !Array.isArray(capabilities.schema_kinds) || !capabilities.schema_kinds.includes('project') || !capabilities.json_api_methods || !capabilities.project_schema.project_schema_version || !capabilities.project_schema.schema) throw new Error('Candidate Engine capabilities or project schema registry is incomplete.')
      const schema = JSON.parse((await run(['schema', 'project'])).stdout)
      if (schema.properties?.schema?.const !== 'opensci.project' || schema.properties?.project_schema_version?.const !== capabilities.project_schema.project_schema_version) throw new Error('Candidate project schema does not match capabilities.')
      const lensExe = join(root, 'venv', process.platform === 'win32' ? 'Scripts/os-optics-lens.exe' : 'bin/os-optics-lens')
      const lensInfo = await execute(lensExe, ['info', '--max-output-bytes', '4096'], root, env, progress); records.push(lensInfo)
      if (lensInfo.exitCode !== 0 || lensInfo.truncated || JSON.parse(lensInfo.stdout).result?.package?.version !== packages['os-optics-lens']) throw new Error('Lens CLI info did not verify its installed index/package identity.')
      const lensSearch = await execute(lensExe, ['search', '--mode', 'specification', '--where', 'first_order.effective_focal_length_mm gte 1', '--limit', '1', '--max-output-bytes', '4096'], root, env, progress); records.push(lensSearch)
      const lensAnswer = JSON.parse(lensSearch.stdout)
      if (lensSearch.exitCode !== 0 || lensSearch.truncated || lensAnswer.ok !== true || !lensAnswer.snapshot?.id || !Array.isArray(lensAnswer.result?.candidates)) throw new Error('Lens CLI search did not return a valid indexed result.')
      let lcReport: Record<string, unknown> = { status: 'OPTIONAL_OMITTED' }
      if (hasOptionalLc) {
        const lc = await pythonCode("import json; from os_optics_lc import Cauchy, Material, Cell, DriveMap, lookup_table; from os_optics_lc.engine import to_modulator_model; m=Material(Cauchy(1.5),Cauchy(1.7),10.0,15.0,10.0,5.0); c=Cell(m,5.0); d=DriveMap((0.0,5.0)); t=lookup_table(c,d,550.0,levels=(0,1),n_z=16); a=to_modulator_model(c,d,(550.0,),pixel_count=(2,2),pitch_mm=(0.01,0.01),fill_factor=0.9,n_z=16); assert len(t.phase_rad)==2 and a['model_kind']; print(json.dumps({'adapter':'os_optics_lc.engine.to_modulator_model','lookupLevels':len(t.phase_rad),'modelKind':a['model_kind']}))")
        lcReport = JSON.parse(lc.stdout)
      }
      const activeRoot = root
      const catalogEntry = await readdir(join(activeRoot, 'catalog', 'releases'))
      if (!catalogEntry.some(name => name.endsWith('.json'))) throw new Error('Candidate validation needs the catalog release already used by the current runtime; no network sync was attempted.')
      const example = await run(['project', 'example', '--kind', 'beam_expander'])
      const projectDocument = JSON.parse(example.stdout)
      const pinnedCatalog = catalogEntry.map(name => ({ name, path: join(activeRoot, 'catalog', 'releases', name) })).find(entry => entry.name.includes(String(projectDocument.components.find((component: any) => component.product)?.product.catalog_version)))
      if (!pinnedCatalog) throw new Error('Candidate project example catalog release is absent from the current runtime snapshot.')
      const project = join(root, 'validation-beam-expander.json')
      await writeFile(project, example.stdout, 'utf8')
      const patternArgs = ['--catalog', pinnedCatalog.path]
      const check = await run(['project', 'check', project, ...patternArgs])
      if (!JSON.parse(check.stdout).project_hash) throw new Error('Candidate beam example check returned no project hash.')
      const output = join(root, 'validation-run')
      const calculation = await execute(python, cliArgs(['project', 'run', project, '--out-dir', output, ...patternArgs, '--progress', 'json', '--status-contract', 'requirements']), root, env, progress); records.push(calculation)
      if (![0, 1, 2, 3].includes(calculation.exitCode ?? -1) || calculation.truncated) throw new Error('Candidate beam example returned an unsupported run status.')
      const validation = { passed: true, envId, completedAt: new Date().toISOString(), python: doctor.python, packages, engine: doctor.engine, capabilities: { project_schema: capabilities.project_schema, schema_kinds: capabilities.schema_kinds, json_api_methods: Object.keys(capabilities.json_api_methods).length }, schema: { schema: schema.properties?.schema?.const, project_schema_version: schema.properties?.project_schema_version?.const }, lens: { info: JSON.parse(lensInfo.stdout), search: lensAnswer }, lc: lcReport, beam: { check: JSON.parse(check.stdout), run: JSON.parse(calculation.stdout), exitCode: calculation.exitCode, manifestExists: existsSync(join(output, 'manifest.json')) }, commands: records }
      if (!validation.beam.manifestExists) throw new Error('Candidate beam example did not write its run manifest.')
      report.passed = true; report.checks = validation
      const validationText = JSON.stringify(validation, null, 2)
      await writeFile(join(root, 'validation.json'), validationText)
      const validationSummary = { passed: true, completedAt: validation.completedAt, file: 'validation.json', sha256: createHash('sha256').update(validationText).digest('hex'), packages }
      const ready: RuntimeManifest = { ...manifest, state: 'validated', switchable: true, validation: validationSummary }
      await this.state.writeManifest(root, ready)
      return ready
    } catch (error) {
      report.error = error instanceof Error ? error.message : 'Candidate validation failed.'
      report.commands = records
      const validationText = JSON.stringify(report, null, 2)
      await writeFile(join(root, 'validation.json'), validationText)
      await this.state.writeManifest(root, { ...manifest, state: 'failed', switchable: false, validation: { passed: false, error: report.error, file: 'validation.json', sha256: createHash('sha256').update(validationText).digest('hex') } })
      throw error
    }
  }
  async activateCandidate(envId: string, busy: boolean): Promise<EnvironmentPointer> { return this.state.activate(envId, busy) }
  async rollback(busy: boolean): Promise<EnvironmentPointer> { return this.state.rollback(busy) }
  async updateStatus() {
    const status = await this.updates()
    return { ...status, rollback: await this.state.rollbackTarget() }
  }
  async prepareCatalog(progress?: (text: string) => void): Promise<CommandRecord[]> {
    // Only explicit Create calls this; checks and calculations never sync implicitly.
    const status = await this.command(['catalog', 'status'], this.root, progress)
    if (!status.truncated && JSON.parse(status.stdout).available && status.exitCode === 0) return [status]
    // Prefer pre-bundled offline catalog snapshot if shipped in resources/offline-runtime/catalog
    const offlineCatalogDir = join(this.offlineBundleRoot, 'catalog')
    if (existsSync(offlineCatalogDir)) {
      progress?.('Seeding private optical catalog from bundled offline snapshot...\n')
      await copyDirectorySnapshot(offlineCatalogDir, join(this.root, 'catalog'))
      const recheck = await this.command(['catalog', 'status'], this.root, progress)
      if (!recheck.truncated && recheck.exitCode === 0 && JSON.parse(recheck.stdout).available) {
        return [status, recheck]
      }
    }
    const sync = await this.command(['catalog', 'sync'], this.root, progress)
    if (sync.exitCode !== 0 || sync.truncated) throw new Error('Private catalog preparation failed. Create can download the official catalog; check network and retry.')
    return [status, sync]
  }
  private async hydrateFromOfflineBundle(bundleManifestPath: string, progress?: (text: string) => void): Promise<CommandRecord[]> {
    const manifest = validateOfflineBundleManifest(JSON.parse(await readFile(bundleManifestPath, 'utf8')))
    if (!manifest.hasManagedPython || !manifest.hasWheelhouse) {
      throw new Error('Bundled offline-runtime is missing managed CPython 3.12 or wheelhouse directory.')
    }
    await this.ensureUv(progress)
    await this.writable(this.baseRoot)
    progress?.('Hydrating isolated Python 3.12 runtime from bundled offline wheelhouse (zero network)...\n')
    await copyDirectorySnapshot(join(this.offlineBundleRoot, 'python'), join(this.baseRoot, 'python'))
    if (manifest.hasCatalog && existsSync(join(this.offlineBundleRoot, 'catalog'))) {
      await copyDirectorySnapshot(join(this.offlineBundleRoot, 'catalog'), join(this.baseRoot, 'catalog'))
    }
    const offlineLock = existsSync(join(this.offlineBundleRoot, 'requirements.lock'))
      ? join(this.offlineBundleRoot, 'requirements.lock')
      : this.lock
    const wheelhouse = join(this.offlineBundleRoot, 'wheelhouse')
    const basePython = this.pythonFor(this.baseRoot)
    const records: CommandRecord[] = []
    for (const args of offlineSetupArgs(this.baseRoot, basePython, offlineLock, wheelhouse)) {
      const record = await execute(this.uv, ['--no-config', ...args], this.baseRoot, runtimeEnvironment(this.baseRoot), progress)
      records.push(record)
      await writeFile(join(this.baseRoot, 'setup-log.json'), JSON.stringify(records, null, 2))
      if (record.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      if (record.exitCode !== 0) throw new Error(`Offline runtime hydration failed: ${record.stderr || record.stdout}`)
    }
    records.push(await this.doctor())
    await writeFile(join(this.baseRoot, 'offline-hydration.json'), JSON.stringify({ hydratedAt: new Date().toISOString(), bundle: manifest }, null, 2))
    return records
  }
  async setup(progress?: (text: string) => void): Promise<CommandRecord[]> {
    // Existing verified development runtime is never modified.
    if (this.fixture) return [await this.doctor()]
    const active = await this.activeEnvironment()
    if (active.root !== this.baseRoot) throw new Error('Setup cannot modify an activated candidate; prepare a new candidate instead.')
    if (existsSync(join(this.baseRoot, 'manifest.json'))) return [await this.doctor()]
    const offlineManifestPath = join(this.offlineBundleRoot, 'offline-bundle-manifest.json')
    if (existsSync(offlineManifestPath)) {
      return this.hydrateFromOfflineBundle(offlineManifestPath, progress)
    }
    await this.ensureUv(progress)
    await this.writable(this.baseRoot)
    if (!existsSync(this.lock)) throw new Error('Bundled runtime/requirements.lock is missing. Reinstall the runtime resources.')
    const records: CommandRecord[] = []
    const basePython = this.pythonFor(this.baseRoot)
    for (const args of setupArgs(this.baseRoot, basePython, this.lock)) {
      const record = await execute(this.uv, ['--no-config', ...args], this.baseRoot, runtimeEnvironment(this.baseRoot), progress); records.push(record)
      await writeFile(join(this.baseRoot, 'setup-log.json'), JSON.stringify(records, null, 2))
      if (record.cancelled) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      if (record.exitCode !== 0) throw new Error('Private runtime setup failed. See runtime/setup-log.json; retry after checking network and disk space.')
    }
    records.push(await this.doctor())
    const freeze = await execute(this.uv, ['--no-config', 'pip', 'freeze', '--python', basePython], this.baseRoot, runtimeEnvironment(this.baseRoot))
    await writeFile(join(this.baseRoot, 'requirements-resolved.txt'), freeze.stdout)
    return records
  }
}

// Do not inherit Python import hooks, virtualenv selection or uv/pip index/config overrides.
export function runtimeEnvironment(root: string, inherited: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(inherited).filter(([key]) => !/^(OS_OPTICS_|OPENSCI_|PYTHON|UV_|PIP_|VIRTUAL_ENV$|CONDA_PREFIX$|__PYVENV_LAUNCHER__$)/i.test(key)))
  return { ...env, OPENSCI_CATALOG_DIR: join(root, 'catalog'), OPENSCI_CATALOG_CHECK_INTERVAL: '0', PYTHONUTF8: '1', UV_PYTHON_INSTALL_DIR: join(root, 'python'), UV_CACHE_DIR: join(root, 'cache'), UV_PYTHON_BIN_DIR: join(root, 'bin'), UV_NO_CONFIG: '1' }
}
export function setupArgs(root: string, python: string, lock: string): string[][] {
  return [ ['python', 'install', '3.12', '--no-bin', '--no-registry'],
    ['venv', '--allow-existing', '--python', '3.12', '--managed-python', join(root, 'venv')],
    ['pip', 'sync', '--python', python, '--require-hashes', '--only-binary=:all:', '--index-url', 'https://pypi.org/simple', lock] ]
}
export function offlineSetupArgs(root: string, python: string, lock: string, wheelhouse: string): string[][] {
  return [
    ['venv', '--offline', '--allow-existing', '--python', '3.12', '--managed-python', join(root, 'venv')],
    ['pip', 'sync', '--offline', '--no-index', '--find-links', wheelhouse, '--python', python, '--require-hashes', '--only-binary=:all:', lock],
  ]
}

async function copyDirectorySnapshot(source: string, destination: string): Promise<void> {
  let entries
  try { entries = await readdir(source, { withFileTypes: true }) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
  await mkdir(destination, { recursive: true })
  for (const entry of entries) {
    const from = join(source, entry.name), to = join(destination, entry.name), stat = await lstat(from)
    if (stat.isSymbolicLink()) throw new Error('Runtime resource snapshot contains a symbolic link.')
    if (stat.isDirectory()) await copyDirectorySnapshot(from, to)
    else if (stat.isFile()) await copyFile(from, to)
    else throw new Error('Runtime resource snapshot contains an unsupported entry.')
  }
}

export function metadataArgs(fixture = false): string[] {
  if (fixture) {
    return ['-I', '-c', 'import importlib.metadata as m,json; print(json.dumps({p:m.version(p) for p in ["os-optics","os-optics-kit"]}))']
  }
  return [
    '-I',
    '-c',
    'import importlib.metadata as m,json; out={p:m.version(p) for p in ["os-optics","os-optics-kit","os-optics-lens"]}; ' +
      'exec("try:\\n out[\\"os-optics-lc\\"]=m.version(\\"os-optics-lc\\")\\nexcept Exception:\\n pass"); print(json.dumps(out))',
  ]
}
