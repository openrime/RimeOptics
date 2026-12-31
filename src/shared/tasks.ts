export type TaskStatus = 'queued' | 'validating' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

export interface CommandRecord {
  argv: string[]
  cwd?: string
  exitCode?: number | null
  cancelled?: boolean
  startedAt?: string
  completedAt?: string
  [key: string]: unknown
}

export interface TaskRecord {
  id: string
  taskId: string
  type: string
  status: TaskStatus
  createdAt: string
  updatedAt: string
  sessionId: string
  envId?: string
  projectHash: string
  argv: string[]
  logs: string[]
  artifacts: string[]
  reportPath?: string
  error?: string
  cwd?: string
  executable?: string
  commands?: CommandRecord[]
  cancellable?: boolean
}
