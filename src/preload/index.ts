import { contextBridge, ipcRenderer } from 'electron'
import { channels, type ProjectBridge, type ProjectResult } from '../shared/contracts'

const bridge: ProjectBridge = Object.freeze({
  getLocale: () => ipcRenderer.invoke(channels.localeGet),
  setLocale: (locale: import('../shared/i18n').Locale) => ipcRenderer.invoke(channels.localeSet, locale),
  appUpdate: (value: import('../shared/release-advisory').AppUpdateRequest) => ipcRenderer.invoke(channels.appUpdate, value),
  onAppUpdateEvent: (listener: (packet: import('../shared/release-advisory').AppUpdateEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, packet: import('../shared/release-advisory').AppUpdateEvent) => listener(packet)
    ipcRenderer.on(channels.appUpdateEvent, handler)
    return () => { ipcRenderer.removeListener(channels.appUpdateEvent, handler) }
  },
  agent: (value: import('../shared/agent').AgentRequest) => ipcRenderer.invoke(channels.agent, value),
  onAgentEvent: (listener: (packet: import('../shared/agent').AgentStreamPacket) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, packet: import('../shared/agent').AgentStreamPacket) => listener(packet)
    ipcRenderer.on(channels.agentEvent, handler)
    return () => { ipcRenderer.removeListener(channels.agentEvent, handler) }
  },
  optimize:(value:import('../shared/optimization').OptimizeRequest)=>ipcRenderer.invoke(channels.optimize,value),
  interop:(value:import('../shared/interop').InteropRequest)=>ipcRenderer.invoke(channels.interop,value),
  importResource:(value:{name:string})=>ipcRenderer.invoke(channels.importResource,value),
  exportPortable:()=>ipcRenderer.invoke(channels.exportPortable),
  importPortable:()=>ipcRenderer.invoke(channels.importPortable),
  editModel: (value: import('../shared/model-editor').ModelEdit) => ipcRenderer.invoke(channels.editModel, value),
  undo: () => ipcRenderer.invoke(channels.undo),
  redo: () => ipcRenderer.invoke(channels.redo),
  resources: () => ipcRenderer.invoke(channels.resources),
  taskList: () => ipcRenderer.invoke(channels.taskList),
  taskGet: (id:string) => ipcRenderer.invoke(channels.taskGet,id),
  taskControl: (id:string) => ipcRenderer.invoke(channels.taskControl,id),
  taskExport: (id:string) => ipcRenderer.invoke(channels.taskExport,id),
  history: () => ipcRenderer.invoke(channels.history),
  pin: (id: string) => ipcRenderer.invoke(channels.pin,id),
  exportAnalysis: (value: import('../shared/contracts').ExportAnalysisRequest) => ipcRenderer.invoke(channels.exportAnalysis,value),
  createImaging: () => ipcRenderer.invoke(channels.createImaging),
  create: (template?: import('../shared/project').ProjectTemplateId) => template === undefined ? ipcRenderer.invoke(channels.create) : ipcRenderer.invoke(channels.create, template),
  edit: (value: { instanceId: string; position: [number, number, number] }) => ipcRenderer.invoke(channels.edit, value),
  analyze: (value: import('../main/science').AnalysisRequest) => ipcRenderer.invoke(channels.analyze, value),
  run: () => ipcRenderer.invoke(channels.run),
  environment: () => ipcRenderer.invoke(channels.environment),
  setup: () => ipcRenderer.invoke(channels.setup),
  updates: () => ipcRenderer.invoke(channels.updates),
  prepareCandidate: () => ipcRenderer.invoke(channels.prepareCandidate),
  validateCandidate: (envId: string) => ipcRenderer.invoke(channels.validateCandidate, envId),
  activateCandidate: (envId: string) => ipcRenderer.invoke(channels.activateCandidate, envId),
  rollbackEnvironment: () => ipcRenderer.invoke(channels.rollbackEnvironment),
  onProgress: (listener: (text: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, text: string) => listener(text)
    ipcRenderer.on(channels.progress, handler)
    return () => { ipcRenderer.removeListener(channels.progress, handler) }
  },
  open: () => ipcRenderer.invoke(channels.open),
  save: () => ipcRenderer.invoke(channels.save),
  saveAs: () => ipcRenderer.invoke(channels.saveAs),
  onChanged: (listener: (result: ProjectResult) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, result: ProjectResult) => listener(result)
    ipcRenderer.on(channels.changed, handler)
    return () => { ipcRenderer.removeListener(channels.changed, handler) }
  }
})
contextBridge.exposeInMainWorld('project', bridge)
