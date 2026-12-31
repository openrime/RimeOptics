import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Engine } from '../src/main/engine'
import { ProjectStore } from '../src/main/project-store'
import { Workspace } from '../src/main/workspace'

async function main() {
  const cwd = resolve(import.meta.dirname, '..')
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Fresh validation supports Windows x64 only.')
  // Deliberately do not honor RIMEOPTICS_DEV_RUNTIME or alter the supplied context fixture.
  const engine = new Engine(process.execPath, join(cwd, 'resources'), true, cwd)
  if (existsSync(engine.root)) throw new Error(`Fresh validation requires an absent ${engine.root}. Move the existing runtime aside explicitly; this script never deletes it.`)
  assert.equal(engine.uv, join(cwd, 'resources', 'tools', 'uv.exe'), 'Run npm run runtime:bootstrap first (context tool fallback is not fresh acceptance).')
  assert.ok(existsSync(engine.uv), 'Run npm run runtime:bootstrap first.')
  const artifacts = join(cwd, '.thinkrail', 'context', '_fresh-runtime-validation', new Date().toISOString().replaceAll(/[:.]/g, '-'))
  await mkdir(artifacts, { recursive: true })
  const save = (name: string, value: unknown) => writeFile(join(artifacts, name), JSON.stringify(value, null, 2))
  try {
    await save('setup.json', await engine.setup(text => process.stderr.write(text)))
    await save('doctor.json', await engine.doctor())
    const workspace = new Workspace(new ProjectStore(), engine)
    await workspace.create(join(artifacts, '中文 beam expander.json'))
    const report = await workspace.run(text => process.stderr.write(text))
    await save('run.json', report)
    assert.ok([0, 1, 2, 3].includes(report.command.exitCode!), 'Engine run must complete with a documented requirements status')
    assert.ok(!report.command.truncated)
    for (const name of ['manifest.json', 'optical_scene.glb']) assert.ok(report.artifacts.some(artifact => artifact.path === name), `Missing ${name}`)
    await save('validation.json', { passed: true, runtime: engine.root, uv: engine.uv, artifacts, exitCode: report.command.exitCode })
    console.log(`Fresh runtime validation passed: ${artifacts}`)
  } catch (error) {
    await save('validation.json', { passed: false, error: String(error), runtime: engine.root })
    console.error(`Validation evidence: ${artifacts}`)
    throw error
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
