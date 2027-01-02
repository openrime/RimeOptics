#!/usr/bin/env node
// Packages a self-contained Full-Offline optical runtime bundle into resources/offline-runtime/
// containing managed CPython 3.12, hash-verified wheelhouse, requirements.lock, and official optical catalog
// so air-gapped Windows installations can hydrate .runtime with zero network calls.

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const args = new Set(process.argv.slice(2))
const dryRun = args.has('--dry-run')
const noCatalogSync = args.has('--no-catalog-sync') || process.env.RIMEOPTICS_NO_CATALOG_SYNC === '1'
const cwd = process.cwd()
const devRuntime = process.env.RIMEOPTICS_DEV_RUNTIME
  ? resolve(process.env.RIMEOPTICS_DEV_RUNTIME)
  : resolve(cwd, '.runtime')
const outDir = process.env.RIMEOPTICS_OFFLINE_OUT
  ? resolve(process.env.RIMEOPTICS_OFFLINE_OUT)
  : resolve(cwd, 'resources', 'offline-runtime')
const lockPath = process.env.RIMEOPTICS_LOCK_PATH
  ? resolve(process.env.RIMEOPTICS_LOCK_PATH)
  : resolve(cwd, 'resources', 'runtime', 'requirements.lock')

function locateUvExecutable() {
  const candidates = [
    process.env.RIMEOPTICS_UV_EXE ? resolve(process.env.RIMEOPTICS_UV_EXE) : null,
    resolve(cwd, 'resources', 'tools', process.platform === 'win32' ? 'uv.exe' : 'uv'),
    resolve(cwd, '.thinkrail', 'context', '_tools', 'uv-bin', process.platform === 'win32' ? 'uv.exe' : 'uv'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function buildIsolatedUvEnv(runtimeRoot) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(OS_OPTICS_|OPENSCI_|PYTHON|UV_|PIP_|VIRTUAL_ENV$|CONDA_PREFIX$|__PYVENV_LAUNCHER__$)/i.test(key),
    ),
  )
  return {
    ...env,
    OPENSCI_CATALOG_DIR: join(runtimeRoot, 'catalog'),
    OPENSCI_CATALOG_CHECK_INTERVAL: '0',
    PYTHONUTF8: '1',
    UV_PYTHON_INSTALL_DIR: join(runtimeRoot, 'python'),
    UV_CACHE_DIR: join(runtimeRoot, 'cache'),
    UV_PYTHON_BIN_DIR: join(runtimeRoot, 'bin'),
    UV_NO_CONFIG: '1',
  }
}

async function hasNonEmptyCatalogReleases(runtimeRoot) {
  const releasesDir = join(runtimeRoot, 'catalog', 'releases')
  if (!existsSync(releasesDir)) return false
  try {
    const entries = await readdir(releasesDir)
    return entries.length > 0
  } catch {
    return false
  }
}

function probeCatalogAvailable(pythonExe, runtimeRoot) {
  const probe = spawnSync(
    pythonExe,
    ['-I', '-m', 'os_optics.cli', 'catalog', 'status'],
    { encoding: 'utf8', env: buildIsolatedUvEnv(runtimeRoot) },
  )
  if (probe.status !== 0) {
    return { available: false, detail: (probe.stderr || probe.stdout || `exit ${probe.status ?? 'null'}`).trim() }
  }
  try {
    const parsed = JSON.parse(probe.stdout)
    return { available: Boolean(parsed?.available), detail: probe.stdout.trim() }
  } catch {
    return { available: false, detail: (probe.stdout || probe.stderr || 'invalid JSON').trim() }
  }
}

async function prepareAndVerifyCatalog(pythonExe, runtimeRoot) {
  let releasesReady = await hasNonEmptyCatalogReleases(runtimeRoot)
  let status = probeCatalogAvailable(pythonExe, runtimeRoot)
  if (releasesReady && status.available) {
    return
  }

  if (!dryRun && !noCatalogSync) {
    process.stdout.write(`Official catalog missing or incomplete in ${join(runtimeRoot, 'catalog')}; running "os_optics catalog sync" before bundling...\n`)
    const sync = spawnSync(
      pythonExe,
      ['-I', '-m', 'os_optics.cli', 'catalog', 'sync'],
      { encoding: 'utf8', env: buildIsolatedUvEnv(runtimeRoot), stdio: 'inherit' },
    )
    if (sync.status !== 0) {
      throw new Error(
        `Failed to prepare official optical catalog via "os_optics catalog sync" (exit ${sync.status ?? 'null'}). Full-Offline bundles require a verified seed catalog and cannot be published with hasCatalog: false.`,
      )
    }
    releasesReady = await hasNonEmptyCatalogReleases(runtimeRoot)
    status = probeCatalogAvailable(pythonExe, runtimeRoot)
  }

  if (!releasesReady || !status.available) {
    const reason = !releasesReady
      ? `catalog releases directory is missing or empty at ${join(runtimeRoot, 'catalog', 'releases')}`
      : `os_optics catalog status reported unavailable (${status.detail || 'available=false'})`
    throw new Error(
      `Refusing to publish Full-Offline runtime bundle without a verified official catalog: ${reason}. Run "os_optics catalog sync" (or allow build-time catalog sync without --no-catalog-sync) before bundling.`,
    )
  }
}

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

