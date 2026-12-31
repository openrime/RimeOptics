import { expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Engine } from './engine'
import { ProjectStore } from './project-store'
import { Workspace } from './workspace'
const cwd = process.cwd()
const available = existsSync(join(cwd, '.thinkrail/context/_py-runtime/venv/Scripts/python.exe'))
it.skipIf(!available)('real pinned Engine creates, preserves unknown fields, updates reversibly and runs', async () => {
  const root = join(cwd, '.thinkrail/context/_mvp-validation', `run-${Date.now()}`)
  await mkdir(root, { recursive: true })
  const store = new ProjectStore(), engine = new Engine(process.execPath, root, true, cwd, join(cwd, '.thinkrail/context/_py-runtime')), workspace = new Workspace(store, engine)
  const path = join(root, '中文 project.json')
  await workspace.create(path)
  const native = await readFile(path, 'utf8')
  await writeFile(path, native.replace('"materials": []', '"materials": [], "future": {"nested": [true, "keep"], "decimal": 1.23456789012345}'))
  await store.load(path)
  const unknown = store.snapshot().text
  await expect(workspace.edit({ instanceId: 'L2', position: [153, 0, 0] })).rejects.toThrow('Native check refused')
  expect(await readFile(path, 'utf8')).toBe(unknown)
  const unknownCopy = join(root, 'unknown-copy.json')
  await store.save(unknownCopy)
  expect(await readFile(unknownCopy, 'utf8')).toBe(unknown)
  await writeFile(path, native)
  await store.load(path)
  await workspace.edit({ instanceId: 'L2', position: [153, 0, 0] })
  const copy = join(root, 'copy.json')
  await store.save(copy)
  expect(await readFile(copy, 'utf8')).toBe(store.snapshot().text)
  const report = await workspace.run()
  expect([0, 1, 2, 3]).toContain(report.command.exitCode)
  expect(report.artifacts.some(a => a.path === 'optical_scene.glb')).toBe(true)
  expect(report.artifacts.some(a => a.path === 'manifest.json')).toBe(true)
  await writeFile(join(root, 'validation.json'), JSON.stringify(report, null, 2))
}, 180000)
