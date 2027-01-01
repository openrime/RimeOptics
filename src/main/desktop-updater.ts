import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  MAX_INSTALLER_BYTES,
  MAX_MANIFEST_BYTES,
  parseDistributorSettings,
  releaseOffer,
  selectInstaller,
  validateDistributorUrl,
  type AppUpdateCheckResult,
  type AppUpdateInfo,
  type AppUpdateRequest,
  type InstallerChannel,
  type ReleaseAdvisoryConfig,
  type ReleaseInstaller,
  type ReleaseOffer,
  type UpdateProgress,
} from '../shared/release-advisory'

export const INSTALL_HELPER_SCRIPT = `param(
    [Parameter(Mandatory = $true)][ValidateSet('nsis', 'portable')][string]$Mode,
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true)][string]$Staging,
    [Parameter(Mandatory = $true)][int]$ParentId,
    [Parameter(Mandatory = $true)][string]$Digest,
    [Parameter(Mandatory = $true)][string]$Destination,
    [string]$PortableTarget = ''
)
$ErrorActionPreference = 'Stop'
$log = Join-Path $Staging 'installer.log'

function Resolve-CanonicalPath([string]$PathValue) {
    $full = [System.IO.Path]::GetFullPath($PathValue)
    if (Test-Path -LiteralPath $full) {
        return (Get-Item -LiteralPath $full -Force).FullName.TrimEnd('\\', '/')
    }
    return $full.TrimEnd('\\', '/')
}

function Get-Sha256Hex([string]$LiteralPath) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($LiteralPath)
        try {
            return [System.BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '')
        } finally {
            $stream.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
}

function Get-ApplicationProcesses([string]$Name, [string]$Executable) {
    foreach ($candidate in [System.Diagnostics.Process]::GetProcessesByName($Name)) {
        try {
            # Retain the original handle before checking identity; never terminate a reused PID.
            $null = $candidate.Handle
            if (-not $candidate.HasExited) {
                $candidatePath = Resolve-CanonicalPath $candidate.MainModule.FileName
                if ([string]::Equals($candidatePath, $Executable, [System.StringComparison]::OrdinalIgnoreCase)) {
                    $candidate
                    continue
                }
            }
        } catch {
            # A process may exit concurrently while its MainModule is being inspected.
            try {
                $candidate.Refresh()
                $null = $candidate.WaitForExit(100)
                $candidate.Refresh()
            } catch {}
            if (-not $candidate.HasExited) { throw }
        }
        $candidate.Dispose()
    }
}

function Get-TrackedProcesses([array]$Targets) {
    $seen = @{}
    foreach ($target in $Targets) {
        foreach ($proc in @(Get-ApplicationProcesses $target.Name $target.Executable)) {
            if ($seen.ContainsKey($proc.Id)) {
                $proc.Dispose()
            } else {
                $seen[$proc.Id] = $true
                $proc
            }
        }
    }
}

try {
    $parent = Get-Process -Id $ParentId -ErrorAction Stop
    # Hold the original process handle so a reused PID cannot identify a new process.
    $null = $parent.Handle
    $executable = Resolve-CanonicalPath $parent.MainModule.FileName
    $processName = $parent.ProcessName
    $destinationFull = Resolve-CanonicalPath $Destination
    $targets = @(@{ Name = $processName; Executable = $executable })
    $portableFull = ''

    if ($Mode -eq 'portable') {
        if ([string]::IsNullOrWhiteSpace($PortableTarget)) {
            throw 'Portable target executable path is required.'
        }
        if (-not (Test-Path -LiteralPath $PortableTarget -PathType Leaf)) {
            throw 'Application executable does not match the installation directory.'
        }
        $portableFull = Resolve-CanonicalPath $PortableTarget
        $portableDir = Resolve-CanonicalPath ([System.IO.Path]::GetDirectoryName($portableFull))
        if (-not [string]::Equals(
            $portableDir, $destinationFull,
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
            throw 'Application executable does not match the installation directory.'
        }
        if (-not [string]::Equals($portableFull, $executable, [System.StringComparison]::OrdinalIgnoreCase)) {
            $targets += @{
                Name = [System.IO.Path]::GetFileNameWithoutExtension($portableFull)
                Executable = $portableFull
            }
        }
    } else {
        $exeDir = Resolve-CanonicalPath ([System.IO.Path]::GetDirectoryName($executable))
        if (-not [string]::Equals(
            $exeDir, $destinationFull,
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
            throw 'Application executable does not match the installation directory.'
        }
    }

    $ready = Join-Path $Staging 'helper.ready'
    $grace = [System.Diagnostics.Stopwatch]::StartNew()
    [System.IO.File]::WriteAllText("$ready.tmp", [string]$PID)
    [System.IO.File]::Move("$ready.tmp", $ready)

    # Wait for every instance of this installed executable (and portable wrapper), including survivors after the parent exits.
    do {
        $running = @(Get-TrackedProcesses $targets)
        if ($running.Count -eq 0 -and $parent.HasExited) { break }
        $remaining = 5000 - $grace.ElapsedMilliseconds
        if ($remaining -le 0) { break }
        foreach ($process in $running) { $process.Dispose() }
        Start-Sleep -Milliseconds ([int][Math]::Min(100, $remaining))
    } while ($true)

    # Include the held parent even if it disappeared from a process enumeration snapshot.
    if (-not $parent.HasExited -and $running.Id -notcontains $parent.Id) { $running += $parent }
    try {
        foreach ($process in $running) {
            if (-not $process.HasExited) {
                try { $process.Kill() } catch {
                    try { $process.Refresh() } catch {}
                    if (-not $process.HasExited) { throw }
                }
            }
        }
        $termination = [System.Diagnostics.Stopwatch]::StartNew()
        foreach ($process in $running) {
            $remaining = [Math]::Max(0, 5000 - $termination.ElapsedMilliseconds)
            if (-not $process.WaitForExit([int]$remaining)) {
                throw "Application process $($process.Id) did not terminate; installation cancelled."
            }
        }
    } finally {
        foreach ($process in $running) {
            if (-not [object]::ReferenceEquals($process, $parent)) { $process.Dispose() }
        }
    }

    if (-not [string]::Equals(
        (Get-Sha256Hex $Installer), $Digest,
        [System.StringComparison]::OrdinalIgnoreCase
    )) {
        throw 'Installer SHA-256 verification failed.'
    }

    $remainingProcesses = @(Get-TrackedProcesses $targets)
    try {
        if (-not $parent.HasExited -or $remainingProcesses.Count -ne 0) {
            throw 'Application is still running; installation cancelled.'
        }
    } finally {
        foreach ($process in $remainingProcesses) { $process.Dispose() }
    }

    if ($Mode -eq 'portable') {
        $backup = "$portableFull.previous-$PID.bak"
        $nextTemp = "$portableFull.next-$PID.tmp"
        if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
        if (Test-Path -LiteralPath $nextTemp) { Remove-Item -LiteralPath $nextTemp -Force }
        [System.IO.File]::Copy($Installer, $nextTemp, $true)
        if (-not [string]::Equals(
            (Get-Sha256Hex $nextTemp), $Digest,
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
            Remove-Item -LiteralPath $nextTemp -Force -ErrorAction SilentlyContinue
            throw 'Staged portable executable verification failed.'
        }
        $movedOld = $false
        $replaceWatch = [System.Diagnostics.Stopwatch]::StartNew()
        while ($true) {
            try {
                [System.IO.File]::Move($portableFull, $backup)
                $movedOld = $true
                break
            } catch {
                if ($replaceWatch.ElapsedMilliseconds -ge 5000) {
                    Remove-Item -LiteralPath $nextTemp -Force -ErrorAction SilentlyContinue
                    throw
                }
                Start-Sleep -Milliseconds 100
            }
        }
        try {
            [System.IO.File]::Move($nextTemp, $portableFull)
        } catch {
            if ($movedOld -and -not (Test-Path -LiteralPath $portableFull) -and (Test-Path -LiteralPath $backup)) {
                [System.IO.File]::Move($backup, $portableFull)
            }
            Remove-Item -LiteralPath $nextTemp -Force -ErrorAction SilentlyContinue
            throw
        }
        Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
        Start-Process -FilePath $portableFull -ArgumentList @('--updated') -WorkingDirectory $destinationFull | Out-Null
    } else {
        # Electron-builder NSIS silent update mode, relaunch after installation, preserve the current install directory.
        # NSIS requires /D to be last and its path to be unquoted.
        $setup = Start-Process -FilePath $Installer -ArgumentList @('/S', '--updated', '--force-run', "/D=$destinationFull") -PassThru
        $setup.WaitForExit()
        if ($setup.ExitCode -ne 0) { throw "Installer exited with code $($setup.ExitCode)." }
    }

    # Staging is the native-created temporary directory, never a renderer-supplied path.
    Remove-Item -LiteralPath $Staging -Recurse -Force
} catch {
    $_ | Out-String | Set-Content -LiteralPath $log -Encoding UTF8
    exit 1
}
`