async function downloadHashVerifiedWheels(uvExe, runtimeRoot, targetWheelhouse, lockFile) {
  const uvEnv = buildIsolatedUvEnv(runtimeRoot)
  const stageDir = await mkdtemp(join(tmpdir(), 'rimeoptics-wheelhouse-dl-'))
  const downloaderVenv = join(stageDir, 'venv')
  const downloaderPython = join(
    downloaderVenv,
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  )
  try {
    // Engine.setup creates .runtime/venv without --seed (so pip is intentionally absent from .runtime).
    // Provision a throwaway seeded downloader venv via the bundled uv binary using the same managed CPython 3.12.
    const createVenv = spawnSync(
      uvExe,
      ['--no-config', 'venv', '--seed', '--python', '3.12', '--managed-python', downloaderVenv],
      { encoding: 'utf8', env: uvEnv, stdio: 'inherit' },
    )
    if (createVenv.status !== 0) {
      throw new Error(
        `Failed to provision temporary seeded downloader venv via ${uvExe} (exit ${createVenv.status ?? 'null'}).`,
      )
    }
    const verifyPip = spawnSync(downloaderPython, ['-I', '-m', 'pip', '--version'], {
      encoding: 'utf8',
      env: uvEnv,
    })
    if (verifyPip.status !== 0) {
      throw new Error(
        `Temporary seeded venv did not provide pip: ${verifyPip.stderr || verifyPip.stdout || `exit ${verifyPip.status}`}`,
      )
    }
    const indexArgs = process.env.RIMEOPTICS_WHEEL_FIND_LINKS
      ? ['--no-index', '--find-links', resolve(process.env.RIMEOPTICS_WHEEL_FIND_LINKS)]
      : ['--index-url', 'https://pypi.org/simple']
    const pipDownload = spawnSync(
      downloaderPython,
      [
        '-I',
        '-m',
        'pip',
        'download',
        '--only-binary=:all:',
        '--require-hashes',
        ...indexArgs,
        '--dest',
        targetWheelhouse,
        '-r',
        lockFile,
      ],
      { encoding: 'utf8', env: uvEnv, stdio: 'inherit' },
    )
    if (pipDownload.status !== 0) {
      throw new Error(
        `Offline wheelhouse download failed (exit ${pipDownload.status ?? 'null'}); check lockfile hashes and network/find-links access on the build host.`,
      )
    }
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function main() {
  const pythonExe = join(devRuntime, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  if (!existsSync(pythonExe)) {
    throw new Error(`Prepared .runtime Python not found at ${pythonExe}. Run "npm run runtime:bootstrap" first.`)
  }
  if (!existsSync(lockPath)) {
    throw new Error(`Missing ${lockPath}.`)
  }
  const uvExe = locateUvExecutable()
  if (!uvExe) {
    throw new Error('Bundled uv executable not found in resources/tools/. Run "npm run runtime:bootstrap" first.')
  }
  const meta = readInstalledVersions(pythonExe)
  const hasManagedPython = existsSync(join(devRuntime, 'python'))
  await prepareAndVerifyCatalog(pythonExe, devRuntime)
  const hasCatalog = true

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
    process.stdout.write(`${JSON.stringify({ dryRun: true, devRuntime, outDir, uvExe, manifest }, null, 2)}\n`)
    return
  }

  await rm(outDir, { recursive: true, force: true })
  await mkdir(join(outDir, 'wheelhouse'), { recursive: true })
  await cp(lockPath, join(outDir, 'requirements.lock'))

  if (hasManagedPython) {
    await cp(join(devRuntime, 'python'), join(outDir, 'python'), { recursive: true })
  }
  await cp(join(devRuntime, 'catalog'), join(outDir, 'catalog'), { recursive: true })
  if (!(await hasNonEmptyCatalogReleases(outDir))) {
    throw new Error(`Bundled catalog verification failed: ${join(outDir, 'catalog', 'releases')} is missing or empty.`)
  }

  await downloadHashVerifiedWheels(uvExe, devRuntime, join(outDir, 'wheelhouse'), lockPath)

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
