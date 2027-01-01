export const channels = {
  appUpdate:'app:update',
  appUpdateEvent:'app:update-event',
  agent:'agent:invoke',
  agentEvent:'agent:event',
  optimize:'task:optimize',
  interop:'resources:interop',
  importResource:'project:import-resource', exportPortable:'project:export-portable', importPortable:'project:import-portable', editModel: 'project:model-edit', undo: 'project:undo', redo: 'project:redo', resources: 'project:resources', history: 'task:history', pin: 'task:pin', exportAnalysis: 'task:export', createImaging: 'project:create-imaging', analyze: 'task:analyze', create: 'project:create', edit: 'project:edit', run: 'task:run', environment: 'environment:check', setup: 'environment:setup', updates: 'environment:updates', prepareCandidate: 'environment:prepare-candidate', validateCandidate: 'environment:validate-candidate', activateCandidate: 'environment:activate-candidate', rollbackEnvironment: 'environment:rollback', progress: 'task:progress', taskControl: 'task:control', taskList: 'task:list', taskExport: 'task:diagnostic-export', taskGet:'task:get', taskCancel:'task:cancel',
  open: 'project:open', save: 'project:save', saveAs: 'project:save-as', changed: 'project:changed', localeGet: 'app:locale-get', localeSet: 'app:locale-set'
} as const
export type { ProjectSnapshot, EngineExampleKind, ProjectTemplateId } from './project'
export { ENGINE_EXAMPLE_KINDS } from './project'
import type { ProjectSnapshot, ProjectTemplateId } from './project'
export type ProjectResult =
  | { status: 'ok'; project: ProjectSnapshot; action: 'opened' | 'saved' }
  | { status: 'cancelled' }
  | { status: 'error'; message: string; code?: 'RUNTIME_UNAVAILABLE' | 'FILE_EXISTS' }
export interface RuntimeEnvironmentRef { envId: string; root: string }
export interface RuntimeCandidateManifest {
  formatVersion: 1
  envId: string
  root: string
  state: 'installed-not-activated' | 'validated' | 'failed' | 'active'
  switchable: boolean
  versions: Record<string, string>
  createdAt: string
  validation?: Record<string, unknown>
}
export interface UpdateStatus {
  current: Record<string, string>
  available: Record<string, string>
  active: RuntimeEnvironmentRef
  rollback: RuntimeEnvironmentRef | null
  candidates: RuntimeCandidateManifest[]
  source: string
  install: string
}
export type ExportAnalysisRequest =
  | { id: string; format: 'json' | 'svg' }
  | {
      kind: 'layoutSvg'
      taskId?: string
      configuration?: string
      multiConfig?: boolean
      theme?: 'light' | 'dark'
      showDimensions?: boolean
      showCallouts?: boolean
      showRays?: boolean
    }
  | {
      kind: 'toleranceSvg'
      taskId: string
      theme?: 'light' | 'dark'
      showCompensated?: boolean
    }
  | {
      kind: 'sweepSvg'
      taskId: string
      theme?: 'light' | 'dark'
    }

export interface ProjectBridge {
  getLocale(): Promise<import('./i18n').Locale>
  setLocale(locale: import('./i18n').Locale): Promise<import('./i18n').Locale>
  appUpdate(value: import('./release-advisory').AppUpdateRequest): Promise<ServiceResult>
  onAppUpdateEvent(listener: (event: import('./release-advisory').AppUpdateEvent) => void): () => void
  agent(value: import('./agent').AgentRequest): Promise<ServiceResult>
  onAgentEvent(listener: (packet: import('./agent').AgentStreamPacket) => void): () => void
  optimize(value:import('./optimization').OptimizeRequest):Promise<ServiceResult | ProjectResult>
  interop(value:import('./interop').InteropRequest):Promise<ServiceResult | ProjectResult>

  importResource(value:{name:string}):Promise<ServiceResult>
  exportPortable():Promise<ProjectResult>
  importPortable():Promise<ProjectResult>
  editModel(value: import('./model-editor').ModelEdit): Promise<ProjectResult>
  undo(): Promise<ProjectResult>
  redo(): Promise<ProjectResult>
  resources(): Promise<ServiceResult>
  taskList(): Promise<ServiceResult<import('./tasks').TaskRecord[]>>
  taskGet(id:string): Promise<ServiceResult<import('./tasks').TaskRecord>>
  taskControl(id:string): Promise<ServiceResult<{id:string;state:string}>>
  taskExport(id:string): Promise<ServiceResult<{exported:boolean}>>
  history(): Promise<ServiceResult>
  pin(id: string): Promise<ServiceResult>
  exportAnalysis(value: ExportAnalysisRequest): Promise<ServiceResult>
  createImaging(): Promise<ProjectResult>
  create(template?: ProjectTemplateId): Promise<ProjectResult>
  edit(value: { instanceId: string; position: [number, number, number] }): Promise<ProjectResult>
  analyze(value: import('../main/science').AnalysisRequest): Promise<ServiceResult>
  run(): Promise<ServiceResult>
  environment(): Promise<ServiceResult>
  setup(): Promise<ServiceResult>
  updates(): Promise<ServiceResult<UpdateStatus>>
  prepareCandidate(): Promise<ServiceResult<RuntimeCandidateManifest>>
  validateCandidate(envId: string): Promise<ServiceResult<RuntimeCandidateManifest>>
  activateCandidate(envId: string): Promise<ServiceResult<RuntimeEnvironmentRef>>
  rollbackEnvironment(): Promise<ServiceResult<RuntimeEnvironmentRef>>
  onProgress(listener: (text: string) => void): () => void
  open(): Promise<ProjectResult>
  save(): Promise<ProjectResult>
  saveAs(): Promise<ProjectResult>
  onChanged(listener: (result: ProjectResult) => void): () => void
}
export type ServiceResult<T = unknown> = { status: 'ok'; value: T } | { status: 'error'; message: string; code?: 'BUSY' }