export interface HttpStreamOptions {
  url: string
  allowHttp: boolean
  timeoutMs: number
  idleTimeoutMs?: number
  headers?: Record<string, string>
  onChunk: (chunk: Uint8Array) => Promise<void> | void
}

export type HttpStreamTransport = (options: HttpStreamOptions) => Promise<void>

export function assertAllowedRedirect(
  nextUrlText: string,
  currentUrl: URL,
  previousHttps: boolean,
  allowHttp: boolean,
  hops: number,
): URL {
  if (hops >= 10) {
    throw new Error('Unsafe installer redirect')
  }
  let nextUrl: URL
  try {
    nextUrl = new URL(nextUrlText, currentUrl)
  } catch {
    throw new Error('Unsafe installer redirect')
  }
  const seenHttps = previousHttps || currentUrl.protocol === 'https:'
  const allowedScheme =
    nextUrl.protocol === 'https:' ||
    (allowHttp && !seenHttps && nextUrl.protocol === 'http:')
  if (!allowedScheme || nextUrl.username || nextUrl.password) {
    throw new Error('Unsafe installer redirect')
  }
  return nextUrl
}

/** Standard WHATWG fetch transport with manual redirect inspection (ideal for Node tests and non-Electron environments). */
export function createNodeFetchTransport(fetchFn: typeof globalThis.fetch = globalThis.fetch): HttpStreamTransport {
  return async ({ url, allowHttp, timeoutMs, idleTimeoutMs = 30_000, headers, onChunk }) => {
    let current = validateDistributorUrl(url, allowHttp)
    let previousHttps = current.protocol === 'https:'
    let hops = 0
    const controller = new AbortController()
    const totalTimer = setTimeout(() => controller.abort(new Error('Updater request timed out')), timeoutMs)
    totalTimer.unref?.()
    let idleTimer: NodeJS.Timeout | undefined
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => controller.abort(new Error('Updater read timed out')), idleTimeoutMs)
      idleTimer.unref?.()
    }
    try {
      while (true) {
        resetIdle()
        const response = await fetchFn(current.href, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': 'RimeOptics desktop installer',
            ...headers,
          },
        })
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location')
          await response.body?.cancel().catch(() => {})
          if (!location) throw new Error('Unsafe installer redirect')
          current = assertAllowedRedirect(location, current, previousHttps, allowHttp, hops)
          previousHttps = previousHttps || current.protocol === 'https:'
          hops += 1
          continue
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => {})
          throw new Error(`HTTP ${response.status}`)
        }
        if (!response.body) return
        const reader = response.body.getReader()
        try {
          while (true) {
            resetIdle()
            const { done, value } = await reader.read()
            if (done) break
            if (value && value.byteLength > 0) {
              await onChunk(value)
            }
          }
        } finally {
          reader.releaseLock()
        }
        return
      }
    } finally {
      clearTimeout(totalTimer)
      if (idleTimer) clearTimeout(idleTimer)
    }
  }
}

