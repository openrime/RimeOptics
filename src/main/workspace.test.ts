import { expect, it, vi } from 'vitest'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Engine, type CommandRecord } from './engine'
import { ProjectStore } from './project-store'
import { Workspace } from './workspace'

async function fixture() {
  const root = resolve('.thinkrail/context/_mvp-validation', `create-${crypto.randomUUID()}`)
  await mkdir(root, { recursive: true })
  const a = join(root, 'A.json'), parent = join(root, 'B-parent'), b = join(parent, 'B.json')
  await mkdir(parent)
  await writeFile(a, '{ "keep": "A", "precise": 1.230000000000000001 }\r\n')
  const store = new ProjectStore()
  await store.load(a)
  const before = store.snapshot(), bytes = store.bytes()
  const engine = new Engine(process.execPath, '.', true, root)
  vi.spyOn(engine, 'doctor').mockResolvedValue({} as CommandRecord)
  vi.spyOn(engine, 'prepareCatalog').mockResolvedValue([])
  const command = vi.spyOn(engine, 'command').mockResolvedValue({ stdout: '{"native":"B"}', exitCode: 0, truncated: false } as CommandRecord)
  return { root, a, parent, b, store, before, bytes, command, workspace: new Workspace(store, engine) }
}
it('retains open A and creates no orphan B when B task setup fails', async () => {
  const f = await fixture()
  await writeFile(join(f.parent, '.rimeoptics'), 'regular file, not a task directory')
  await expect(f.workspace.create(f.b)).rejects.toThrow('Unsafe task path')
  expect(f.store.path).toBe(f.a)
  expect(f.store.snapshot()).toEqual(f.before)
  expect(f.store.bytes()).toEqual(f.bytes)
  expect(await readFile(f.a)).toEqual(f.bytes)
  expect(existsSync(f.b)).toBe(false)
})
it('commits B only after recording its own input and command, not A', async () => {
  const f = await fixture()
  await f.workspace.create(f.b)
  expect(f.store.path).toBe(f.b)
  expect(f.store.snapshot().text).toBe('{"native":"B"}')
  expect(f.store.snapshot().sessionId).not.toBe(f.before.sessionId)
  expect(await readFile(f.a)).toEqual(f.bytes)
  const tasks = join(f.parent, '.rimeoptics/tasks')
  const task = join(tasks, (await readdir(tasks))[0])
  expect(await readFile(join(task, 'input.json'), 'utf8')).toBe('{"native":"B"}')
  expect(JSON.parse(await readFile(join(task, 'commands.json'), 'utf8'))[0].stdout).toBe('{"native":"B"}')
})
it('refuses existing B without changing either project, polluting tasks or calling Engine', async () => {
  const f = await fixture()
  await writeFile(f.b, '{"existing":"B"}')
  await expect(f.workspace.create(f.b)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(f.store.path).toBe(f.a)
  expect(f.store.snapshot()).toEqual(f.before)
  expect(await readFile(f.b, 'utf8')).toBe('{"existing":"B"}')
  expect(existsSync(join(f.parent, '.rimeoptics'))).toBe(false)
  expect(f.command).not.toHaveBeenCalled()
})
it('supports all named Engine example templates and rejects unknown template identifiers', async () => {
  const f = await fixture()
  await f.workspace.create(f.b, 'relay_4f')
  expect(f.command).toHaveBeenCalledWith(['project', 'example', '--kind', 'relay_4f'], f.parent, undefined)
  expect(f.store.path).toBe(f.b)
  await expect(f.workspace.create(join(f.parent, 'bad.json'), 'unknown_template' as never)).rejects.toThrow('Invalid project template')
})
it('loads multi-configuration run science outputs and routes analysis to selected configuration directory', async () => {
  const f = await fixture()
  vi.spyOn(f.workspace.engine, 'inEnvironment').mockImplementation(async (_env, work) => work())
  f.command.mockImplementation(async (args: string[]) => {
    if (args[0] === 'project' && args[1] === 'run') {
      const outIdx = args.indexOf('--out-dir')
      const outDir = args[outIdx + 1]
      const wideDir = join(outDir, 'configurations', 'Wide')
      const teleDir = join(outDir, 'configurations', 'Tele')
      await mkdir(wideDir, { recursive: true })
      await mkdir(teleDir, { recursive: true })
      await writeFile(join(outDir, 'manifest.json'), JSON.stringify({
        configurations: [
          { configuration_id: 'Wide', directory: 'configurations/Wide' },
          { configuration_id: 'Tele', directory: 'configurations/Tele' },
        ],
      }))
      const scene = (label: string) => JSON.stringify({
        schema: 'opensci.optical_simulation_scene',
        schema_version: '3.0',
        elements: [{ element_id: label, pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } }],
        observation_planes: [{ observation_id: 'sensor', pose: { position_mm: [0, 0, 10], quaternion_wxyz: [1, 0, 0, 0] }, aperture: { shape: 'circle', radius_mm: 5 } }],
        beam_paths: [],
      })
      await writeFile(join(wideDir, 'optical_scene.json'), scene('L_WIDE'))
      await writeFile(join(wideDir, 'simulation_result.json'), '{"cfg":"Wide"}')
      await writeFile(join(wideDir, 'ray_data.json'), '{"rays":[]}')
      await writeFile(join(teleDir, 'optical_scene.json'), scene('L_TELE'))
      await writeFile(join(teleDir, 'simulation_result.json'), '{"cfg":"Tele"}')
      await writeFile(join(teleDir, 'ray_data.json'), '{"rays":[]}')
      return { executable: 'python', args, cwd: f.root, exitCode: 0, stdout: '{"status":"COMPLETED"}', stderr: '', truncated: false }
    }
    if (args[0] === 'results' && args[1] === 'describe') {
      return { executable: 'python', args, cwd: f.root, exitCode: 0, stdout: JSON.stringify({ directory: args[2] }), stderr: '', truncated: false }
    }
    return { executable: 'python', args, cwd: f.root, exitCode: 0, stdout: '{}', stderr: '', truncated: false }
  })
  const report = await f.workspace.run() as any
  expect(report.runConfigurations).toEqual(['Wide', 'Tele'])
  expect(report.activeConfiguration).toBe('Wide')
  expect(report.science['simulation_result.json']).toEqual({ cfg: 'Wide' })
  expect(report.configurationScience.Tele['simulation_result.json']).toEqual({ cfg: 'Tele' })
  const analyzed = await f.workspace.analyze({ taskId: report.taskId, kind: 'describe', configuration: 'Tele' }) as any
  expect(analyzed.error).toBeNull()
  expect(String(analyzed.data.directory)).toContain(join('configurations', 'Tele'))
})
it('validates generated bytes before creating B or committing its store', async () => {
  const f = await fixture()
  f.command.mockResolvedValue({ stdout: '{broken', exitCode: 0, truncated: false } as CommandRecord)
  await expect(f.workspace.create(f.b)).rejects.toThrow('not valid JSON')
  expect(f.store.path).toBe(f.a)
  expect(existsSync(f.b)).toBe(false)
})
it('rolls back newly created B when loading it fails, preserving A and its session', async () => {
  const f = await fixture()
  vi.spyOn(f.store, 'load').mockRejectedValueOnce(new Error('Injected B load failure'))
  await expect(f.workspace.create(f.b)).rejects.toThrow('Injected B load failure')
  expect(existsSync(f.b)).toBe(false)
  expect(f.store.path).toBe(f.a)
  expect(f.store.snapshot()).toEqual(f.before)
  expect(f.store.bytes()).toEqual(f.bytes)
  expect(await readFile(f.a)).toEqual(f.bytes)
})
it('pins every task snapshot to one active environment identity', async () => {
  const f = await fixture()
  const active = { envId: 'runtime-default', root: f.root }
  vi.spyOn(f.workspace.engine, 'activeEnvironment').mockResolvedValue(active)
  const task = await (f.workspace as any).task()
  const metadata = JSON.parse(await readFile(join(task.directory, 'metadata.json'), 'utf8'))
  expect(metadata.environmentId).toBe(active.envId)
  expect(metadata.environmentRoot).toBe(active.root)
})
it('creates a new session even when generated project bytes and basename match the active project', async () => {
  const f = await fixture()
  const path = join(f.parent, 'A.json')
  f.command.mockResolvedValue({ stdout: f.before.text, exitCode: 0, truncated: false } as CommandRecord)
  const created = await f.workspace.create(path)
  expect(created.name).toBe(f.before.name)
  expect(created.text).toBe(f.before.text)
  expect(created.sessionId).not.toBe(f.before.sessionId)
  expect(f.store.snapshot().sessionId).toBe(created.sessionId)
})
