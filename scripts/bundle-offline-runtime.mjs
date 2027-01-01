#!/usr/bin/env node
// Packages a self-contained Full-Offline optical runtime bundle into resources/offline-runtime/
// containing managed CPython 3.12, hash-verified wheelhouse, requirements.lock, and official optical catalog
// so air-gapped Windows installations can hydrate .runtime with zero network calls.

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const args = new Set(process.argv.slice(2))
const dryRun = args.has('--dry-run')
const cwd = process.cwd()
const devRuntime = process.env.RIMEOPTICS_DEV_RUNTIME
  ? resolve(process.env.RIMEOPTICS_DEV_RUNTIME)
  : resolve(cwd, '.runtime')
const outDir = resolve(cwd, 'resources', 'offline-runtime')
const lockPath = resolve(cwd, 'resources', 'runtime', 'requirements.lock')
const uvExe = existsSync(resolve(cwd, 'resources', 'tools', 'uv.exe'))
  ? resolve(cwd, 'resources', 'tools', 'uv.exe')
  : resolve(cwd, '.thinkrail', 'context', '_tools', 'uv-bin', 'uv.exe')

function readInstalledVersions(pythonExe) {
  const probe = spawnSync(
    pythonExe,
    [
      '-I',
      '-c',
      'import importlib.metadata as m, json, platform; out={p:m.version(p) for p in ["os-optics","os-optics-kit","os-optics-lens"]}; ' +
        'exec("try:\\n out[\\"os-optics-lc\\"]=m.version(\\"os-optics-lc\\")\\nexcept Exception:\\n pass"); ' +
        'print(json.dumps({"pythonVersion": platform.python_version(), "packages": out}))',
    ],
    { encoding: 'utf8' },
  )
  if (probe.status !== 0) {
    throw new Error(`Unable to inspect active .runtime Python packages: ${probe.stderr || probe.stdout}`)
  }
  return JSON.parse(probe.stdout)
}

async function main() {
  const pythonExe = join(devRuntime, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  if (!existsSync(pythonExe)) {
    throw new Error(`Prepared .runtime Python not found at ${pythonExe}. Run "npm run runtime:bootstrap" first.`)
  }
  if (!existsSync(lockPath)) {
    throw new Error(`Missing ${lockPath}.`)
  }
  const meta = readInstalledVersions(pythonExe)
  const hasManagedPython = existsSync(join(devRuntime, 'python'))
  const hasCatalog = existsSync(join(devRuntime, 'catalog', 'releases'))

  const manifest = {
    schema: 'rimeoptics.offline_runtime_bundle',
    schemaVersion: 1,
    pythonVersion: meta.pythonVersion,
    packages: meta.packages,
    hasWheelhouse: true,
    hasManagedPython,
    hasCatalog,
    createdAt: new Date().toISOString(),
  }

  if (dryRun) {
    process.stdout.write(`${JSON.stringify({ dryRun: true, devRuntime, outDir, manifest }, null, 2)}\n`)
    return
  }

  await rm(outDir, { recursive: true, force: true })
  await mkdir(join(outDir, 'wheelhouse'), { recursive: true })
  await cp(lockPath, join(outDir, 'requirements.lock'))

  if (hasManagedPython) {
    await cp(join(devRuntime, 'python'), join(outDir, 'python'), { recursive: true })
  }
  if (hasCatalog) {
    await cp(join(devRuntime, 'catalog'), join(outDir, 'catalog'), { recursive: true })
  }

  // Export binary wheels from lockfile using pip/uv into wheelhouse
  const pipDownload = spawnSync(
    pythonExe,
    ['-I', '-m', 'pip', 'download', '--only-binary=:all:', '--dest', join(outDir, 'wheelhouse'), '-r', lockPath],
    { encoding: 'utf8', stdio: 'inherit' },
  )
  if (pipDownload.status !== 0) {
    // Fallback to uv export/cache or report actionable error
    throw new Error(`Offline wheelhouse download failed (exit ${pipDownload.status}); ensure pip or network access is available on the build host.`)
  }

  const wheels = (await readdir(join(outDir, 'wheelhouse'))).filter(f => f.endsWith('.whl'))
  if (wheels.length === 0) {
    throw new Error('Wheelhouse directory contains zero .whl artifacts.')
  }

  await writeFile(join(outDir, 'offline-bundle-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  process.stdout.write(`Bundled ${wheels.length} wheels + CPython ${meta.pythonVersion} into ${outDir} (uv=${uvExe})\n`)
}

main().catch(err => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
