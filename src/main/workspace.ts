import { validateTemplateId, type ProjectTemplateId } from '../shared/project'
import { assertPlotShape } from '../shared/science-shapes'
import { readFile, writeFile, readdir, lstat, unlink, open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { createTaskDirectory, assertSafeTaskDirectory, assertSafeTaskWrite } from './task-path'
import { readScientific, scientificJson, validateAnalysis, sensorSettings, validateAnalysisReport } from './science'
import { Engine, runArgs, type CommandRecord } from './engine'
import { ProjectStore, atomicWrite, inspectBytes } from './project-store'
import { assertEquivalent, assertOnlyPoseChanged, poseOperation, validateEdit } from './native-edit'
import { planModelEdit, assertPlannedResult, preserveNativeOmissions } from './model-editor'
export class Workspace {
  private runs = new Map<string, { directory: string; resources: string; inputSha256: string; envId: string; root: string; configurations?: Record<string, string> }>()
  constructor(readonly store: ProjectStore, readonly engine: Engine) {}
  private async task(path = this.store.path, bytes = this.store.bytes()) {
    if (!path) throw new Error('Open a project first.')
    const environment = this.engine.currentEnvironment() ?? await this.engine.activeEnvironment()
    const directory = await createTaskDirectory(dirname(path), randomUUID())
    const write = async (file: string, data: string | Buffer) => {
      await assertSafeTaskWrite(dirname(path), file)
      await writeFile(file, data)
    }
    await write(join(directory, 'metadata.json'), JSON.stringify({ formatVersion: 1, startedAt: new Date().toISOString(), inputSha256: createHash('sha256').update(bytes).digest('hex'), environmentId: environment.envId, environmentRoot: environment.root }))
    const input = join(directory, 'input.json')
    await write(input, bytes)
    return { directory, input, resources: dirname(path), environmentId: environment.envId, environmentRoot: environment.root }
  }
  private taskCommand(task: { environmentId: string; environmentRoot: string }, args: string[], cwd: string, progress?: (text: string) => void, signal?: AbortSignal) {
    return this.engine.inEnvironment({ envId: task.environmentId, root: task.environmentRoot }, () => this.engine.command(args, cwd, progress, signal))
  }
  private async taskWrite(path: string, data: string | Buffer) {
    await assertSafeTaskWrite(dirname(this.store.path!), path)
    await writeFile(path, data)
  }
  private async record(directory: string, records: CommandRecord[]) {
    await this.taskWrite(join(directory, 'commands.json'), JSON.stringify(records, null, 2))
  }
  async create(path: string, imagingOrTemplate: boolean | ProjectTemplateId = false, progress?: (text: string) => void) {
    const template: ProjectTemplateId = typeof imagingOrTemplate === 'boolean'
      ? (imagingOrTemplate ? 'sensor_imaging' : 'beam_expander')
      : validateTemplateId(imagingOrTemplate)
    const imaging = template === 'sensor_imaging'
    // Refuse an existing destination upfront before polluting .rimeoptics/tasks/.
    try {
      await lstat(path)
      throw Object.assign(new Error('Destination file already exists; choose a new project filename.'), { code: 'EEXIST' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await this.engine.doctor()
    const catalog = imaging ? [] : await this.engine.prepareCatalog(progress)
    const result = imaging ? null : await this.engine.command(['project', 'example', '--kind', template], dirname(path), progress)
    if (result && (result.exitCode !== 0 || result.truncated)) throw new Error('Native example creation failed.')
    const bytes = imaging ? await readFile(join(this.engine.examples, 'sensor-imaging.json')) : Buffer.from(result!.stdout, 'utf8')
    inspectBytes(bytes)
    // Stage every fallible task write against B, without changing the active A.
    const task = await this.task(path, bytes)
    await assertSafeTaskWrite(task.resources, join(task.directory, 'commands.json'))
    await writeFile(join(task.directory, 'commands.json'), JSON.stringify([...catalog, ...(result ? [result] : [])], null, 2))
    // Never overwrite an existing design. Commit the store only after setup succeeds.
    let created = false
    try {
      const file = await open(path, 'wx')
      created = true
      try { await file.writeFile(bytes) } finally { await file.close() }
      await this.store.load(path)
    } catch (error) {
      if (created) await unlink(path)
      throw error
    }
    return this.store.snapshot()
  }
  async edit(value: unknown) {
    const edit = validateEdit(value)
    if (JSON.parse(this.store.snapshot().text).configurations?.length) throw new Error('Configurations exist. Base pose edits are blocked until overrides are resolved explicitly.')
    await this.engine.doctor()
    const task = await this.task(), records: CommandRecord[] = []
    await assertSafeTaskDirectory(task.resources, task.directory)
    const check = await this.taskCommand(task, ['project', 'check', task.input, '--pattern-dir', task.resources], task.resources)
    records.push(check); await this.record(task.directory, records)
    const hash = JSON.parse(check.stdout).project_hash
    if (!hash || check.exitCode !== 0) throw new Error(`Native check refused this project; editing is unavailable. ${check.stdout.slice(0, 2000)}`)
    const ops = join(task.directory, 'ops.json'), output = join(task.directory, 'updated.json')
    await this.taskWrite(ops, JSON.stringify([poseOperation(edit)]))
    await assertSafeTaskWrite(task.resources, output)
    const update = await this.taskCommand(task, ['project', 'update', task.input, '--ops', ops, '--expect-hash', hash, '--require-check', '--pattern-dir', task.resources, '-o', output], task.resources)
    records.push(update); await this.record(task.directory, records)
    if (update.exitCode !== 0) throw new Error(`Native update refused. ${update.stdout.slice(0, 2000)}`)
    const before = this.store.snapshot().text, after = preserveNativeOmissions(this.store.snapshot().text, await readFile(output, 'utf8'))
    assertOnlyPoseChanged(before, after, edit)
    // Verify the exact inverse too before enabling a reversible transaction.
    const old = JSON.parse(before).components.find((c: any) => c.instance_id === edit.instanceId).nominal_pose.position_mm
    const inverse = join(task.directory, 'inverse.json'), restored = join(task.directory, 'restored.json')
    const updatedHash = JSON.parse(update.stdout).project_hash
    if (!updatedHash) throw new Error('Native update did not return a project hash.')
    await this.taskWrite(inverse, JSON.stringify([poseOperation({ ...edit, position: old })]))
    await assertSafeTaskWrite(task.resources, restored)
    const reverse = await this.taskCommand(task, ['project', 'update', output, '--ops', inverse, '--expect-hash', updatedHash, '--require-check', '--pattern-dir', task.resources, '-o', restored], task.resources)
    records.push(reverse); await this.record(task.directory, records)
    if (reverse.exitCode !== 0) throw new Error('Native inverse validation failed; original retained.')
    assertEquivalent(before, preserveNativeOmissions(before, await readFile(restored, 'utf8')))
    return this.store.replaceFromEngine(after)
  }
  async editModel(value: unknown) {
    await this.engine.doctor()
    const before = this.store.snapshot().text, task = await this.task(), records: CommandRecord[] = []
    const command = async (args: string[]) => { const result = await this.taskCommand(task, args, task.resources); records.push(result); await this.record(task.directory, records); if (result.exitCode !== 0 || result.truncated) throw new Error(`Native model operation refused; original retained. ${result.stdout.slice(0, 1500)}`); return JSON.parse(result.stdout) }
    const checked = await command(['project','check',task.input,'--pattern-dir',task.resources])
    if (!checked.project_hash) throw new Error('Native check did not return a hash.')
    let catalog: any
    if ((value as any)?.kind === 'catalog') {
      // Validate intent before using its component identity in a CLI operation.
      const v = value as any
      if (Object.keys(v).sort().join() !== 'instanceId,kind' || typeof v.instanceId !== 'string') throw new Error('Invalid catalog intent.')
      const c = JSON.parse(before).components?.find((c:any)=>c.instance_id===v.instanceId)
      if (!c?.product?.optical_sku || c.optical_model_id) throw new Error('Select a catalog component.')
      catalog = await command(['project','model-from-catalog',c.product.optical_sku,'--model-id',`catalog-${randomUUID()}`])
      if (c.product.catalog_version && c.product.catalog_version !== catalog.catalog_version) throw new Error('Catalog release differs from component pin; conversion refused.')
    }
    const plan = planModelEdit(before,value,catalog)
    const output=join(task.directory,'updated.json'), ops=join(task.directory,'ops.json')
    await this.taskWrite(ops,JSON.stringify(plan.ops)); await assertSafeTaskWrite(task.resources,output)
    const result=await command(['project','update',task.input,'--ops',ops,'--expect-hash',checked.project_hash,'--require-check','--pattern-dir',task.resources,'-o',output])
    const after=preserveNativeOmissions(before,await readFile(output,'utf8')); assertPlannedResult(plan,after)
    if(!result.project_hash) throw new Error('Native update did not return a hash.')
    const inverse=join(task.directory,'inverse.json'), restored=join(task.directory,'restored.json')
    await this.taskWrite(inverse,JSON.stringify(plan.inverse)); await assertSafeTaskWrite(task.resources,restored)
    await command(['project','update',output,'--ops',inverse,'--expect-hash',result.project_hash,'--require-check','--pattern-dir',task.resources,'-o',restored])
    assertEquivalent(before,preserveNativeOmissions(before,await readFile(restored,'utf8')))
    return this.store.replaceFromEngine(after)
  }
  async run(progress?: (text: string) => void, signal?: AbortSignal) {
    await this.engine.doctor()
    const task = await this.task(), output = join(task.directory, 'run')
    await assertSafeTaskDirectory(task.resources, task.directory)
    await assertSafeTaskWrite(task.resources, output)
    const result = await this.taskCommand(task, runArgs(task.input, output, task.resources), task.resources, progress, signal)
    await this.record(task.directory, [result])
    let summary: unknown
    try { summary = JSON.parse(result.stdout) } catch { summary = { error: 'Engine did not return valid JSON. Inspect command logs.', stdout: result.stdout } }
    const artifacts: { path: string; sha256: string; bytes: number }[] = []
    let totalBytes = 0
    const walk = async (directory: string, relative = '', depth = 0) => {
      if (depth > 8 || artifacts.length >= 256) return
      await assertSafeTaskDirectory(task.resources, directory)
      for (const entry of (await readdir(directory, { withFileTypes: true })).slice(0,256)) {
        if (artifacts.length >= 256) break
        const path = join(directory, entry.name), name = relative ? `${relative}/${entry.name}` : entry.name
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) await walk(path, name, depth + 1)
        else if (entry.isFile()) { const stat = await lstat(path); if (stat.size > 32 * 1024 * 1024 || totalBytes + stat.size > 64 * 1024 * 1024) continue; totalBytes += stat.size; artifacts.push({ path: name, bytes: stat.size, sha256: createHash('sha256').update(await readFile(path)).digest('hex') }) }
      }
    }
    try { await walk(output) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    const science: Record<string, unknown> = {}, scienceErrors: string[] = []
    const configurationScience: Record<string, Record<string, unknown>> = {}
    const configurationDirectories: Record<string, string> = {}
    let runConfigurations: string[] = []
    let activeConfiguration: string | undefined
    try {
      const manifestFile = join(output, 'manifest.json')
      await assertSafeTaskWrite(task.resources, manifestFile)
      const manifestStat = await lstat(manifestFile)
      if (manifestStat.isFile() && !manifestStat.isSymbolicLink() && manifestStat.size <= 8 * 1024 * 1024) {
        const manifest = scientificJson(await readFile(manifestFile, 'utf8')) as any
        if (Array.isArray(manifest?.configurations) && manifest.configurations.length > 0) {
          for (const entry of manifest.configurations.slice(0, 64)) {
            const cfgId = entry?.configuration_id
            if (typeof cfgId !== 'string' || !cfgId.length || cfgId.length > 128 || cfgId === '.' || cfgId === '..' || /[\x00-\x1f/\\]/.test(cfgId)) continue
            const cfgDir = join(output, 'configurations', cfgId)
            try {
              await assertSafeTaskDirectory(task.resources, cfgDir)
              const cfgData: Record<string, unknown> = {}
              for (const name of ['optical_scene.json', 'simulation_result.json', 'ray_data.json'] as const) {
                try { cfgData[name] = await readScientific(task.resources, cfgDir, name) } catch (e) { scienceErrors.push(`${cfgId}/${e instanceof Error ? e.message : name}`) }
              }
              configurationDirectories[cfgId] = cfgDir
              configurationScience[cfgId] = cfgData
              runConfigurations.push(cfgId)
            } catch (e) { scienceErrors.push(`${cfgId}: ${e instanceof Error ? e.message : 'unavailable'}`) }
          }
        }
      }
    } catch { /* single-configuration or missing manifest falls back to root science files */ }
    if (runConfigurations.length > 0) {
      activeConfiguration = runConfigurations[0]
      Object.assign(science, configurationScience[activeConfiguration])
    } else {
      for (const name of ['optical_scene.json', 'simulation_result.json', 'ray_data.json'] as const) {
        try { science[name] = await readScientific(task.resources, output, name) } catch (e) { scienceErrors.push(e instanceof Error ? e.message : name) }
      }
    }
    const taskId = task.directory.split(/[\\/]/).pop()!
    const inputSha256 = createHash('sha256').update(await readFile(task.input)).digest('hex')
    if (this.runs.size >= 32) this.runs.delete(this.runs.keys().next().value!)
    this.runs.set(taskId, { directory: output, resources: task.resources, inputSha256, envId: task.environmentId, root: task.environmentRoot, ...(runConfigurations.length ? { configurations: configurationDirectories } : {}) })
    const report = { taskId, createdAt: new Date().toISOString(), environmentId: task.environmentId, environmentRoot: task.environmentRoot, science, scienceErrors, ...(runConfigurations.length ? { runConfigurations, activeConfiguration, configurationScience } : {}), taskDirectory: task.directory, inputSha256, artifactDisplayLimits: 'At most 256 files, depth 8, 32 MiB/file, 64 MiB total hashed; scientific JSON 8 MiB/file; omissions do not imply absent physics.', command: result, summary, artifacts }
    await assertSafeTaskWrite(task.resources, join(task.directory, 'report.json'))
    await atomicWrite(join(task.directory, 'report.json'), Buffer.from(JSON.stringify(report, null, 2)))
    return report
  }
  async history(pin?: unknown) {
    if (!this.store.path) return []
    const resources = dirname(this.store.path), directory = await createTaskDirectory(resources, 'history')
    const file = join(directory, 'pins.json')
    await assertSafeTaskWrite(resources, file)
    let refs: string[] = []
    try { const v = JSON.parse(await readFile(file,'utf8')); if(Array.isArray(v)) refs = v.filter(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)).slice(-2) } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') console.warn('Skipped unreadable persisted pins:', e) }
    if(pin!==undefined) {
      if(typeof pin!=='string'||!/^[a-f0-9-]{36}$/.test(pin)) throw new Error('Invalid analysis identity.')
      await this.analysisById(pin)
      refs = [...refs.filter(id=>id!==pin),pin].slice(-2)
      await atomicWrite(file,Buffer.from(JSON.stringify(refs)))
    }
    const answers = []
    for(const id of refs) { try { answers.push(await this.analysisById(id)) } catch(e) { console.warn(`Skipped invalid persisted analysis ${id}:`, e instanceof Error ? e.message : e) } }
    return answers
  }
  async analysisById(id: unknown) {
    if(!this.store.path||typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid analysis identity.')
    const resources=dirname(this.store.path), directory=join(resources,'.rimeoptics','tasks',id)
    await assertSafeTaskDirectory(resources,directory)
    const file=join(directory,'analysis.json'); await assertSafeTaskWrite(resources,file)
    const stat=await lstat(file); if(stat.size>8*1024*1024) throw new Error('Analysis exceeds export limit.')
    const data=scientificJson(await readFile(file,'utf8')) as any
    validateAnalysisReport(data,id)
    // Bind persisted analysis to the immutable run input, not merely its own claimed ID.
    const taskDirectory=join(resources,'.rimeoptics','tasks',data.taskId)
    await assertSafeTaskDirectory(resources,taskDirectory)
    const input=join(taskDirectory,'input.json'), metadata=join(taskDirectory,'metadata.json')
    await assertSafeTaskWrite(resources,input); await assertSafeTaskWrite(resources,metadata)
    const inputStat=await lstat(input), metaStat=await lstat(metadata)
    if(!inputStat.isFile()||inputStat.size>32*1024*1024||!metaStat.isFile()||metaStat.size>1024*1024) throw new Error('Invalid persisted task input.')
    const hash=createHash('sha256').update(await readFile(input)).digest('hex')
    const meta=scientificJson(await readFile(metadata,'utf8')) as any
    if(hash!==data.inputSha256||meta?.inputSha256!==hash) throw new Error('Analysis input identity mismatch.')
    return data
  }
  async analyze(value: unknown, progress?: (text: string) => void) {
    const request = validateAnalysis(value), run = this.runs.get(request.taskId)
    if (!run) throw new Error('Unknown task identity. Run this project in this session first.')
    let targetDirectory = run.directory
    if (run.configurations) {
      const cfgKeys = Object.keys(run.configurations)
      const chosen = request.configuration ?? cfgKeys[0]
      if (!chosen || !Object.hasOwn(run.configurations, chosen)) throw new Error('Select a valid run configuration for analysis.')
      targetDirectory = run.configurations[chosen]
    } else if (request.configuration !== undefined) {
      throw new Error('This calculation has no named configurations.')
    }
    await assertSafeTaskDirectory(run.resources, targetDirectory)
    const directory = await createTaskDirectory(run.resources, randomUUID())
    const args = ['results', request.kind, targetDirectory]
    if (request.monitor && request.kind !== 'readings' && request.kind !== 'sensor-imaging') args.push('--monitor', request.monitor)
    if (request.path) args.push('--path', request.path)
    if (request.crossing !== undefined) args.push('--crossing-index', String(request.crossing))
    if (request.kind === 'rays') args.push('--limit', '2000')
    let settings: unknown = request
    if (request.kind === 'sensor-imaging' || request.kind === 'readings') {
      const file = join(directory, 'request.json')
      settings = request.kind === 'readings' ? [{ reading_id: 'power', metric: 'power_W', observation_id: request.monitor }] : sensorSettings(request)
      await assertSafeTaskWrite(run.resources, file); await writeFile(file, JSON.stringify(settings))
      args.push(request.kind === 'readings' ? '--readings' : '--request', file)
    }
    const command = await this.taskCommand({ environmentId: run.envId, environmentRoot: run.root }, args, run.resources, progress)
    await assertSafeTaskWrite(run.resources, join(directory, 'commands.json'))
    await writeFile(join(directory, 'commands.json'), JSON.stringify([command], null, 2))
    let data: unknown = null, error: string | null = null
    try { if (command.truncated) throw new Error('Analysis output exceeded display limit.'); data = scientificJson(command.stdout); assertPlotShape(request.kind,data) } catch (e) { data = null; error = e instanceof Error ? e.message : 'Unreadable analysis.' }
    const environment = await readScientific(run.resources, targetDirectory, 'optical_scene.json').then(scene => (scene as any).engine_run ?? null).catch(() => null)
    const answer = { analysisId: directory.split(/[\\/]/).pop(), taskId: request.taskId, inputSha256: run.inputSha256, environment, environmentId: run.envId, environmentRoot: run.root, request, settings, command, data, error }
    await assertSafeTaskWrite(run.resources, join(directory, 'analysis.json'))
    await writeFile(join(directory, 'analysis.json'), JSON.stringify(answer, null, 2))
    return answer
  }
}
