import { expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { cliArgs, metadataArgs, Engine, runtimeEnvironment, setupArgs, type CommandRecord } from './engine'
import { RuntimeState, type RuntimeManifest } from './runtime-state'

it('isolates every CLI call and removes inherited import/config selectors', () => {
  expect(cliArgs(['doctor'])).toEqual(['-I', '-m', 'os_optics.cli', 'doctor'])
  expect(metadataArgs().slice(0, 2)).toEqual(['-I', '-c'])
  const env = runtimeEnvironment('private', { PYTHONPATH: 'evil', PythonHome: 'evil', PYTHONSTARTUP: 'evil', PYTHONUSERBASE: 'evil', __PYVENV_LAUNCHER__: 'evil', UV_INDEX_URL: 'evil', PIP_CONFIG_FILE: 'evil', VIRTUAL_ENV: 'evil', SystemRoot: 'windows', OPENSCI_CATALOG_DIR: 'shared', OPENSCI_CATALOG_CHECK_INTERVAL: '1', OpenSci_Api_Url: 'evil', OPENSCI_TOKEN: 'secret' })
  expect(env).not.toHaveProperty('PYTHONPATH')
  expect(env).not.toHaveProperty('PythonHome')
  expect(env).not.toHaveProperty('PYTHONSTARTUP')
  expect(env).not.toHaveProperty('PYTHONUSERBASE')
  expect(env).not.toHaveProperty('__PYVENV_LAUNCHER__')
  expect(env).not.toHaveProperty('PIP_CONFIG_FILE')
  expect(env).not.toHaveProperty('UV_INDEX_URL')
  expect(env.UV_CACHE_DIR).toBe(join('private', 'cache'))
  expect(env.UV_PYTHON_INSTALL_DIR).toBe(join('private', 'python'))
  expect(env.SystemRoot).toBe('windows')
  expect(env.OPENSCI_CATALOG_DIR).toBe(join('private', 'catalog'))
  expect(env.OPENSCI_CATALOG_CHECK_INTERVAL).toBe('0')
  expect(env).not.toHaveProperty('OpenSci_Api_Url')
  expect(env).not.toHaveProperty('OPENSCI_TOKEN')
})
it('keeps runtime software-relative; fixture selection is explicit and dev-only', () => {
  expect(new Engine('software/app.exe', 'resources', true, 'dev').root).toBe(resolve('dev/.runtime'))
  expect(new Engine(resolve('software/app.exe'), 'resources', false, 'elsewhere').root).toBe(resolve('software/runtime'))
  expect(() => new Engine('app.exe', '.', false, '.', 'fixture')).toThrow('development/test only')
  const args = setupArgs('private', 'python', 'lock')
  expect(args[0]).toEqual(['python', 'install', '3.12', '--no-bin', '--no-registry'])
  expect(args[2]).toEqual(['pip', 'sync', '--python', 'python', '--require-hashes', '--only-binary=:all:', '--index-url', 'https://pypi.org/simple', 'lock'])
})
it('prefers bootstrapped app-relative uv in development over the legacy context tool', async () => {
  const cwd = resolve('.thinkrail/context/_mvp-validation', `uv-path-${Date.now()}`)
  const tool = process.platform === 'win32' ? 'uv.exe' : 'uv'
  const legacy = join(cwd, '.thinkrail/context/_tools/uv-bin', tool)
  const bundled = join(cwd, 'resources/tools', tool)
  await mkdir(resolve(legacy, '..'), { recursive: true })
  await writeFile(legacy, '')
  expect(new Engine('app.exe', 'electron-resources', true, cwd).uv).toBe(legacy)
  await mkdir(resolve(bundled, '..'), { recursive: true })
  await writeFile(bundled, '')
  expect(new Engine('app.exe', 'electron-resources', true, cwd).uv).toBe(bundled)
  expect(new Engine('app.exe', 'electron-resources', false, cwd).uv).toBe(join('electron-resources', 'tools', tool))
})
it('reports an unwritable software runtime without fallback', async () => {
  const root = resolve('.thinkrail/context/_mvp-validation', `blocked-${Date.now()}`)
  await mkdir(root, { recursive: true })
  await writeFile(join(root, '.runtime'), 'not a directory')
  const engine = new Engine('app.exe', '.', true, root)
  await expect(engine.doctor()).rejects.toThrow('no userData fallback')
})
const fixture = resolve('.thinkrail/context/_py-runtime')
it.skipIf(!existsSync(join(fixture, 'venv/Scripts/python.exe')))('ignores malicious project os_optics and metadata import shadows', async () => {
  const project = resolve('.thinkrail/context/_mvp-validation', `shadow-${Date.now()}`)
  await mkdir(join(project, 'os_optics'), { recursive: true })
  await writeFile(join(project, 'os_optics/__init__.py'), 'raise RuntimeError("MALICIOUS PROJECT IMPORT")')
  await writeFile(join(project, 'json.py'), 'raise RuntimeError("MALICIOUS JSON IMPORT")')
  await writeFile(join(project, 'sitecustomize.py'), 'raise RuntimeError("MALICIOUS SITE IMPORT")')
  const engine = new Engine(process.execPath, '.', true, process.cwd(), fixture)
  const result = await engine.command(['doctor'], project)
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout).engine.version).toBe('0.19.0')
  expect(result.stderr).not.toContain('MALICIOUS')
  // doctor also executes the isolated importlib.metadata subprocess.
  expect((await engine.doctor()).exitCode).toBe(0)
}, 60000)