/** Electron Chromium network transport preserving OS proxy configuration and inspecting every redirect hop. */
export function createElectronNetTransport(electronNet: typeof import('electron').net): HttpStreamTransport {
  return ({ url, allowHttp, timeoutMs, idleTimeoutMs = 30_000, headers, onChunk }) =>
    new Promise<void>((resolvePromise, rejectPromise) => {
      let current: URL
      try {
        current = validateDistributorUrl(url, allowHttp)
      } catch (error) {
        rejectPromise(error)
        return
      }
      let previousHttps = current.protocol === 'https:'
      let hops = 0
      let settled = false
      const request = electronNet.request({
        url: current.href,
        method: 'GET',
        redirect: 'manual',
      })
      request.setHeader('User-Agent', 'RimeOptics desktop installer')
      if (headers) {
        for (const [k, v] of Object.entries(headers)) request.setHeader(k, v)
      }
      let idleTimer: NodeJS.Timeout | undefined
      const finish = (error?: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(totalTimer)
        if (idleTimer) clearTimeout(idleTimer)
        if (error) {
          try { request.abort() } catch {}
          rejectPromise(error instanceof Error ? error : new Error(String(error)))
        } else {
          resolvePromise()
        }
      }
      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => finish(new Error('Updater read timed out')), idleTimeoutMs)
        idleTimer.unref?.()
      }
      const totalTimer = setTimeout(() => finish(new Error('Updater request timed out')), timeoutMs)
      totalTimer.unref?.()
      resetIdle()

      request.on('redirect', (_statusCode, _method, redirectUrl) => {
        try {
          resetIdle()
          current = assertAllowedRedirect(redirectUrl, current, previousHttps, allowHttp, hops)
          previousHttps = previousHttps || current.protocol === 'https:'
          hops += 1
          request.followRedirect()
        } catch (error) {
          finish(error)
        }
      })

      request.on('response', response => {
        resetIdle()
        const statusCode = response.statusCode ?? 0
        if (statusCode < 200 || statusCode >= 300) {
          finish(new Error(`HTTP ${statusCode}`))
          return
        }
        const stream = response as unknown as { pause?: () => void; resume?: () => void }
        let chain = Promise.resolve()
        response.on('data', (chunk: Buffer) => {
          if (settled) return
          resetIdle()
          stream.pause?.()
          chain = chain
            .then(() => onChunk(chunk))
            .then(() => { if (!settled) stream.resume?.() })
            .catch(err => finish(err))
        })
        response.on('end', () => {
          void chain.then(() => finish(), err => finish(err))
        })
        response.on('error', (err: Error) => finish(err))
      })

      request.on('error', err => finish(err))
      request.end()
    })
}

