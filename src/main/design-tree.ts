import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { execute, runtimeEnvironment } from './engine'
import { preserveNativeOmissions } from './model-editor'
import { sha256 } from './resource-notices'
import { assertSafeRimeopticsWrite, createRimeopticsSubdirectory } from './task-path'
import type { Workspace } from './workspace'
import {
  validateDesignTreeRequest,
  type DesignTreeNodeItem,
  type DesignTreeRequest,
  type DesignTreeSolutionItem,
  type DesignTreeStateView,
} from '../shared/design-tree'

function designTreeScopeSlug(projectPath: string): string {
  const canonical = process.platform === 'win32' ? resolve(projectPath).toLowerCase() : resolve(projectPath)
  const hash = sha256(Buffer.from(canonical, 'utf8')).slice(0, 12)
  const stem = basename(projectPath)
    .replace(/\.json$/i, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'project'
  return `${stem}-${hash}`
}

function parseJsonLoose(stdout: string, stderr: string, fallbackLabel: string): any {
  const trimmed = stdout.trim() || stderr.trim()
  if (!trimmed) return {}
  try {
    return JSON.parse(trimmed)
  } catch {
    throw new Error(`${fallbackLabel}: ${trimmed.slice(0, 1500)}`)
  }
}

export class DesignTreeService {
  constructor(readonly workspace: Workspace) {}

  private async resolveTreeWorkspace(): Promise<{
    projectPath: string
    projectDir: string
    treeDir: string
    activeBytes: Buffer
    activeSha256: string
  }> {
    const store = this.workspace.store
    if (!store.loaded || !store.path) {
      throw new Error('Open or create a native project first.')
    }
    const projectPath = store.path
    const projectDir = dirname(projectPath)
    const treeDir = await createRimeopticsSubdirectory(projectDir, 'design-tree', designTreeScopeSlug(projectPath))
    const activeBytes = store.bytes()
    return {
      projectPath,
      projectDir,
      treeDir,
      activeBytes,
      activeSha256: sha256(activeBytes),
    }
  }

  private async runNodeCli(
    treeDir: string,
    args: string[],
    progress?: (text: string) => void,
    signal?: AbortSignal,
    allowedExitCodes: readonly number[] = [0],
  ) {
    await this.workspace.engine.doctor()
    const envPtr = await this.workspace.engine.activeEnvironment()
    const python = join(envPtr.root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const r = await execute(
      python,
      ['-X', 'utf8', '-I', '-m', 'os_optics_kit', 'node', ...args],
      treeDir,
      runtimeEnvironment(envPtr.root),
      progress,
      signal,
    )
    if (r.cancelled) throw Object.assign(new Error('Design tree operation was aborted.'), { name: 'AbortError' })
    if (r.truncated) throw new Error('os-optics-kit node output exceeded safety bounds.')
    if (!allowedExitCodes.includes(r.exitCode ?? -1)) {
      let msg = r.stderr.trim() || r.stdout.trim() || `os-optics-kit node ${args[0]} failed (exit ${r.exitCode}).`
      try {
        const parsed = JSON.parse(r.stdout.trim() || r.stderr.trim())
        if (parsed?.error?.message) msg = `${parsed.error.code ?? 'NODE_ERROR'}: ${parsed.error.message}`
      } catch {}
      throw new Error(msg.slice(0, 1800))
    }
    return r
  }

  async status(signal?: AbortSignal, lastOperation?: unknown): Promise<DesignTreeStateView> {
    const { treeDir, activeSha256 } = await this.resolveTreeWorkspace()
    if (!existsSync(join(treeDir, '.os-optics'))) {
      return {
        initialized: false,
        head: null,
        currentSolution: null,
        requirementId: null,
        activeProjectSha256: activeSha256,
        headMatchesActiveProject: false,
        solutions: [],
        nodes: [],
        rawStatus: null,
        ...(lastOperation !== undefined ? { lastOperation } : {}),
      }
    }

    const stCmd = await this.runNodeCli(treeDir, ['status', '--workspace', treeDir], undefined, signal)
    const rawStatus = parseJsonLoose(stCmd.stdout, stCmd.stderr, 'os-optics-kit node status')
    const logCmd = await this.runNodeCli(treeDir, ['log', '--workspace', treeDir, '--all', '--limit', '40'], undefined, signal)
    const rawLog = parseJsonLoose(logCmd.stdout, logCmd.stderr, 'os-optics-kit node log')

    let solListRaw: any = null
    try {
      const solCmd = await this.runNodeCli(treeDir, ['solution', 'list', '--workspace', treeDir], undefined, signal)
      solListRaw = parseJsonLoose(solCmd.stdout, solCmd.stderr, 'os-optics-kit node solution list')
    } catch {
      solListRaw = null
    }

    const rawSolutions: any[] = Array.isArray(solListRaw?.solutions)
      ? solListRaw.solutions
      : Array.isArray(rawStatus?.solutions)
        ? rawStatus.solutions
        : rawStatus?.solutions && typeof rawStatus.solutions === 'object'
          ? Object.entries(rawStatus.solutions).map(([name, val]: [string, any]) => ({ name, ...(val && typeof val === 'object' ? val : {}) }))
          : []

    const solutions: DesignTreeSolutionItem[] = rawSolutions.map((s: any) => ({
      name: String(s?.name ?? s?.solution ?? s?.id ?? ''),
      status: String(s?.status ?? 'active'),
      title: String(s?.title ?? ''),
      head: typeof s?.head === 'string' ? s.head : (typeof s?.tip === 'string' ? s.tip : null),
      startNode: typeof s?.start === 'string' ? s.start : (typeof s?.from === 'string' ? s.from : null),
      reason: typeof s?.reason === 'string' ? s.reason : null,
    })).filter(s => s.name.length > 0)

    const rawNodes: any[] = Array.isArray(rawLog?.nodes)
      ? rawLog.nodes
      : Array.isArray(rawLog?.entries)
        ? rawLog.entries
        : Array.isArray(rawLog)
          ? rawLog
          : []

    const nodes: DesignTreeNodeItem[] = rawNodes.map((n: any) => {
      const id = String(n?.node_id ?? n?.id ?? '')
      const label = typeof n?.label === 'string' ? n.label : ''
      const refs: string[] = Array.isArray(n?.refs) ? n.refs.map(String) : []
      const marks: string[] = Array.isArray(n?.marks)
        ? n.marks.map((m: any) => (typeof m === 'string' ? m : String(m?.kind ?? m?.mark ?? ''))).filter(Boolean)
        : []
      const projSha =
        typeof n?.project_sha256 === 'string'
          ? n.project_sha256
          : typeof n?.project_hash === 'string'
            ? n.project_hash
            : typeof n?.project?.sha256 === 'string'
              ? n.project.sha256
              : null
      const inferredSol =
        typeof n?.solution === 'string'
          ? n.solution
          : typeof n?.branch === 'string'
            ? n.branch
            : label.includes('·')
              ? label.split('·')[0]!
              : refs.find(r => r !== 'HEAD') ?? null
      const metricsObj = n?.metrics && typeof n.metrics === 'object' && !Array.isArray(n.metrics) ? n.metrics : null
      return {
        id,
        shortId: label ? `${label} (${id.slice(0, 8)})` : id.slice(0, 10),
        solution: inferredSol,
        parents: Array.isArray(n?.parents) ? n.parents.map(String) : [],
        message: String(n?.message ?? n?.summary ?? ''),
        createdAt: String(n?.t ?? n?.created_at ?? n?.timestamp ?? ''),
        projectSha256: projSha,
        marks: refs.includes('HEAD') && !marks.includes('HEAD') ? ['HEAD', ...marks] : marks,
        hasMetrics: Boolean(metricsObj && Object.keys(metricsObj).length > 0),
        metricsSummary: metricsObj,
      }
    }).filter(n => n.id.length > 0)

    const headFromLog = rawNodes.find((n: any) => Array.isArray(n?.refs) && n.refs.includes('HEAD'))
    const headId =
      typeof headFromLog?.node_id === 'string'
        ? headFromLog.node_id
        : typeof rawStatus?.head?.node_id === 'string'
          ? rawStatus.head.node_id
          : typeof rawStatus?.head === 'string'
            ? rawStatus.head
            : nodes[0]?.id ?? null
    const currentSolution =
      (headFromLog && Array.isArray(headFromLog.refs) ? headFromLog.refs.find((r: any) => typeof r === 'string' && r !== 'HEAD') : null) ??
      (typeof rawStatus?.head?.solution === 'string'
        ? rawStatus.head.solution
        : typeof rawStatus?.solution === 'string'
          ? rawStatus.solution
          : typeof rawStatus?.branch === 'string'
            ? rawStatus.branch
            : solutions[0]?.name ?? null)
    const headNode = nodes.find(n => n.id === headId) ?? null
    // Compute Engine semantic project_hash or compare byte SHA if present
    let headMatches = Boolean(headNode?.projectSha256 && headNode.projectSha256 === activeSha256)
    if (!headMatches && headNode?.projectSha256 && this.workspace.store.loaded && this.workspace.store.path) {
      const latestRun = this.workspace.currentRunReport()
      if (latestRun?.inputSha256 === activeSha256 && (latestRun?.summary as any)?.project_hash === headNode.projectSha256) {
        headMatches = true
      }
    }

    return {
      initialized: true,
      head: headId,
      currentSolution,
      requirementId: typeof rawStatus?.requirement_id === 'string' ? rawStatus.requirement_id : (typeof rawStatus?.requirement?.id === 'string' ? rawStatus.requirement.id : null),
      activeProjectSha256: activeSha256,
      headMatchesActiveProject: headMatches,
      solutions,
      nodes,
      rawStatus,
      ...(lastOperation !== undefined ? { lastOperation } : {}),
    }
  }

  async commitActiveProject(
    options: {
      message?: string
      branch?: string
      mark?: 'milestone' | 'delivery' | 'none'
      attachLatestRun?: boolean
    } = {},
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<DesignTreeStateView> {
    const { projectDir, treeDir, activeBytes, activeSha256 } = await this.resolveTreeWorkspace()
    const stageDir = await mkdtemp(join(treeDir, '.commit-'))
    try {
      const stagedProj = join(stageDir, 'project.json')
      await assertSafeRimeopticsWrite(projectDir, 'design-tree', stagedProj)
      await writeFile(stagedProj, activeBytes, { flag: 'wx' })

      const args = ['commit', stagedProj, '--workspace', treeDir]
      if (options.branch) args.push('--branch', options.branch)
      if (options.message) args.push('-m', options.message)
      if (options.mark === 'delivery') args.push('--mark', 'delivery')
      else if (options.mark === 'none') args.push('--no-mark')

      if (options.attachLatestRun !== false) {
        const latestRun = this.workspace.currentRunReport()
        if (latestRun?.taskId && latestRun.inputSha256 === activeSha256) {
          const candidateRunDir = join(projectDir, '.rimeoptics', 'tasks', latestRun.taskId, 'run')
          const defaultCfgDir = Array.isArray(latestRun.runConfigurations) && latestRun.runConfigurations.length > 0
            ? join(projectDir, '.rimeoptics', 'tasks', latestRun.taskId, `run-${latestRun.activeConfiguration ?? latestRun.runConfigurations[0]}`)
            : candidateRunDir
          if (existsSync(join(defaultCfgDir, 'manifest.json'))) {
            args.push('--run', defaultCfgDir)
          } else if (existsSync(join(candidateRunDir, 'manifest.json'))) {
            args.push('--run', candidateRunDir)
          }
        }
      }

      const cmd = await this.runNodeCli(treeDir, args, progress, signal)
      const commitInfo = parseJsonLoose(cmd.stdout, cmd.stderr, 'os-optics-kit node commit')
      const nodeId = typeof commitInfo?.node_id === 'string' ? commitInfo.node_id : (typeof commitInfo?.id === 'string' ? commitInfo.id : null)
      const existingMarks: string[] = Array.isArray(commitInfo?.marks) ? commitInfo.marks.map(String) : []
      if (options.mark === 'milestone' && nodeId && !existingMarks.includes('milestone')) {
        await this.runNodeCli(treeDir, ['mark', nodeId, 'milestone', '--workspace', treeDir, ...(options.message ? ['-m', options.message] : [])], progress, signal)
      }
      return this.status(signal, commitInfo)
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async previewCheckout(
    ref: string,
    signal?: AbortSignal,
  ): Promise<{ ref: string; candidateText: string; candidateDoc: any; projectHash: string; candidateSha256: string }> {
    const { projectDir, treeDir } = await this.resolveTreeWorkspace()
    if (!existsSync(join(treeDir, '.os-optics'))) {
      throw new Error('Design tree is not initialized for this project yet.')
    }
    const stageDir = await mkdtemp(join(treeDir, '.preview-checkout-'))
    try {
      const outPath = join(stageDir, 'project.json')
      await assertSafeRimeopticsWrite(projectDir, 'design-tree', outPath)
      // Use `node show` or `node checkout` on a temporary preview copy? Note `node checkout` moves HEAD;
      // for a non-mutating preview before user approval, read current HEAD so we only inspect or restore if needed,
      // OR check if `os-optics-kit node show <ref>` returns metadata while checkout writes verified bytes.
      // Even cleaner: copy `.os-optics` is tiny (<200 KB), or run checkout in preview and if only previewing, restore HEAD?
      // Let's copy `.os-optics` into stageDir/.os-optics so previewCheckout is 100% read-only and never moves real HEAD!
      const previewWs = join(stageDir, 'ws')
      await mkdir(previewWs, { recursive: true })
      await cp(join(treeDir, '.os-optics'), join(previewWs, '.os-optics'), { recursive: true })
      await this.runNodeCli(previewWs, ['checkout', ref, '--workspace', previewWs, '--out', outPath, '--overwrite'], undefined, signal)
      const bytes = await readFile(outPath)
      const chk = await this.workspace.engine.command(['project', 'check', outPath, '--pattern-dir', projectDir], projectDir, undefined, signal)
      if (chk.cancelled || chk.truncated || chk.exitCode !== 0) {
        throw new Error(`Checked-out design node failed os-optics project check: ${(chk.stderr || chk.stdout).slice(0, 1200)}`)
      }
      const chkJson = JSON.parse(chk.stdout)
      const candidateText = bytes.toString('utf8')
      return {
        ref,
        candidateText,
        candidateDoc: JSON.parse(candidateText),
        projectHash: String(chkJson.project_hash ?? ''),
        candidateSha256: sha256(bytes),
      }
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async checkoutToActiveProject(
    ref: string,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ) {
    const { projectDir, treeDir } = await this.resolveTreeWorkspace()
    if (!existsSync(join(treeDir, '.os-optics'))) {
      throw new Error('Design tree is not initialized for this project yet.')
    }
    const stageDir = await mkdtemp(join(treeDir, '.checkout-'))
    try {
      // Phase 1: pre-flight checkout + Engine project check on an isolated clone of .os-optics
      // so any invalid ref, failed project check, cancellation, or store refusal never mutates real HEAD.
      const stagedWs = join(stageDir, 'ws')
      const stagedOut = join(stageDir, 'project.json')
      await mkdir(stagedWs, { recursive: true })
      await cp(join(treeDir, '.os-optics'), join(stagedWs, '.os-optics'), { recursive: true })
      await assertSafeRimeopticsWrite(projectDir, 'design-tree', stagedOut)
      await this.runNodeCli(stagedWs, ['checkout', ref, '--workspace', stagedWs, '--out', stagedOut, '--overwrite'], progress, signal)
      const bytes = await readFile(stagedOut)
      const chk = await this.workspace.engine.command(['project', 'check', stagedOut, '--pattern-dir', projectDir], projectDir, progress, signal)
      if (chk.cancelled) {
        throw Object.assign(new Error('Design tree checkout was aborted.'), { name: 'AbortError' })
      }
      if (chk.truncated || chk.exitCode !== 0) {
        throw new Error(`Checked-out design node failed os-optics project check: ${(chk.stderr || chk.stdout).slice(0, 1200)}`)
      }
      signal?.throwIfAborted()

      // Phase 2: commit active project BEFORE moving real design-tree HEAD.
      // If replaceFromEngine rejects (e.g. external disk modification), real HEAD remains untouched.
      const beforeText = this.workspace.store.snapshot().text
      const nextText = preserveNativeOmissions(beforeText, bytes.toString('utf8'))
      const updated = await this.workspace.store.replaceFromEngine(nextText)

      // Phase 3: advance real design-tree HEAD; roll back active project if HEAD update unexpectedly fails.
      const realOut = join(stageDir, 'real-project.json')
      await assertSafeRimeopticsWrite(projectDir, 'design-tree', realOut)
      try {
        await this.runNodeCli(treeDir, ['checkout', ref, '--workspace', treeDir, '--out', realOut, '--overwrite'], progress)
      } catch (headErr) {
        await this.workspace.store.replaceFromEngine(beforeText).catch(() => {})
        throw headErr
      }
      return updated
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async handle(
    rawReq: unknown,
    progress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<DesignTreeStateView | { kind: 'diff' | 'reproduce'; result: unknown; state: DesignTreeStateView }> {
    const req: DesignTreeRequest = validateDesignTreeRequest(rawReq)
    if (req.action === 'status') {
      return this.status(signal)
    }
    if (req.action === 'commit') {
      return this.commitActiveProject(req, progress, signal)
    }
    const { treeDir } = await this.resolveTreeWorkspace()
    if (req.action === 'startSolution') {
      if (!existsSync(join(treeDir, '.os-optics'))) {
        await this.commitActiveProject({ message: 'Initial baseline node', attachLatestRun: true }, progress, signal)
      }
      const args = [
        'solution',
        'start',
        req.name,
        '--workspace',
        treeDir,
        ...(req.fromRef ? ['--from', req.fromRef] : ['--from', 'HEAD']),
        ...(req.title ? ['--title', req.title] : []),
      ]
      const cmd = await this.runNodeCli(treeDir, args, progress, signal)
      return this.status(signal, parseJsonLoose(cmd.stdout, cmd.stderr, 'node solution start'))
    }
    if (req.action === 'solutionStatus') {
      const args = [
        'solution',
        'status',
        req.name,
        req.status,
        '--workspace',
        treeDir,
        ...(req.reason ? ['--reason', req.reason] : []),
      ]
      const cmd = await this.runNodeCli(treeDir, args, progress, signal)
      return this.status(signal, parseJsonLoose(cmd.stdout, cmd.stderr, 'node solution status'))
    }
    if (req.action === 'mark') {
      const sub = req.withdraw ? 'unmark' : 'mark'
      const args = [
        sub,
        req.ref,
        req.markKind,
        '--workspace',
        treeDir,
        ...(!req.withdraw && req.message ? ['-m', req.message] : []),
      ]
      const cmd = await this.runNodeCli(treeDir, args, progress, signal)
      return this.status(signal, parseJsonLoose(cmd.stdout, cmd.stderr, `node ${sub}`))
    }
    if (req.action === 'diff') {
      const args = [
        'diff',
        req.refA,
        req.refB,
        '--workspace',
        treeDir,
        ...(req.metricsOnly ? ['--metrics-only'] : []),
      ]
      const cmd = await this.runNodeCli(treeDir, args, progress, signal)
      const diff = parseJsonLoose(cmd.stdout, cmd.stderr, 'node diff')
      return { kind: 'diff', result: diff, state: await this.status(signal) }
    }
    if (req.action === 'reproduce') {
      const cmd = await this.runNodeCli(treeDir, ['reproduce', req.ref, '--workspace', treeDir], progress, signal, [0, 1])
      const rep = parseJsonLoose(cmd.stdout, cmd.stderr, 'node reproduce')
      return {
        kind: 'reproduce',
        result: { ref: req.ref, reproduced: cmd.exitCode === 0, exitCode: cmd.exitCode, detail: rep },
        state: await this.status(signal),
      }
    }
    throw new Error('Use checkoutToActiveProject for action="checkout".')
  }
}