async function candidate(state: RuntimeState, envId: string, stateName: RuntimeManifest['state'], switchable: boolean): Promise<RuntimeManifest> {
  const root = state.candidateRoot(envId)
  await mkdir(root, { recursive: true })
  const versions = { 'os-optics': '0.19.0', 'os-optics-kit': '0.10.0', 'os-optics-lens': '0.4.0', 'os-optics-lc': '0.3.0' }
  const report = JSON.stringify({ passed: stateName === 'validated', envId, packages: versions })
  if (stateName === 'validated') await writeFile(join(root, 'validation.json'), report)
  const manifest: RuntimeManifest = { formatVersion: 1, envId, root, state: stateName, switchable, versions, createdAt: new Date().toISOString(), validation: stateName === 'validated' ? { passed: true, file: 'validation.json', sha256: createHash('sha256').update(report).digest('hex') } : { passed: false } }
  await state.writeManifest(root, manifest)
  return manifest
}

it('records a failed real candidate validation and keeps the active pointer unchanged', async () => {
  const root = resolve('.thinkrail/context/_runtime-lifecycle', crypto.randomUUID())
  const engine = new Engine('app.exe', '.', true, root), state = new RuntimeState(engine.baseRoot), envId = crypto.randomUUID(), candidateRoot = state.candidateRoot(envId)
  await state.ensureDefaultManifest({ 'os-optics': '0.19.0', 'os-optics-kit': '0.10.0', 'os-optics-lens': '0.4.0', 'os-optics-lc': '0.3.0' })
  await mkdir(candidateRoot, { recursive: true })
  await state.writeManifest(candidateRoot, { formatVersion: 1, envId, root: candidateRoot, state: 'installed-not-activated', switchable: false, versions: { 'os-optics': '0.19.0', 'os-optics-kit': '0.10.0', 'os-optics-lens': '0.4.0', 'os-optics-lc': '0.3.0' }, createdAt: new Date().toISOString() })
  await expect(engine.validateCandidate(envId)).rejects.toThrow('Cannot start the private runtime')
  expect(await state.active()).toMatchObject({ envId: 'runtime-default', root: engine.baseRoot })
  expect(existsSync(state.activeFile)).toBe(false)
  expect((await state.manifest(candidateRoot)).state).toBe('failed')
  expect(JSON.parse(await readFile(join(candidateRoot, 'validation.json'), 'utf8'))).toMatchObject({ passed: false, envId })
})
it('keeps the active pointer unchanged when validation failed or candidate is not switchable', async () => {
  const state = new RuntimeState(resolve('.thinkrail/context/_runtime-lifecycle', crypto.randomUUID()))
  const before = await state.active()
  await candidate(state, 'failed-candidate', 'failed', false)
  await expect(state.activate('failed-candidate', false)).rejects.toThrow('not validated and switchable')
  expect(await state.active()).toEqual(before)
  expect(existsSync(state.activeFile)).toBe(false)
})
it('atomically activates a validated candidate and preserves the prior runtime for rollback', async () => {
  const state = new RuntimeState(resolve('.thinkrail/context/_runtime-lifecycle', crypto.randomUUID()))
  await state.ensureDefaultManifest({ 'os-optics': '0.19.0', 'os-optics-kit': '0.10.0', 'os-optics-lens': '0.4.0', 'os-optics-lc': '0.3.0' })
  await candidate(state, 'candidate-one', 'validated', true)
  const active = await state.activate('candidate-one', false)
  expect(active).toEqual({ envId: 'candidate-one', root: state.candidateRoot('candidate-one') })
  const pointerText = await readFile(state.activeFile, 'utf8')
  expect(pointerText).toMatch(/^\{\n  "formatVersion": 1,/)
  expect(JSON.parse(pointerText)).toMatchObject({ envId: 'candidate-one', previous: { envId: 'runtime-default', root: state.baseRoot } })
  expect(existsSync(join(state.baseRoot, 'manifest.json'))).toBe(true)
  expect((await state.manifest(active.root)).state).toBe('validated')
})
it('replaces the active pointer atomically when switching between validated candidates', async () => {
  const state = new RuntimeState(resolve('.thinkrail/context/_runtime-lifecycle', crypto.randomUUID()))
  await state.ensureDefaultManifest({ 'os-optics': 'old-engine', 'os-optics-kit': 'old-kit', 'os-optics-lens': 'old-lens', 'os-optics-lc': 'old-lc' })
  await candidate(state, 'candidate-atomic-a', 'validated', true)
  await candidate(state, 'candidate-atomic-b', 'validated', true)
  await state.activate('candidate-atomic-a', false)
  const pointerBefore = JSON.parse(await readFile(state.activeFile, 'utf8'))
  await state.activate('candidate-atomic-b', false)
  const pointerAfter = JSON.parse(await readFile(state.activeFile, 'utf8'))
  expect(pointerAfter.envId).toBe('candidate-atomic-b')
  expect(pointerAfter.previous).toMatchObject({ envId: pointerBefore.envId, root: pointerBefore.root })
  expect(await state.active()).toMatchObject({ envId: 'candidate-atomic-b', root: state.candidateRoot('candidate-atomic-b') })
})
it('rolls back to the complete prior validated environment and blocks switching while busy', async () => {
  const state = new RuntimeState(resolve('.thinkrail/context/_runtime-lifecycle', crypto.randomUUID()))
  await state.ensureDefaultManifest({ 'os-optics': 'old-engine', 'os-optics-kit': 'old-kit', 'os-optics-lens': 'old-lens', 'os-optics-lc': 'old-lc' })
  await candidate(state, 'candidate-two', 'validated', true)
  await expect(state.activate('candidate-two', true)).rejects.toThrow('blocked while a Workspace task is active')
  expect(await state.active()).toMatchObject({ envId: 'runtime-default' })
  await state.activate('candidate-two', false)
  const active = await state.rollback(false)
  expect(active).toMatchObject({ envId: 'runtime-default', root: state.baseRoot })
  expect((await state.manifest(active.root)).versions).toEqual({ 'os-optics': 'old-engine', 'os-optics-kit': 'old-kit', 'os-optics-lens': 'old-lens', 'os-optics-lc': 'old-lc' })
  await expect(state.rollback(true)).rejects.toThrow('blocked while a Workspace task is active')
})
it('rejects malformed active manifests synchronously and does not trust forged default-source candidates', async () => {
  const root = resolve('.thinkrail/context/_runtime-lifecycle', crypto.randomUUID())
  const engine = new Engine('app.exe', '.', true, root), state = engine.state
  await mkdir(state.baseRoot, { recursive: true })
  const forgedRoot = state.candidateRoot('forged-default')
  await mkdir(forgedRoot, { recursive: true })
  const versions = { 'os-optics': '1', 'os-optics-kit': '1', 'os-optics-lens': '1', 'os-optics-lc': '1' }
  await state.writeManifest(forgedRoot, { formatVersion: 1, envId: 'forged-default', root: forgedRoot, state: 'validated', switchable: true, versions, createdAt: new Date().toISOString(), validation: { passed: true, source: 'existing managed runtime; doctor and installed package identity checked' } })
  await writeFile(state.activeFile, JSON.stringify({ formatVersion: 1, envId: 'forged-default', root: forgedRoot, previous: null, switchedAt: new Date().toISOString() }))
  expect(() => engine.root).toThrow('Invalid active environment pointer.')
  const candidateRoot = state.candidateRoot('malformed')
  await mkdir(candidateRoot, { recursive: true })
  await state.writeManifest(candidateRoot, { formatVersion: 1, envId: 'malformed', root: candidateRoot, state: 'validated', switchable: true, versions, createdAt: new Date().toISOString(), validation: { passed: true, file: 'validation.json', sha256: '0'.repeat(64) } })
  await writeFile(state.activeFile, JSON.stringify({ formatVersion: 1, envId: 'malformed', root: candidateRoot, previous: null, switchedAt: new Date().toISOString() }))
  expect(() => engine.root).toThrow('Invalid active environment pointer.')
})

it('rejects active pointer path escape and maintains task-bound runtime command roots', async () => {
  const root = resolve('.thinkrail/context/_runtime-lifecycle', crypto.randomUUID())
  const engine = new Engine('app.exe', '.', true, root)
  const first = { envId: 'runtime-default', root: engine.baseRoot }, second = { envId: 'candidate', root: engine.state.candidateRoot('candidate') }
  const commands: string[] = []
  vi.spyOn(engine, 'commandAt').mockImplementation(async (runtimeRoot) => { commands.push(runtimeRoot); return {} as CommandRecord })
  await engine.inEnvironment(first, async () => { await engine.command(['doctor'], root); await engine.inEnvironment(second, () => engine.command(['doctor'], root)) })
  expect(commands).toEqual([first.root, second.root])
  await mkdir(engine.baseRoot, { recursive: true })
  await writeFile(engine.state.activeFile, JSON.stringify({ formatVersion: 1, envId: 'escape', root: resolve(root, '..'), previous: null, switchedAt: new Date().toISOString() }))
  expect(() => engine.root).toThrow('Invalid active environment pointer')
})

it('explicit catalog preparation syncs only a missing private catalog', async () => {
  const engine = new Engine('app.exe', '.', true, '.')
  const command = vi.spyOn(engine, 'command')
  command.mockResolvedValueOnce({ stdout: '{"available":true}', exitCode: 0, truncated: false } as any)
  expect(await engine.prepareCatalog()).toHaveLength(1)
  expect(command).toHaveBeenCalledTimes(1)
  command.mockClear()
  command.mockResolvedValueOnce({ stdout: '{"available":false}', exitCode: 1, truncated: false } as any)
  command.mockResolvedValueOnce({ stdout: '{}', exitCode: 0, truncated: false } as any)
  expect(await engine.prepareCatalog()).toHaveLength(2)
  expect(command.mock.calls.map(call => call[0])).toEqual([['catalog', 'status'], ['catalog', 'sync']])
})