export function resolveReleaseAdvisoryConfig(params: {
  platform: NodeJS.Platform
  arch: string
  isPackaged: boolean
  portableExecutableFile?: string
  rawAdvisory?: unknown
  envBuiltAt?: string
}): ReleaseAdvisoryConfig | null {
  const { platform, arch, isPackaged, portableExecutableFile, rawAdvisory, envBuiltAt } = params
  if (platform !== 'win32' || arch !== 'x64') {
    return null
  }
  const installerChannel: InstallerChannel =
    isPackaged && portableExecutableFile ? 'windows-x86_64-portable' : 'windows-x86_64'

  let builtAt: number | undefined
  let distributorInput: unknown = undefined

  if (rawAdvisory !== undefined && rawAdvisory !== null) {
    if (typeof rawAdvisory !== 'object' || Array.isArray(rawAdvisory)) {
      throw new Error('Invalid distributor release advisory configuration')
    }
    const record = rawAdvisory as Record<string, unknown>
    if (record.builtAt !== undefined) {
      if (typeof record.builtAt !== 'number' || !Number.isSafeInteger(record.builtAt) || record.builtAt <= 0) {
        throw new Error('Invalid distributor release advisory configuration')
      }
      builtAt = record.builtAt
    }
    const rest = Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'builtAt'))
    if (Object.keys(rest).length > 0) {
      distributorInput = rest
    }
  }

  if (builtAt === undefined && envBuiltAt !== undefined && envBuiltAt !== '') {
    const parsed = Number(envBuiltAt)
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      builtAt = parsed
    }
  }

  if (builtAt === undefined) {
    // Still validate distributor fields if explicitly supplied so malformed configs never fail silently.
    if (distributorInput !== undefined) {
      parseDistributorSettings(distributorInput)
    }
    return null
  }

  const settings = parseDistributorSettings(distributorInput)
  return {
    ...settings,
    builtAt,
    platform: 'windows-x86_64',
    installerChannel,
  }
}

