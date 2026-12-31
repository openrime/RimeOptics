import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const stage = join(root, '.thinkrail', 'context', '_distribution', 'RimeOptics')
const release = join(root, '.thinkrail', 'context', 'releases')
const runtime = join(root, '.runtime')
const required = ['python', 'venv', 'catalog']
for (const path of required) await stat(join(runtime, path))
const uv = join(root, 'resources', 'tools', 'uv.exe')
await stat(uv)
const pyvenv = await readFile(join(runtime, 'venv', 'pyvenv.cfg'), 'utf8')
if (!pyvenv.includes('home = ')) throw new Error('Unexpected pyvenv.cfg; cannot safely package runtime.')
// Refuse a checkout-bound venv rather than shipping a falsely portable artifact.
const home = pyvenv.match(/^home\s*=\s*(.+)$/m)?.[1]?.trim()
if (!home) throw new Error('pyvenv.cfg has no Python home.')
const pythonHome = resolve(home)
if (pythonHome.toLowerCase().startsWith(resolve(runtime, 'python').toLowerCase())) throw new Error('Development venv is not relocatable; no portable artifact emitted.')
// Stage only application output/resources and explicit runtime subtrees; never copy candidates/caches/previews.
await rm(stage, { recursive: true, force: true }); await mkdir(stage, { recursive: true })
await cp(join(root, 'out'), join(stage, 'out'), { recursive: true })
await cp(join(root, 'resources'), join(stage, 'resources'), { recursive: true })
for (const name of required) await cp(join(runtime, name), join(stage, 'runtime', name), { recursive: true })
const active = JSON.parse(await readFile(join(runtime, 'active.json'), 'utf8'))
active.root = '.'
active.previous = undefined
await writeFile(join(stage, 'runtime', 'active.json'), JSON.stringify(active, null, 2))
const files: string[] = []
async function walk(dir: string) { for (const item of await readdir(dir, { withFileTypes: true })) { const path = join(dir, item.name); if (item.isDirectory()) await walk(path); else files.push(path) } }
await walk(stage)
const entries: string[] = []
for (const path of files.sort()) entries.push(`${createHash('sha256').update(await readFile(path)).digest('hex')}  ${path.slice(stage.length + 1).replaceAll('\\\\', '/')}`)
const manifest = entries.join('\\n') + '\\n'
await writeFile(join(stage, 'SHA256SUMS.txt'), manifest)
await mkdir(release, { recursive: true })
console.log(`Staged portable runtime distribution at ${stage}; app binaries are emitted by electron-builder into ${release}.`)
