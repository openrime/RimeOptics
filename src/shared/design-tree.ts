// Shared contracts and strict validator for os-optics-kit node multi-branch design tree.

export type DesignTreeRequest =
  | { action: 'status' }
  | {
      action: 'commit'
      message?: string
      branch?: string
      mark?: 'milestone' | 'delivery' | 'none'
      attachLatestRun?: boolean
    }
  | {
      action: 'startSolution'
      name: string
      fromRef?: string
      title?: string
    }
  | {
      action: 'solutionStatus'
      name: string
      status: 'active' | 'abandoned' | 'chosen'
      reason?: string
    }
  | {
      action: 'mark'
      ref: string
      markKind: 'milestone' | 'delivery'
      withdraw?: boolean
      message?: string
    }
  | {
      action: 'diff'
      refA: string
      refB: string
      metricsOnly?: boolean
    }
  | {
      action: 'reproduce'
      ref: string
    }
  | {
      action: 'checkout'
      ref: string
    }

export interface DesignTreeSolutionItem {
  name: string
  status: string
  title: string
  head: string | null
  startNode: string | null
  reason?: string | null
}

export interface DesignTreeNodeItem {
  id: string
  shortId: string
  solution: string | null
  parents: string[]
  message: string
  createdAt: string
  projectSha256: string | null
  marks: string[]
  hasMetrics: boolean
  metricsSummary: Record<string, unknown> | null
}

export interface DesignTreeStateView {
  initialized: boolean
  head: string | null
  currentSolution: string | null
  requirementId: string | null
  activeProjectSha256: string | null
  headMatchesActiveProject: boolean
  solutions: DesignTreeSolutionItem[]
  nodes: DesignTreeNodeItem[]
  rawStatus: unknown
  lastOperation?: unknown
}

const SAFE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/~^-]{0,96}$/
const SAFE_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function isPlain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function assertNoControl(v: unknown, maxLen: number, label: string): string {
  if (typeof v !== 'string' || !v.trim() || v.length > maxLen || /[\x00-\x1f]/.test(v)) {
    throw new Error(`Invalid ${label}.`)
  }
  return v.trim()
}

export function validateDesignTreeRequest(v: unknown): DesignTreeRequest {
  if (!isPlain(v) || typeof v.action !== 'string') {
    throw new Error('Invalid design tree request.')
  }
  switch (v.action) {
    case 'status': {
      if (Object.keys(v).some(k => k !== 'action')) throw new Error('Unknown key in design tree status request.')
      return { action: 'status' }
    }
    case 'commit': {
      const allowed = new Set(['action', 'message', 'branch', 'mark', 'attachLatestRun'])
      if (Object.keys(v).some(k => !allowed.has(k))) throw new Error('Unknown key in design tree commit request.')
      const out: DesignTreeRequest = { action: 'commit' }
      if (v.message !== undefined) out.message = assertNoControl(v.message, 280, 'commit message')
      if (v.branch !== undefined) {
        if (typeof v.branch !== 'string' || !SAFE_BRANCH_RE.test(v.branch.trim())) throw new Error('Invalid solution branch name.')
        out.branch = v.branch.trim()
      }
      if (v.mark !== undefined) {
        if (v.mark !== 'milestone' && v.mark !== 'delivery' && v.mark !== 'none') throw new Error('Invalid commit mark.')
        out.mark = v.mark
      }
      if (v.attachLatestRun !== undefined) {
        if (typeof v.attachLatestRun !== 'boolean') throw new Error('Invalid attachLatestRun flag.')
        out.attachLatestRun = v.attachLatestRun
      }
      return out
    }
    case 'startSolution': {
      const allowed = new Set(['action', 'name', 'fromRef', 'title'])
      if (Object.keys(v).some(k => !allowed.has(k))) throw new Error('Unknown key in startSolution request.')
      if (typeof v.name !== 'string' || !SAFE_BRANCH_RE.test(v.name.trim())) throw new Error('Invalid solution branch name.')
      const out: DesignTreeRequest = { action: 'startSolution', name: v.name.trim() }
      if (v.fromRef !== undefined) {
        if (typeof v.fromRef !== 'string' || !SAFE_REF_RE.test(v.fromRef.trim())) throw new Error('Invalid fromRef.')
        out.fromRef = v.fromRef.trim()
      }
      if (v.title !== undefined) out.title = assertNoControl(v.title, 200, 'solution title')
      return out
    }
    case 'solutionStatus': {
      const allowed = new Set(['action', 'name', 'status', 'reason'])
      if (Object.keys(v).some(k => !allowed.has(k))) throw new Error('Unknown key in solutionStatus request.')
      if (typeof v.name !== 'string' || !SAFE_BRANCH_RE.test(v.name.trim())) throw new Error('Invalid solution name.')
      if (v.status !== 'active' && v.status !== 'abandoned' && v.status !== 'chosen') throw new Error('Invalid solution status.')
      const out: DesignTreeRequest = { action: 'solutionStatus', name: v.name.trim(), status: v.status }
      if (v.reason !== undefined) out.reason = assertNoControl(v.reason, 280, 'solution status reason')
      if (v.status === 'abandoned' && !out.reason) throw new Error('Abandoning a solution requires a reason.')
      return out
    }
    case 'mark': {
      const allowed = new Set(['action', 'ref', 'markKind', 'withdraw', 'message'])
      if (Object.keys(v).some(k => !allowed.has(k))) throw new Error('Unknown key in mark request.')
      if (typeof v.ref !== 'string' || !SAFE_REF_RE.test(v.ref.trim())) throw new Error('Invalid node ref.')
      if (v.markKind !== 'milestone' && v.markKind !== 'delivery') throw new Error('Invalid markKind.')
      if (v.withdraw !== undefined && typeof v.withdraw !== 'boolean') throw new Error('Invalid withdraw flag.')
      const out: DesignTreeRequest = {
        action: 'mark',
        ref: v.ref.trim(),
        markKind: v.markKind,
        ...(v.withdraw !== undefined ? { withdraw: v.withdraw } : {}),
      }
      if (v.message !== undefined) out.message = assertNoControl(v.message, 240, 'mark message')
      return out
    }
    case 'diff': {
      const allowed = new Set(['action', 'refA', 'refB', 'metricsOnly'])
      if (Object.keys(v).some(k => !allowed.has(k))) throw new Error('Unknown key in diff request.')
      if (typeof v.refA !== 'string' || !SAFE_REF_RE.test(v.refA.trim())) throw new Error('Invalid refA.')
      if (typeof v.refB !== 'string' || !SAFE_REF_RE.test(v.refB.trim())) throw new Error('Invalid refB.')
      if (v.metricsOnly !== undefined && typeof v.metricsOnly !== 'boolean') throw new Error('Invalid metricsOnly flag.')
      return {
        action: 'diff',
        refA: v.refA.trim(),
        refB: v.refB.trim(),
        ...(v.metricsOnly !== undefined ? { metricsOnly: v.metricsOnly } : {}),
      }
    }
    case 'reproduce':
    case 'checkout': {
      if (Object.keys(v).some(k => k !== 'action' && k !== 'ref')) throw new Error(`Unknown key in ${v.action} request.`)
      if (typeof v.ref !== 'string' || !SAFE_REF_RE.test(v.ref.trim())) throw new Error('Invalid node ref.')
      return { action: v.action, ref: v.ref.trim() }
    }
    default:
      throw new Error(`Unsupported design tree action: ${v.action}`)
  }
}