export async function fetchReleaseManifest(
  transport: HttpStreamTransport,
  endpointUrl: string,
  allowHttp: boolean,
): Promise<unknown> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  try {
    await transport({
      url: endpointUrl,
      allowHttp,
      timeoutMs: 10_000,
      idleTimeoutMs: 10_000,
      headers: { Accept: 'application/json' },
      onChunk(chunk) {
        totalBytes += chunk.byteLength
        if (totalBytes > MAX_MANIFEST_BYTES) {
          throw new Error('Release metadata is too large')
        }
        chunks.push(Buffer.from(chunk))
      },
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (msg === 'Release metadata is too large') throw error
    throw new Error(`Read release metadata: ${msg}`)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    throw new Error(`Parse release metadata: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function writeVerifiedInstaller(params: {
  transport: HttpStreamTransport
  url: string
  allowHttp: boolean
  destinationPath: string
  installer: ReleaseInstaller
  onProgress: (progress: UpdateProgress) => void
}): Promise<void> {
  const { transport, url, allowHttp, destinationPath, installer, onProgress } = params
  if (installer.size <= 0 || installer.size > MAX_INSTALLER_BYTES) {
    throw new Error('Invalid Windows installer identity, size or checksum')
  }
  const handle = await open(destinationPath, 'w', 0o600)
  let received = 0
  const hash = createHash('sha256')
  let lastReportedAt = Date.now()
  let succeeded = false
  onProgress({ received: 0, total: installer.size })
  try {
    await transport({
      url,
      allowHttp,
      timeoutMs: 600_000,
      idleTimeoutMs: 30_000,
      async onChunk(chunk) {
        received += chunk.byteLength
        if (received > installer.size) {
          throw new Error('Installer exceeded its declared size')
        }
        hash.update(chunk)
        let offset = 0
        while (offset < chunk.byteLength) {
          const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset)
          if (bytesWritten <= 0) throw new Error('Write installer failed')
          offset += bytesWritten
        }
        const now = Date.now()
        if (now - lastReportedAt >= 200 || received === installer.size) {
          onProgress({ received, total: installer.size })
          lastReportedAt = now
        }
      },
    })
    const digest = hash.digest('hex')
    if (received !== installer.size || digest.toLowerCase() !== installer.sha256.toLowerCase()) {
      throw new Error('Installer size or SHA-256 verification failed')
    }
    await handle.sync()
    succeeded = true
  } finally {
    await handle.close().catch(() => {})
    if (!succeeded) {
      await unlink(destinationPath).catch(() => {})
    }
  }
}

export interface StartHelperOptions {
  mode: 'nsis' | 'portable'
  stagingDir: string
  installerPath: string
  destinationDir: string
  portableTargetPath?: string
  sha256: string
  parentPid?: number
  systemRoot?: string
  timeoutMs?: number
}

export async function startWindowsInstallerHelper(options: StartHelperOptions): Promise<void> {
  const {
    mode,
    stagingDir,
    installerPath,
    destinationDir,
    portableTargetPath,
    sha256,
    parentPid = process.pid,
    systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT,
    timeoutMs = 10_000,
  } = options
  if (!systemRoot) {
    throw new Error('Windows system directory is unavailable')
  }
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  if (!existsSync(powershell)) {
    throw new Error('Windows PowerShell executable is unavailable')
  }
  const scriptPath = join(stagingDir, 'install.ps1')
  const readyPath = join(stagingDir, 'helper.ready')
  await unlink(readyPath).catch(err => {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  })
  await writeFile(scriptPath, INSTALL_HELPER_SCRIPT, 'utf8')

  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath,
    '-Mode',
    mode,
    '-Installer',
    installerPath,
    '-Staging',
    stagingDir,
    '-ParentId',
    String(parentPid),
    '-Digest',
    sha256,
    '-Destination',
    destinationDir,
    ...(mode === 'portable' && portableTargetPath ? ['-PortableTarget', portableTargetPath] : []),
  ]

  const helperEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'),
  )
  const child: ChildProcess = spawn(powershell, args, {
    detached: true,
    windowsHide: true,
    shell: false,
    stdio: 'ignore',
    env: helperEnv,
  })

  let spawnError: Error | undefined
  child.on('error', err => { spawnError = err })

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (spawnError) {
      throw new Error(`Launch installer helper: ${spawnError.message}`)
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error('Installer helper exited before handoff')
    }
    if (child.pid !== undefined) {
      try {
        const acknowledgedPid = (await readFile(readyPath, 'utf8')).trim()
        if (acknowledgedPid === String(child.pid)) {
          child.unref()
          return
        }
      } catch {
        // helper.ready is written atomically once parent and destination checks succeed.
      }
    }
    await new Promise(r => setTimeout(r, 50))
  }

  try { child.kill() } catch {}
  throw new Error('Installer helper did not acknowledge readiness')
}

interface PreparedInstaller {
  stagingDir: string
  installerPath: string
  version: string
  sha256: string
  mode: 'nsis' | 'portable'
}

export interface DesktopUpdaterDependencies {
  getCurrentVersion: () => string
  getProductName?: () => string
  getConfig: () => Promise<ReleaseAdvisoryConfig | null> | ReleaseAdvisoryConfig | null
  getExecutablePath: () => string
  getPortableExecutablePath?: () => string | undefined
  transport: HttpStreamTransport
  openExternal: (url: string) => Promise<void>
  emitProgress: (progress: UpdateProgress) => void
  prepareForInstall: () => Promise<void>
  startHelper?: (options: StartHelperOptions) => Promise<void>
  exitApp: () => void
  stagingParentDir?: string
}

export class DesktopUpdaterService {
  private locked = false
  private prepared: PreparedInstaller | null = null
  private lastOffer: ReleaseOffer | null = null
  private readonly deps: DesktopUpdaterDependencies

  constructor(deps: DesktopUpdaterDependencies) {
    this.deps = deps
  }

  async handle(request: AppUpdateRequest): Promise<AppUpdateInfo | AppUpdateCheckResult | { ok: true }> {
    if (request.kind === 'info') return this.info()
    if (request.kind === 'check') return this.check()
    if (request.kind === 'openRelease') {
      await this.openRelease(request.version)
      return { ok: true }
    }
    if (request.kind === 'download') {
      await this.download(request.version)
      return { ok: true }
    }
    await this.install(request.version)
    return { ok: true }
  }

  async info(): Promise<AppUpdateInfo> {
    const currentVersion = this.deps.getCurrentVersion()
    let config: ReleaseAdvisoryConfig | null = null
    try {
      config = await this.deps.getConfig()
    } catch {
      config = null
    }
    if (!config) {
      return { currentVersion, supported: false, installMode: 'unsupported' }
    }
    return {
      currentVersion,
      supported: true,
      installMode: config.installerChannel === 'windows-x86_64-portable' ? 'portable' : 'nsis',
    }
  }

  async check(): Promise<AppUpdateCheckResult> {
    const config = await this.deps.getConfig()
    if (!config) {
      return { offer: null }
    }
    const allowHttp = Boolean(config.allowHttp)
    const endpoint = validateDistributorUrl(config.endpoint, allowHttp)
    const raw = await fetchReleaseManifest(this.deps.transport, endpoint.href, allowHttp)
    const offer = releaseOffer(
      raw,
      config,
      this.deps.getCurrentVersion(),
      this.deps.getProductName?.() ?? 'RimeOptics',
    )
    this.lastOffer = offer
    return {
      offer: offer ? { version: offer.version, canInstall: offer.canInstall } : null,
    }
  }

  async openRelease(version: string): Promise<void> {
    const config = await this.deps.getConfig()
    if (!config) throw new Error('This build does not support updates')
    let offer = this.lastOffer && this.lastOffer.version === version ? this.lastOffer : null
    if (!offer) {
      const allowHttp = Boolean(config.allowHttp)
      const endpoint = validateDistributorUrl(config.endpoint, allowHttp)
      const raw = await fetchReleaseManifest(this.deps.transport, endpoint.href, allowHttp)
      offer = releaseOffer(
        raw,
        config,
        this.deps.getCurrentVersion(),
        this.deps.getProductName?.() ?? 'RimeOptics',
      )
      this.lastOffer = offer
    }
    if (!offer || offer.version !== version) {
      throw new Error('Release changed or is no longer available')
    }
    const parsed = new URL(offer.url)
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error('Invalid release page URL')
    }
    if (parsed.protocol === 'http:' && !config.allowHttp) {
      throw new Error('Release page requires HTTPS')
    }
    await this.deps.openExternal(parsed.href)
  }

  async download(version: string): Promise<void> {
    if (this.locked) throw new Error('Another installer operation is running')
    this.locked = true
    try {
      await this.clearPrepared()
      const config = await this.deps.getConfig()
      if (!config) throw new Error('This build does not support updates')
      const allowHttp = Boolean(config.allowHttp)
      const endpoint = validateDistributorUrl(config.endpoint, allowHttp)
      const raw = await fetchReleaseManifest(this.deps.transport, endpoint.href, allowHttp)
      const productName = this.deps.getProductName?.() ?? 'RimeOptics'
      const { installer, downloadUrl } = selectInstaller(
        raw,
        version,
        this.deps.getCurrentVersion(),
        config,
        productName,
      )
      const parentDir = this.deps.stagingParentDir ?? tmpdir()
      await mkdir(parentDir, { recursive: true })
      const stagingDir = await mkdtemp(join(parentDir, 'rimeoptics-update-'))
      const mode = config.installerChannel === 'windows-x86_64-portable' ? 'portable' : 'nsis'
      const installerPath = join(stagingDir, mode === 'portable' ? 'portable-update.exe' : 'setup.exe')
      try {
        await writeVerifiedInstaller({
          transport: this.deps.transport,
          url: downloadUrl,
          allowHttp: allowHttp && endpoint.protocol === 'http:',
          destinationPath: installerPath,
          installer,
          onProgress: progress => this.deps.emitProgress(progress),
        })
      } catch (error) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => {})
        throw error
      }
      this.prepared = {
        stagingDir,
        installerPath,
        version,
        sha256: installer.sha256,
        mode,
      }
    } finally {
      this.locked = false
    }
  }

  async install(version: string): Promise<void> {
    if (this.locked) throw new Error('Another installer operation is running')
    this.locked = true
    let handedOff = false
    try {
      const prepared = this.prepared
      if (!prepared || prepared.version !== version) {
        throw new Error('Download and verify this installer first')
      }
      await this.deps.prepareForInstall()
      const portablePath = this.deps.getPortableExecutablePath?.()
      const targetExe =
        prepared.mode === 'portable' && portablePath
          ? resolve(portablePath)
          : resolve(this.deps.getExecutablePath())
      const destinationDir = dirname(targetExe)
      const runHelper = this.deps.startHelper ?? startWindowsInstallerHelper
      await runHelper({
        mode: prepared.mode,
        stagingDir: prepared.stagingDir,
        installerPath: prepared.installerPath,
        destinationDir,
        ...(prepared.mode === 'portable' ? { portableTargetPath: targetExe } : {}),
        sha256: prepared.sha256,
      })
      // The acknowledged helper now owns staging directory cleanup after this process exits.
      this.prepared = null
      handedOff = true
      this.deps.exitApp()
    } finally {
      if (!handedOff) {
        this.locked = false
      }
    }
  }

  async dispose(): Promise<void> {
    if (!this.locked) {
      await this.clearPrepared()
    }
  }

  private async clearPrepared(): Promise<void> {
    const existing = this.prepared
    this.prepared = null
    if (existing) {
      await rm(existing.stagingDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}
