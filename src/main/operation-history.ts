import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, relative } from 'node:path'
import { mkdir, readFile } from 'node:fs/promises'
import type { Engine, CommandRecord } from './engine'
import { withExecutionContext, classifyTaskResult, type ExecutionContext } from './task-execution'
import { TaskRegistry } from './task-registry'
import { assertSafeTaskDirectory } from './task-path'
import type { ProjectStore } from './project-store'

export class OperationHistory {
  private registry?: TaskRegistry
  private registryRoot = ''
  private active: { id: string; controller: AbortController; registry: TaskRegistry; cancellable: boolean; settled: Promise<void> } | null = null
  constructor(private store: ProjectStore, private engine: Engine) {}

  async current(): Promise<TaskRegistry> {
    const root = this.store.path ? dirname(this.store.path) : join(this.engine.baseRoot, 'operations')
    if (!this.registry || this.registryRoot !== root) {
      await mkdir(root, { recursive: true })
      const registry = new TaskRegistry(root)
      await registry.reload()
      this.registry = registry
      this.registryRoot = root
    }
    return this.registry
  }

  async run<T>(type: string, action: () => Promise<T>, cancellable = true): Promise<T> {
    if (this.active) throw new Error('Another recorded operation is active.')
    const registry = await this.current()
    const snapshot = this.store.loaded ? this.store.snapshot() : null
    const environment = await this.engine.activeEnvironment()
    const record = await registry.create(type, environment.envId, snapshot ? createHash('sha256').update(this.store.bytes()).digest('hex') : 'environment-only', [], snapshot?.sessionId ?? randomUUID())
    const controller = new AbortController()
    const commands: CommandRecord[] = []
    const context: ExecutionContext = { signal: controller.signal, onCommand: command => commands.push(command as unknown as CommandRecord) }
    let resolveSettled!: () => void
    const settled = new Promise<void>(r => { resolveSettled = r })
    const active = { id: record.id, controller, registry, cancellable, settled }
    this.active = active
    let statePersisted = false
    try {
      await registry.transition(record.id, 'running')
      const value = await withExecutionContext(context, action)
      const capturedCommands = commands
      const object: any = value && typeof value === 'object' && (value as any).status === 'ok' ? (value as any).value : value
      const runCommandFailed = type === 'run' &&
        object?.command &&
        typeof object.command.exitCode === 'number' &&
        ![0, 1, 2, 3].includes(object.command.exitCode)
      const outcome = capturedCommands.some(command => command.cancelled) ||
        (controller.signal.aborted && (object?.cancelled === true || object?.execution === 'cancelled'))
        ? 'cancelled'
        : object?.execution === 'failed' || !!object?.error || (value as any)?.status === 'error' || runCommandFailed
          ? 'failed'
          : capturedCommands.length === 0 || capturedCommands.every(command => command.exitCode !== null)
            ? 'succeeded'
            : classifyTaskResult(value, controller.signal.aborted)
      const taskRoot = this.store.path ? dirname(this.store.path) : registry.project
      const prefix = object?.taskDirectory ? join(relative(taskRoot, object.taskDirectory), '') .replaceAll('\\\\', '/') : `.rimeoptics/tasks/${record.id}/`
      const artifacts = Array.isArray(object?.artifacts) ? object.artifacts.filter((a: any) => typeof a?.path === 'string').map((a: any) => `${prefix}${a.path}`) : []
      const reportPath = object?.taskDirectory ? `${relative(taskRoot, join(object.taskDirectory, 'report.json')).replaceAll('\\\\', '/')}` : typeof object?.analysisId === 'string' && /^[a-f0-9-]{36}$/.test(object.analysisId) ? `.rimeoptics/tasks/${object.analysisId}/analysis.json` : undefined
      await registry.transition(record.id, outcome, {
        argv: capturedCommands.flatMap(command => [command.executable, ...command.args]),
        logs: capturedCommands.flatMap(command => [command.stdout, command.stderr]),
        executable: capturedCommands.at(-1)?.executable, cwd: capturedCommands.at(-1)?.cwd, artifacts, reportPath, commands: capturedCommands.map(command => ({ argv: [command.executable, ...command.args], cwd: command.cwd, exitCode: command.cancelled ? null : command.exitCode, cancelled: command.cancelled === true, stdout: command.stdout, stderr: command.stderr, truncated: command.truncated })),
        ...(object?.error ? { error: String(object.error) } : {})
      })
      statePersisted = true
      return value
    } catch (error) {
      if (!statePersisted) {
        try { await registry.transition(record.id, controller.signal.aborted ? 'cancelled' : 'failed', {
          argv: commands.flatMap(command => [command.executable, ...command.args]),
          logs: commands.flatMap(command => [command.stdout, command.stderr]),
          commands: commands.map(command => ({ argv: [command.executable, ...command.args], cwd: command.cwd, exitCode: command.cancelled ? null : command.exitCode, cancelled: command.cancelled === true, stdout: command.stdout, stderr: command.stderr, truncated: command.truncated })),
          error: error instanceof Error ? error.message : 'Operation failed.'
        }) } catch { /* Preserve the operation error; registry persistence failure must not strand busy state. */ }
      }
      throw error
    } finally {
      if (this.active === active) this.active = null
      resolveSettled()
    }
  }

