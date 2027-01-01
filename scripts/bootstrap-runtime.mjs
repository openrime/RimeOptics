import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile, copyFile, rename, rm, unlink } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const soft = process.argv.includes('--if-needed')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const version = '0.14.0'
const sha256 = '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f'
const release = `https://github.com/astral-sh/uv/releases/download/${version}/uv-x86_64-pc-windows-msvc.zip`
const tools = join(root, 'resources', 'tools')
const uvExe = join(tools, 'uv.exe')
const provenanceFile = join(tools, 'provenance.json')

function isAlreadyBootstrapped() {
  if (!existsSync(uvExe) || !existsSync(provenanceFile) || !existsSync(join(tools, 'LICENSE-MIT')) || !existsSync(join(tools, 'LICENSE-APACHE'))) {
    return false
  }
  try {
    const prov = JSON.parse(readFileSync(provenanceFile, 'utf8'))
    if (prov.version !== version || prov.sha256 !== sha256) return false
    const check = spawnSync(uvExe, ['--version'], { encoding: 'utf8', windowsHide: true })
    return check.status === 0 && typeof check.stdout === 'string' && check.stdout.startsWith(`uv ${version} `)
  } catch {
    return false
  }
}

async function download(url) {
  if (!url.startsWith('https://')) throw new Error('HTTPS required')
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) })
  if (!response.ok || !response.url.startsWith('https://')) throw new Error(`Download failed: ${url} (${response.status})`)
  return Buffer.from(await response.arrayBuffer())
}

async function run() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    if (soft) return
    throw new Error('Bootstrap supports Windows x64 only.')
  }
  if (isAlreadyBootstrapped()) return
  await mkdir(tools, { recursive: true })
  // Retain download evidence in ignored project-local scratch space, never the supplied fixture.
  const scratchRoot = join(root, '.thinkrail', 'context', '_runtime-bootstrap')
  await mkdir(scratchRoot, { recursive: true })
  const scratch = await mkdtemp(join(scratchRoot, 'download-'))
  const stagedUv = `${uvExe}.${randomUUID()}.tmp`
  try {
    const archive = await download(release)
    if (createHash('sha256').update(archive).digest('hex') !== sha256) throw new Error('uv archive SHA-256 mismatch; nothing extracted or installed.')
    const zip = join(scratch, 'uv.zip'), expanded = join(scratch, 'expanded')
    await writeFile(zip, archive)
    const quote = value => `'${value.replaceAll("'", "''")}'`
    const extraction = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${quote(zip)}, ${quote(expanded)})`], { encoding: 'utf8', windowsHide: true })
    if (extraction.status !== 0) throw new Error(`ZIP extraction failed: ${extraction.stderr || extraction.error}`)
    const executable = join(expanded, 'uv.exe')
    if (!existsSync(executable)) throw new Error('Official archive is missing uv.exe')
    const identity = spawnSync(executable, ['--version'], { encoding: 'utf8', windowsHide: true })
    if (identity.status !== 0 || !identity.stdout.startsWith(`uv ${version} `)) throw new Error('Unexpected uv executable version')
    // Official source at the matching release tag; ship both dual-license alternatives.
    for (const license of ['LICENSE-MIT', 'LICENSE-APACHE']) {
      await writeFile(join(tools, license), await download(`https://raw.githubusercontent.com/astral-sh/uv/${version}/${license}`))
    }
    await copyFile(executable, stagedUv)
    await rename(stagedUv, uvExe)
    await writeFile(provenanceFile, JSON.stringify({ version, release, sha256, licenses: ['LICENSE-MIT', 'LICENSE-APACHE'] }, null, 2))
    console.log(`Installed ${identity.stdout.trim()} at ${uvExe}`)
  } finally {
    await unlink(stagedUv).catch(() => {})
    await rm(scratch, { recursive: true, force: true }).catch(() => {})
  }
}

try {
  await run()
} catch (error) {
  if (soft) {
    console.warn(`[runtime:bootstrap] Skipped automatic uv pre-fetch (${error instanceof Error ? error.message : String(error)}); RimeOptics will bootstrap uv on demand during environment setup.`)
  } else {
    throw error
  }
}
