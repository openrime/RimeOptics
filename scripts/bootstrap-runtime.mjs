import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile, copyFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const version = '0.14.0'
const sha256 = '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f'
const release = `https://github.com/astral-sh/uv/releases/download/${version}/uv-x86_64-pc-windows-msvc.zip`
async function download(url) {
  if (!url.startsWith('https://')) throw new Error('HTTPS required')
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) })
  if (!response.ok || !response.url.startsWith('https://')) throw new Error(`Download failed: ${url} (${response.status})`)
  return Buffer.from(await response.arrayBuffer())
}
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Bootstrap supports Windows x64 only.')
const tools = join(root, 'resources', 'tools')
await mkdir(tools, { recursive: true })
// Retain download evidence in ignored project-local scratch space, never the supplied fixture.
const scratchRoot = join(root, '.thinkrail', 'context', '_runtime-bootstrap')
await mkdir(scratchRoot, { recursive: true })
const scratch = await mkdtemp(join(scratchRoot, 'download-'))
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
await copyFile(executable, join(tools, 'uv.exe'))
await writeFile(join(tools, 'provenance.json'), JSON.stringify({ version, release, sha256, licenses: ['LICENSE-MIT', 'LICENSE-APACHE'] }, null, 2))
console.log(`Installed ${identity.stdout.trim()} at ${join(tools, 'uv.exe')}`)