  async cancel(id: unknown): Promise<{ id: string; state: string }> {
    if (typeof id !== 'string' || !this.active || this.active.id !== id || !this.active.cancellable) throw new Error('Task is not an active cancellable operation.')
    await this.active.registry.transition(id, 'cancelling')
    this.active.controller.abort()
    return { id, state: 'cancelling' }
  }
  abortActiveImmediate(): void {
    if (!this.active) return
    if (!this.active.controller.signal.aborted) {
      this.active.controller.abort(new Error('Operation aborted during shutdown.'))
    }
  }
  async cancelActive(): Promise<void> {
    if (!this.active) return
    const current = this.active
    // Abort synchronously BEFORE awaiting persistence so child termination starts immediately.
    this.abortActiveImmediate()
    if (current.cancellable) {
      try { await current.registry.transition(current.id, 'cancelling') } catch { /* already terminal or transitioning */ }
    }
  }
  async shutdown(timeoutMs = 2400): Promise<void> {
    const current = this.active
    if (!current) return
    this.abortActiveImmediate()
    const transitionPromise = current.cancellable
      ? current.registry.transition(current.id, 'cancelling').catch(() => {})
      : Promise.resolve()
    await new Promise<void>(resolve => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(finish, Math.max(50, timeoutMs))
      timer.unref?.()
      void Promise.allSettled([transitionPromise, current.settled]).then(finish)
    })
  }
  activeId(): string | null { return this.active && this.active.cancellable ? this.active.id : null }
  cancellable(id: string): boolean { return this.active?.id === id && this.active.cancellable }
  async detail(id: unknown) {
    const registry = await this.current(), record = registry.get(id as string)
    const root = this.store.path ? dirname(this.store.path) : registry.project
    const taskDirectory = join(root, '.rimeoptics', 'tasks', record.id)
    await assertSafeTaskDirectory(root, taskDirectory)
    let commands: unknown[] = []
    try { const raw = JSON.parse(await readFile(join(taskDirectory, 'commands.json'), 'utf8')); if (Array.isArray(raw)) commands = raw.slice(0, 32).map((command: any) => ({ executable: command?.executable, argv: [command?.executable, ...(Array.isArray(command?.args) ? command.args : [])], cwd: command?.cwd, exitCode: command?.exitCode, cancelled: command?.cancelled === true, stdout: typeof command?.stdout === 'string' ? command.stdout.slice(0, 65536) : '', stderr: typeof command?.stderr === 'string' ? command.stderr.slice(0, 65536) : '' })) } catch { /* A task may fail before its first command. */ }
    return { ...record, commands }
  }
}
