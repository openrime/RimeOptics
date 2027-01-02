import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

const denied = () => new Error('Unsafe task path: symlinks/junctions or paths outside the project are not allowed.')
async function noLinks(path: string): Promise<void> {
  const parent = dirname(path)
  if (parent !== path) await noLinks(parent)
  const stat = await lstat(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw denied()
}
export type RimeopticsBucket = 'tasks' | 'design-tree' | 'deliverables'

export async function assertSafeRimeopticsSubdirectory(
  project: string,
  bucket: RimeopticsBucket,
  directory: string,
): Promise<void> {
  const base = resolve(project), target = resolve(directory)
  const expected = relative(join(base, '.rimeoptics', bucket), target)
  if (expected === '..' || expected.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(expected)) throw denied()
  await noLinks(target)
  const actualBase = await realpath(base), actual = await realpath(target)
  const inside = relative(join(actualBase, '.rimeoptics', bucket), actual)
  if (inside === '..' || inside.startsWith('..\\') || inside.startsWith('../') || isAbsolute(inside)) throw denied()
  // All ancestors were checked; require realpath to agree with the intended layout too.
  if (resolve(actual) !== resolve(join(actualBase, relative(base, target)))) throw denied()
}
export async function assertSafeTaskDirectory(project: string, directory: string): Promise<void> {
  return assertSafeRimeopticsSubdirectory(project, 'tasks', directory)
}
export async function createRimeopticsSubdirectory(
  project: string,
  bucket: RimeopticsBucket,
  id: string,
): Promise<string> {
  const base = resolve(project)
  await noLinks(base)
  let current = base
  for (const part of ['.rimeoptics', bucket, id]) {
    await noLinks(current)
    current = join(current, part)
    try { await mkdir(current) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
    await noLinks(current)
  }
  await assertSafeRimeopticsSubdirectory(base, bucket, current)
  return current
}
export async function createTaskDirectory(project: string, id: string): Promise<string> {
  return createRimeopticsSubdirectory(project, 'tasks', id)
}

export async function assertSafeRimeopticsWrite(
  project: string,
  bucket: RimeopticsBucket,
  file: string,
): Promise<void> {
  await assertSafeRimeopticsSubdirectory(project, bucket, dirname(file))
  try {
    // Existing symlink files are just as unsafe as linked parent directories.
    const stat = await lstat(file)
    if (stat.isSymbolicLink() || !stat.isFile()) throw denied()
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
}

export async function assertSafeTaskWrite(project: string, file: string): Promise<void> {
  return assertSafeRimeopticsWrite(project, 'tasks', file)
}
