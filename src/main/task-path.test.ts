import { expect, it } from 'vitest'
import { mkdir, readdir, rename, symlink } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { assertSafeTaskWrite, createTaskDirectory } from './task-path'
const root = (name: string) => resolve('.thinkrail/context/_mvp-validation', `${name}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
it('creates a contained real task directory and rechecks before writes', async () => {
  const project = root('safe')
  await mkdir(project, { recursive: true })
  const task = await createTaskDirectory(project, 'task')
  await expect(assertSafeTaskWrite(project, join(task, 'input.json'))).resolves.toBeUndefined()
  await expect(assertSafeTaskWrite(project, join(project, 'outside.json'))).rejects.toThrow('Unsafe task path')
})
it.skipIf(process.platform !== 'win32')('rejects Windows junction ancestors and substitutions before writing', async () => {
  const project = root('junction'), outside = root('outside')
  await mkdir(project, { recursive: true }); await mkdir(outside, { recursive: true })
  await symlink(outside, join(project, '.rimeoptics'), 'junction')
  await expect(createTaskDirectory(project, 'task')).rejects.toThrow('Unsafe task path')
  expect(await readdir(outside)).toEqual([])
  const clean = root('substitution')
  await mkdir(clean, { recursive: true })
  const task = await createTaskDirectory(clean, 'task')
  await rename(join(clean, '.rimeoptics/tasks'), join(clean, '.rimeoptics/original-tasks'))
  await symlink(outside, join(clean, '.rimeoptics/tasks'), 'junction')
  await expect(assertSafeTaskWrite(clean, join(task, 'input.json'))).rejects.toThrow('Unsafe task path')
  expect(await readdir(outside)).toEqual([])
})
