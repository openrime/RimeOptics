import { Optimization } from './optimization'
import { ToleranceService } from './tolerance'
import { EngineeringSuiteService } from './engineering-suite'
import { DesignTreeService } from './design-tree'
import { validateOptimizeRequest } from '../shared/optimization'
import { Interop } from './interop'
import { validateInterop } from '../shared/interop'
import { AgentService } from './agent-service'
import { createResilientElectronFetch } from './agent-backend'
import { extractAgentErrorMessage, validateAgentRequest, type AgentStreamPacket } from '../shared/agent'
import { DesktopUpdaterService, createElectronNetTransport, resolveReleaseAdvisoryConfig } from './desktop-updater'
import { validateAppUpdateRequest, type AppUpdateEvent } from '../shared/release-advisory'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, safeStorage, session, shell } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { analysisSvg, prototypeLayoutSvg, sweepStudySvg, toleranceStudySvg } from './science-export'
import { join, dirname, basename, extname } from 'node:path'
import { defaultTemplateFilename, validateTemplateId, type ProjectTemplateId } from '../shared/project'
import { exportPortable, validatePortable, validateSaveAsManifest, saveAsWithResources } from './portable-project'
import { resourceReferences, importDeclaredResource, inspectResources } from './project-resources'
import { pathToFileURL } from 'node:url'
import { channels, type ProjectResult } from '../shared/contracts'
import { ProjectStore } from './project-store'
import { isTrustedInvocation } from './security'
import { Engine, terminateActiveProcesses } from './engine'
import { createQuitCoordinator } from './quit-coordinator'
import { Workspace } from './workspace'
import { validateEdit } from './native-edit'
import { OperationHistory } from './operation-history'
import { atomicWrite } from './project-store'
import { isLocale, type Locale } from '../shared/i18n'
import { readFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { nativeText, createLocalePersistence } from './native-i18n'
let operations: OperationHistory
let workspace: Workspace
let agentService: AgentService | undefined
let desktopUpdater: DesktopUpdaterService | undefined

let window: BrowserWindow | null = null
let busy = false
const emitAgentPacket = (packet: AgentStreamPacket) => {
  if (window && !window.isDestroyed()) window.webContents.send(channels.agentEvent, packet)
}
const emitAppUpdateEvent = (packet: AppUpdateEvent) => {
  if (window && !window.isDestroyed()) window.webContents.send(channels.appUpdateEvent, packet)
}
const notifyAgentState = () => {
  if (!agentService || !window || window.isDestroyed()) return
  void agentService.onExternalProjectSwitch().then(() => agentService?.getState()).then(view => {
    if (view) emitAgentPacket({ kind: 'state', view })
  }).catch(() => {})
}
const store = new ProjectStore()
let appUrl = ''
let locale: Locale = 'zh-CN'
const localeFile = join(app.getPath('userData'), 'preferences.json')
async function persistLocale(value: Locale): Promise<void> {
  await mkdir(dirname(localeFile), { recursive: true })
  await atomicWrite(localeFile, Buffer.from(JSON.stringify({ locale: value })))
}
const persistLocaleOrdered = createLocalePersistence(persistLocale)
const t = (key: Parameters<typeof nativeText>[1], values?: Record<string, string>) => nativeText(locale, key, values)
async function loadLocale(): Promise<Locale> {
  try { const value = JSON.parse(await readFile(localeFile, 'utf8')).locale; return isLocale(value) ? value : 'zh-CN' } catch { return 'zh-CN' }
}
function suggestNewDestination(baseDir: string | undefined, filename: string): string {
  if (!baseDir) return filename
  const ext = extname(filename) || '.json'
  const stem = filename.slice(0, filename.length - ext.length)
  for (let attempt = 1; attempt <= 99; attempt++) {
    const candidate = join(baseDir, attempt === 1 ? `${stem}${ext}` : `${stem}-${attempt}${ext}`)
    if (!existsSync(candidate) && !existsSync(`${candidate}.notices.json`) && !existsSync(`${candidate}.resources.json`)) return candidate
  }
  return join(baseDir, filename)
}

function formatFileError(error: unknown, tFn: typeof t): { message: string; code?: 'RUNTIME_UNAVAILABLE' | 'FILE_EXISTS' } {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'EEXIST') return { message: tFn('error.fileExists'), code: 'FILE_EXISTS' }
  if (code === 'EACCES' || code === 'EPERM') return { message: tFn('error.filePermission', { code }) }
  if (code === 'ENOSPC') return { message: tFn('error.diskFull') }
  if (code) return { message: tFn('error.fileGeneric', { code }) }
  const msg = error instanceof Error ? error.message : 'File operation failed.'
  if (/private runtime|Runtime validation failed|Runtime package metadata/i.test(msg)) {
    return { message: tFn('error.runtimeNotReady'), code: 'RUNTIME_UNAVAILABLE' }
  }
  return { message: msg }
}

type Action = 'create' | 'createImaging' | 'open' | 'save' | 'saveAs' | 'exportPortable' | 'importPortable'
const run = (action: Action, template?: ProjectTemplateId) => { void perform(action, template).then(result => { if (window && !window.isDestroyed()) window.webContents.send(channels.changed, result) }) }
async function perform(action: Action, requestedTemplate?: ProjectTemplateId): Promise<ProjectResult> {
  if (!window || busy) return { status: 'error', message: t('error.busyFile') }
  busy = true
  const progress = (text: string) => { if (window && !window.isDestroyed()) window.webContents.send(channels.progress, text) }
  try {
    if(action==='importPortable') {
      const chosen=await dialog.showOpenDialog(window,{title:t('dialog.importPortable'),properties:['openDirectory']})
      if(chosen.canceled||!chosen.filePaths[0])return {status:'cancelled'}
      return {status:'ok',project:await store.load(await validatePortable(chosen.filePaths[0])),action:'opened'}
    }
    if(action==='exportPortable') {
      if(!store.loaded)throw new Error(t('error.openProject'))
      const chosen=await dialog.showSaveDialog(window,{title:t('dialog.exportPortable'),defaultPath:suggestNewDestination(dirname(store.path!), 'project.rimeoptics')})
      if(chosen.canceled||!chosen.filePath)return {status:'cancelled'}
      const consent=await dialog.showMessageBox(window,{type:'question',buttons:[t('dialog.cancel'),'Copy native JSON, declared resources and run metadata'],defaultId:0,cancelId:0,message:t('dialog.portableQuestion'),detail:t('dialog.portableDetail')})
      if(consent.response!==1)return {status:'cancelled'}
      await exportPortable(dirname(store.path!),store.bytes(),chosen.filePath,basename(store.path!))
      return {status:'ok',project:store.snapshot(),action:'saved'}
    }
    if (action === 'create' || action === 'createImaging') {
      const template: ProjectTemplateId = action === 'createImaging' ? 'sensor_imaging' : validateTemplateId(requestedTemplate)
      // Verify the private Python runtime BEFORE opening an OS save dialog.
      await workspace.engine.doctor()
      const baseDir = store.path ? dirname(store.path) : undefined
      const defaultName = defaultTemplateFilename(template)
      const title = template === 'sensor_imaging'
        ? t('dialog.createImaging')
        : template === 'beam_expander'
          ? t('dialog.createBeam')
          : t('dialog.createTemplate', { template })
      const selected = await dialog.showSaveDialog(window, { title, defaultPath: suggestNewDestination(baseDir, defaultName), filters: [{ name: t('dialog.nativeProject'), extensions: ['json'] }] })
      if (selected.canceled || !selected.filePath) return { status: 'cancelled' }
      return { status: 'ok', project: await workspace.create(selected.filePath, template, progress), action: 'opened' }
    }
    if (action === 'open') {
      const selected = await dialog.showOpenDialog(window, {
        title: t('dialog.openProject'), properties: ['openFile'],
        filters: [{ name: t('dialog.projectJson'), extensions: ['json'] }]
      })
      if (selected.canceled || !selected.filePaths[0]) return { status: 'cancelled' }
      try { await validateSaveAsManifest(dirname(selected.filePaths[0]),basename(selected.filePaths[0])) } catch(e) {if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
      return { status: 'ok', project: await store.load(selected.filePaths[0]), action: 'opened' }
    }
    if (!store.loaded) return { status: 'error', message: t('error.openProject') }
    let path: string | undefined
    if (action === 'saveAs') {
      const selected = await dialog.showSaveDialog(window, {
        title: t('dialog.saveProject'), defaultPath: store.path,
        filters: [{ name: t('dialog.projectJson'), extensions: ['json'] }]
      })
      if (selected.canceled || !selected.filePath) return { status: 'cancelled' }
      path = selected.filePath
    }
    if (path && path !== store.path && resourceReferences(store.snapshot().text).length) {
      const consent = await dialog.showMessageBox(window, { type:'question', buttons:[t('dialog.cancel'),`${t('dialog.copy')} referenced FILE resources`], defaultId:0, cancelId:0, message:t('dialog.copyResources'), detail:t('dialog.copyResourcesDetail') })
      if (consent.response !== 1) return {status:'cancelled'}
      const references=resourceReferences(store.snapshot().text)
      if(references.some(r=>[basename(path!).toLowerCase(),`${basename(path!)}.resources.json`.toLowerCase()].includes(r.name.toLowerCase()))) throw new Error('Project or manifest destination conflicts with a FILE resource name.')
      const project=await saveAsWithResources(dirname(store.path!),dirname(path),basename(path),store.bytes(),manifest=>{const release=store.prepareSaveAs(path,manifest);return store.save(path,manifest).finally(release)})
      return {status:'ok',project:project as Awaited<ReturnType<typeof store.save>>,action:'saved'}
    }
    return { status: 'ok', project: await store.save(path), action: 'saved' }
  } catch (error) {
    const formatted = formatFileError(error, t)
    return { status: 'error', ...formatted }
  } finally {
    busy = false
    notifyAgentState()
  }
}
const appIconPath = join(__dirname, '../../docs/images/rimeoptics-icon.png')
if (process.platform === 'win32') app.setAppUserModelId('org.rimeoptics.desktop')

function createWindow(): void {
  appUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL).href : pathToFileURL(join(__dirname, '../renderer/index.html')).href
  const icon = nativeImage.createFromPath(appIconPath)
  window = new BrowserWindow({
    width: 1440, height: 940, minWidth: 680, minHeight: 600, show: false,
    backgroundColor: '#101721', title: 'RimeOptics',
    ...(icon.isEmpty() ? {} : { icon }),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, webSecurity: true }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => { event.preventDefault() })
  window.webContents.on('will-attach-webview', event => { event.preventDefault() })
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => { window = null })
  void window.loadURL(appUrl)
}

void app.whenReady().then(async () => {
  locale = await loadLocale()
  ipcMain.handle(channels.localeGet, event => {
    if (!window || !isTrustedInvocation(event.sender.id, window.webContents.id, event.senderFrame === window.webContents.mainFrame, event.senderFrame?.url ?? '', appUrl, [])) return 'zh-CN'
    return locale
  })
  ipcMain.handle(channels.localeSet, async (event, ...args: unknown[]) => {
    if (!window || !isTrustedInvocation(event.sender.id, window.webContents.id, event.senderFrame === window.webContents.mainFrame, event.senderFrame?.url ?? '', appUrl, []) || args.length !== 1 || !isLocale(args[0])) throw new Error(t('error.locale'))
    const nextLocale = args[0]
    await persistLocaleOrdered(nextLocale)
    locale = nextLocale
    buildMenu()
    return locale
  })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const packagedExecutable = app.isPackaged && process.env.PORTABLE_EXECUTABLE_FILE
    ? process.env.PORTABLE_EXECUTABLE_FILE
    : process.execPath
  const electronFetch: typeof globalThis.fetch = (input, init) => net.fetch(String(input), init)
  workspace = new Workspace(store, new Engine(packagedExecutable, process.resourcesPath, !app.isPackaged, process.cwd(), !app.isPackaged ? process.env.RIMEOPTICS_DEV_RUNTIME : undefined, electronFetch))
  operations = new OperationHistory(store, workspace.engine)
  const optimization=new Optimization(workspace)
  const tolerance=new ToleranceService(workspace)
  const engineering=new EngineeringSuiteService(workspace)
  const designTree=new DesignTreeService(workspace)
  ipcMain.handle(channels.optimize,async(event,...args:unknown[])=>{
    if(!window||!isTrustedInvocation(event.sender.id,window.webContents.id,event.senderFrame===window.webContents.mainFrame,event.senderFrame?.url??'',appUrl,[])||args.length!==1)return {status:'error',message:t('error.denied')}
    if(busy)return {status:'error',code:'BUSY',message:'Another operation is in progress.'}
    busy=true
    const progress=(text:string)=>{if(window&&!window.isDestroyed())window.webContents.send(channels.progress,text)}
    try{
      const v=validateOptimizeRequest(args[0])
      if(v.kind==='toleranceDefault')return {status:'ok' as const,value:tolerance.defaultConfig(v.tier)}
      if(v.kind==='toleranceRead')return {status:'ok' as const,value:await tolerance.read(v.taskId)}
      if(v.kind==='sweepRead')return {status:'ok' as const,value:await engineering.readSweep(v.taskId)}
      if(v.kind==='genericOptimizeRead')return {status:'ok' as const,value:await engineering.readGenericOptimize(v.taskId)}
      if(v.kind==='nodeTree'&&v.request.action==='status')return {status:'ok' as const,value:await designTree.status()}
      return await operations.run(`optimization:${v.kind}`,async()=>{
        if(v.kind==='sensitivityRun')return {status:'ok' as const,value:await tolerance.runSensitivity(v.config,progress)}
        if(v.kind==='toleranceRun')return {status:'ok' as const,value:await tolerance.runTolerance(v.config,progress)}
        if(v.kind==='toleranceIntervene')return {status:'ok' as const,value:await tolerance.runIntervention(v.toleranceTaskId,progress)}
        if(v.kind==='dfxRun')return {status:'ok' as const,value:await engineering.runDfx(v.configuration,progress)}
        if(v.kind==='sweepRun')return {status:'ok' as const,value:await engineering.runSweep(v.config,progress)}
        if(v.kind==='genericOptimizeRun')return {status:'ok' as const,value:await engineering.runGenericOptimize(v.config,progress)}
        if(v.kind==='genericOptimizeAdopt')return {status:'ok' as const,project:await engineering.adoptGenericOptimize(v.taskId),action:'saved' as const}
        if(v.kind==='assemblyPlanRun')return {status:'ok' as const,value:await engineering.runAssemblyPlan(v.options,progress)}
        if(v.kind==='linearNetworkRun')return {status:'ok' as const,value:await engineering.exportLinearNetwork(v.options,progress)}
        if(v.kind==='nodeTree'){
          if(v.request.action==='checkout'){
            return {status:'ok' as const,project:await designTree.checkoutToActiveProject(v.request.ref,progress),action:'saved' as const}
          }
          return {status:'ok' as const,value:await designTree.handle(v.request,progress)}
        }
        if(v.kind==='adopt')return {status:'ok' as const,project:await optimization.adopt(v.taskId),action:'saved' as const}
        if(v.kind==='studyCandidates')return {status:'ok' as const,value:await optimization.studyCandidates(v.candidates,v.targets,v.planOnly)}
        if(v.kind==='studyRun')return {status:'ok' as const,value:await optimization.studyRun(v.studyId,v.workers,v.resume)}
        if(v.kind==='studyStatus'||v.kind==='studyAggregate')return {status:'ok' as const,value:await optimization.studyRead(v.studyId,v.kind==='studyStatus'?'status':'aggregate')}
        return {status:'ok' as const,value:v.kind==='load'?await optimization.load():v.kind==='run'?await optimization.run(v.spec):await optimization.read((v as {kind:'read';taskId:string}).taskId)}
      },v.kind!=='adopt'&&v.kind!=='genericOptimizeAdopt'&&!(v.kind==='nodeTree'&&v.request.action==='checkout')&&v.kind!=='read'&&v.kind!=='studyStatus'&&v.kind!=='studyAggregate')
    }catch(e){return {status:'error',message:e instanceof Error?e.message:'Optimization failed.'}}finally{busy=false;notifyAgentState()}
  })
  const interop=new Interop(workspace.engine)
  ipcMain.handle(channels.interop,async(event,...args:unknown[])=>{
    if(!window||!isTrustedInvocation(event.sender.id,window.webContents.id,event.senderFrame===window.webContents.mainFrame,event.senderFrame?.url??'',appUrl,[])||args.length!==1)return {status:'error',message:t('error.denied')}
    if(busy)return {status:'error',code:'BUSY' as const,message:'Another operation is in progress.'}
    busy=true
    try{
      const v=validateInterop(args[0])
      if(v.kind==='discover')return {status:'ok',value:await interop.discover()}
      if(v.kind==='search')return {status:'ok',value:await interop.search(v)}
      if(v.kind==='compareLenses')return {status:'ok',value:await interop.compareLenses(v.refs,v.fields)}
      if(v.kind==='interopCatalog')return {status:'ok',value:await interop.interopCatalog(v.entryId)}
      if(v.kind==='modulatorCatalog')return {status:'ok',value:await interop.modulatorCatalog(v.profileName,v.wavelengthNm)}
      if(v.kind==='inspect')return {status:'ok',value:await interop.lens(v.id,v.configuration)}
      if(v.kind==='case')return {status:'ok',value:await interop.case(v.id)}
      if(v.kind==='import'){
        const chosen=await dialog.showOpenDialog(window,{title:t('dialog.audit'),properties:['openFile'],filters:[{name:'Sequential prescription subset (ZMX / SEQ / LEN / CSV)',extensions:['zmx','seq','len','csv']}]})
        if(chosen.canceled||!chosen.filePaths[0])return {status:'cancelled'}
        return {status:'ok',value:await interop.importPrescription(chosen.filePaths[0])}
      }
      if(v.kind==='saveNative'){
        const preview=interop.get(v.token).preview
        const baseDir=store.path?dirname(store.path):undefined
        const chosen=await dialog.showSaveDialog(window,{title:t('dialog.saveNativeJson'),defaultPath:suggestNewDestination(baseDir,`${preview.kind}-preview.json`),filters:[{name:t('dialog.nativeProject'),extensions:['json']}]})
        if(chosen.canceled||!chosen.filePath)return {status:'cancelled'}
        const path=await interop.saveNative(v.token,chosen.filePath)
        return {status:'ok',value:{saved:true,name:basename(path)}}
      }
      if(v.kind==='copy'){
        const preview=interop.get(v.token).preview
        const baseDir=store.path?dirname(store.path):undefined
        const consent=await dialog.showMessageBox(window,{type:'warning',buttons:[t('dialog.cancel'),'Accept audit and copy to NEW project'],defaultId:0,cancelId:0,message:t('dialog.auditQuestion'),detail:JSON.stringify(preview.details,null,2).slice(0,12000)+'\nReview the full audit in Resources first. Unknown evidence is UNCONFIRMED. No third-party compatibility claim. The current file is never overwritten.'})
        if(consent.response!==1)return {status:'cancelled'}
        const chosen=await dialog.showSaveDialog(window,{title:t('dialog.copyResource'),defaultPath:suggestNewDestination(baseDir,'resource-project.json'),filters:[{name:t('dialog.nativeProject'),extensions:['json']}]})
        if(chosen.canceled||!chosen.filePath)return {status:'cancelled'}
        const path=await interop.publish(v.token,chosen.filePath)
        const loaded = await store.load(path)
        notifyAgentState()
        return {status:'ok',project:loaded,action:'opened'}
      }
      if(!store.loaded)throw new Error(t('error.openProject'))
      const doc=JSON.parse(store.snapshot().text)
      if(v.configuration&&!doc.configurations?.some((c:any)=>c.configuration_id===v.configuration))throw new Error('Unknown native configuration.')
      const tolCtx=v.format==='tolerance-report'?await tolerance.resolveStudyForExport(v.toleranceTaskId,v.sensitivityTaskId):undefined
      const chosen=await dialog.showSaveDialog(window,{title:'Export subset + loss audit to NEW directory',defaultPath:suggestNewDestination(dirname(store.path!),`export-${v.format}`)})
      if(chosen.canceled||!chosen.filePath)return {status:'cancelled'}
      return {status:'ok',value:await interop.exportProject(store.path!,store.bytes(),chosen.filePath,v.format,v.configuration,tolCtx)}
    }catch(e){
      const code=(e as NodeJS.ErrnoException)?.code
      if(code)return {status:'error',message:formatFileError(e,t).message}
      return {status:'error',message:e instanceof Error?e.message:'Interop failed.'}
    }finally{busy=false}
  })
  for (const action of ['create', 'createImaging', 'open', 'save', 'saveAs', 'exportPortable', 'importPortable'] as const) {
    ipcMain.handle(channels[action], (event, ...args: unknown[]) => {
      const validArgs = action === 'create' ? args.length <= 1 : args.length === 0
      if (!window || !validArgs || !isTrustedInvocation(event.sender.id, window.webContents.id,
        event.senderFrame === window.webContents.mainFrame, event.senderFrame?.url ?? '', appUrl, [])) {
        return { status: 'error', message: 'File request denied.' } satisfies ProjectResult
      }
      let template: ProjectTemplateId | undefined
      if (action === 'create' && args.length === 1) {
        try { template = validateTemplateId(args[0]) } catch (error) { return { status: 'error', message: error instanceof Error ? error.message : 'Invalid project template.' } satisfies ProjectResult }
      }
      return perform(action, template)
    })
  }
  const trusted=(event: Electron.IpcMainInvokeEvent)=>!!window&&isTrustedInvocation(event.sender.id,window.webContents.id,event.senderFrame===window.webContents.mainFrame,event.senderFrame?.url??'',appUrl,[])
  agentService = new AgentService({
    workspace,
    operations,
    interop,
    optimization,
    tolerance,
    engineering,
    designTree,
    providerConfigPath: join(app.getPath('userData'), 'agent-providers.json'),
    cipher: {
      isAvailable: () => typeof safeStorage.isAsyncEncryptionAvailable === 'function'
        ? safeStorage.isAsyncEncryptionAvailable()
        : safeStorage.isEncryptionAvailable(),
      encrypt: async plainText => {
        const buf = typeof safeStorage.encryptStringAsync === 'function'
          ? await safeStorage.encryptStringAsync(plainText)
          : safeStorage.encryptString(plainText)
        return buf.toString('base64')
      },
      decrypt: async cipherTextBase64 => {
        const buf = Buffer.from(cipherTextBase64, 'base64')
        if (typeof safeStorage.decryptStringAsync === 'function') {
          const decrypted = await safeStorage.decryptStringAsync(buf)
          return decrypted.result
        }
        return safeStorage.decryptString(buf)
      },
    },
    fetchImpl: createResilientElectronFetch({
      primaryFetch: (input, init) => net.fetch(String(input), init),
      resolveProxy: url => session.defaultSession.resolveProxy(url),
    }),
    getLocale: () => locale,
    acquireBusy: () => { if (busy) return false; busy = true; return true },
    releaseBusy: () => { busy = false },
    emitPacket: emitAgentPacket,
    emitProjectChanged: result => { if (window && !window.isDestroyed()) window.webContents.send(channels.changed, result) },
    emitProgress: text => { if (window && !window.isDestroyed()) window.webContents.send(channels.progress, text) },
    promptNewProjectPath: async suggestedFilename => {
      if (!window || window.isDestroyed()) return null
      const baseDir = store.path ? dirname(store.path) : homedir()
      const chosen = await dialog.showSaveDialog(window, {
        title: t('dialog.saveProject'),
        defaultPath: suggestNewDestination(baseDir, suggestedFilename),
        filters: [{ name: t('dialog.nativeProject'), extensions: ['json'] }],
      })
      if (chosen.canceled || !chosen.filePath) return null
      return chosen.filePath
    },
  })
  ipcMain.handle(channels.agent, async (event, ...args: unknown[]) => {
    if (!trusted(event) || args.length !== 1 || !agentService) return { status: 'error', message: t('error.denied') }
    try {
      const req = validateAgentRequest(args[0])
      return { status: 'ok', value: await agentService.handle(req) }
    } catch (e) {
      const code = (e as { code?: string })?.code
      return { status: 'error', message: extractAgentErrorMessage(e, 'Agent request failed.'), ...(code === 'BUSY' ? { code: 'BUSY' as const } : {}) }
    }
  })
  const readPackagedAdvisory = async () => {
    const pkg = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8')) as {
      rimeopticsReleaseAdvisory?: unknown
    }
    return resolveReleaseAdvisoryConfig({
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
      portableExecutableFile: process.env.PORTABLE_EXECUTABLE_FILE,
      rawAdvisory: pkg.rimeopticsReleaseAdvisory,
      envBuiltAt: process.env.RIMEOPTICS_UPDATE_BUILT_AT,
    })
  }
  desktopUpdater = new DesktopUpdaterService({
    getCurrentVersion: () => app.getVersion(),
    getProductName: () => 'RimeOptics',
    getConfig: readPackagedAdvisory,
    getExecutablePath: () => process.execPath,
    getPortableExecutablePath: () => (app.isPackaged ? process.env.PORTABLE_EXECUTABLE_FILE : undefined),
    transport: createElectronNetTransport(net),
    openExternal: url => shell.openExternal(url),
    emitProgress: progress => emitAppUpdateEvent({ kind: 'progress', progress }),
    prepareForInstall: async () => {
      if (store.loaded) {
        await store.save()
      }
    },
    exitApp: () => app.exit(0),
  })
  ipcMain.handle(channels.appUpdate, async (event, ...args: unknown[]) => {
    if (!trusted(event) || args.length !== 1 || !desktopUpdater) return { status: 'error', message: t('error.denied') }
    try {
      const req = validateAppUpdateRequest(args[0])
      if (req.kind === 'install') {
        if (busy) return { status: 'error', code: 'BUSY', message: 'Another operation is in progress.' }
        busy = true
        try {
          return { status: 'ok', value: await desktopUpdater.handle(req) }
        } finally {
          busy = false
        }
      }
      return { status: 'ok', value: await desktopUpdater.handle(req) }
    } catch (e) {
      return { status: 'error', message: e instanceof Error ? e.message : 'Update operation failed.' }
    }
  })
  ipcMain.handle(channels.taskList, async (event, ...args: unknown[]) => { if (!trusted(event) || args.length) return {status:'error',message:t('error.denied')}; try { return {status:'ok',value:(await operations.current()).list().map(r=>({...r,cancellable:operations.cancellable(r.id)}))} } catch(e) { return {status:'error',message:e instanceof Error?e.message:'Task list failed.'} } })
  ipcMain.handle(channels.taskGet, async (event, ...args: unknown[]) => { try { if(!trusted(event)||args.length!==1)throw Error(t('error.denied')); return {status:'ok',value:await operations.detail(args[0])} } catch(e) { return {status:'error',message:e instanceof Error?e.message:'Invalid task.'} } })
  ipcMain.handle(channels.taskExport, async (event, ...args: unknown[]) => { try { if(!trusted(event)||args.length!==1)throw Error(t('error.denied')); const id=args[0];if(typeof id!=='string')throw Error('Invalid task id.'); const value=(await operations.current()).exportRecord(id); const chosen=await dialog.showSaveDialog(window!,{title:t('dialog.exportTask'),defaultPath:`task-${id.slice(0,8)}.json`,filters:[{name:'JSON',extensions:['json']}]});if(!chosen.canceled&&chosen.filePath){const {lstat}=await import('node:fs/promises');try{const stat=await lstat(chosen.filePath);if(stat.isSymbolicLink()||!stat.isFile())throw Error(t('dialog.destinationRegular'))}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}await atomicWrite(chosen.filePath,Buffer.from(JSON.stringify(value,null,2)))}return {status:'ok',value:{exported:!chosen.canceled}} } catch(e) { return {status:'error',message:e instanceof Error?e.message:'Export failed.'} } })
  ipcMain.handle(channels.taskControl, async (event, ...args: unknown[]) => { if(!trusted(event)||args.length!==1)return {status:'error',message:t('error.denied')};try{return {status:'ok',value:await operations.cancel(args[0])}}catch(e){return {status:'error',message:e instanceof Error?e.message:'Cancellation failed.'}} })
  for (const action of ['importResource', 'editModel', 'undo', 'redo', 'resources', 'edit', 'analyze', 'run', 'environment', 'setup', 'updates', 'prepareCandidate', 'validateCandidate', 'activateCandidate', 'rollbackEnvironment', 'history', 'pin', 'exportAnalysis'] as const) {
    ipcMain.handle(channels[action], async (event, ...args: unknown[]) => {
      const oneArgument = action === 'importResource' || action === 'editModel' || action === 'edit' || action === 'analyze' || action === 'pin' || action === 'exportAnalysis' || action === 'validateCandidate' || action === 'activateCandidate'
      if (!window || !isTrustedInvocation(event.sender.id, window.webContents.id, event.senderFrame === window.webContents.mainFrame, event.senderFrame?.url ?? '', appUrl, []) || args.length !== (oneArgument ? 1 : 0)) return { status: 'error', message: t('error.denied') }
      if (busy) return { status: 'error', code: 'BUSY', message: 'Another operation is in progress.' }
      busy = true
      const progress = (text: string) => { if (window && !window.isDestroyed()) window.webContents.send(channels.progress, text) }
      try {
        if (action === 'history' || action === 'pin') return { status:'ok', value:await workspace.history(action==='pin'?args[0]:undefined) }
        if (action === 'prepareCandidate') {
          if (workspace.engine.currentEnvironment()) throw new Error('Candidate preparation is unavailable while an operation is active.')
        }
        if (action === 'validateCandidate' || action === 'activateCandidate') {
          if (typeof args[0] !== 'string' || !/^[a-f0-9-]{36}$/.test(args[0])) throw new Error('Invalid candidate environment identity.')
          if (action === 'validateCandidate') {
            const manifest = await workspace.engine.state.manifest(workspace.engine.state.candidateRoot(args[0]))
            if (manifest.state === 'validated' && manifest.switchable) return { status: 'ok', value: manifest }
          }
        }
        if (action === 'exportAnalysis') {
          const v=args[0] as any
          if(!v||typeof v!=='object'||Array.isArray(v)) throw new Error('Invalid export request.')
          if(v.kind==='layoutSvg'){
            const allowed=new Set(['kind','taskId','configuration','multiConfig','theme','showDimensions','showCallouts','showRays'])
            if(Object.keys(v).some(k=>!allowed.has(k))) throw new Error('Invalid layout SVG export request.')
            if(!store.loaded) throw new Error(t('error.openProject'))
            if(v.theme!==undefined&&v.theme!=='light'&&v.theme!=='dark') throw new Error('Invalid SVG theme.')
            if(v.configuration!==undefined&&(typeof v.configuration!=='string'||v.configuration.length>128||/[\x00-\x1f/\\]/.test(v.configuration))) throw new Error('Invalid configuration.')
            const snap=store.snapshot()
            const inputSha256=createHash('sha256').update(store.bytes()).digest('hex')
            const content=prototypeLayoutSvg({
              projectText:snap.text,
              projectName:snap.name,
              inputSha256,
              runReport:workspace.currentRunReport(),
              configuration:v.configuration,
              multiConfig:v.multiConfig===true,
              theme:v.theme??'light',
              showDimensions:v.showDimensions!==false,
              showCallouts:v.showCallouts!==false,
              showRays:v.showRays!==false,
            })
            const stem=(snap.name.replace(/\.json$/i,'')||'optical-layout')+(v.multiConfig?'-multiconfig':'-prototype')
            const chosen=await dialog.showSaveDialog(window,{title:t('dialog.exportLayoutSvg'),defaultPath:suggestNewDestination(store.path?dirname(store.path):undefined,`${stem}.svg`),filters:[{name:'SVG',extensions:['svg']}]})
            if(!chosen.canceled&&chosen.filePath){
              try{const stat=await lstat(chosen.filePath);if(stat.isSymbolicLink()||!stat.isFile())throw Error(t('dialog.destinationRegular'))}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
              await atomicWrite(chosen.filePath,Buffer.from(content,'utf8'))
            }
            return {status:'ok',value:{exported:!chosen.canceled}}
          }
          if(v.kind==='toleranceSvg'){
            const allowed=new Set(['kind','taskId','theme','showCompensated'])
            if(Object.keys(v).some(k=>!allowed.has(k))||typeof v.taskId!=='string'||!/^[a-f0-9-]{36}$/.test(v.taskId)) throw new Error('Invalid tolerance SVG export request.')
            if(v.theme!==undefined&&v.theme!=='light'&&v.theme!=='dark') throw new Error('Invalid SVG theme.')
            const rep=await tolerance.read(v.taskId)
            const content=toleranceStudySvg(rep,{theme:v.theme??'light',showCompensated:v.showCompensated!==false})
            const chosen=await dialog.showSaveDialog(window,{title:t('dialog.exportToleranceSvg'),defaultPath:suggestNewDestination(store.path?dirname(store.path):undefined,`${rep.kind}-${v.taskId.slice(0,8)}.svg`),filters:[{name:'SVG',extensions:['svg']}]})
            if(!chosen.canceled&&chosen.filePath){
              try{const stat=await lstat(chosen.filePath);if(stat.isSymbolicLink()||!stat.isFile())throw Error(t('dialog.destinationRegular'))}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
              await atomicWrite(chosen.filePath,Buffer.from(content,'utf8'))
            }
            return {status:'ok',value:{exported:!chosen.canceled}}
          }
          if(v.kind==='sweepSvg'){
            const allowed=new Set(['kind','taskId','theme'])
            if(Object.keys(v).some(k=>!allowed.has(k))||typeof v.taskId!=='string'||!/^[a-f0-9-]{36}$/.test(v.taskId)) throw new Error('Invalid sweep SVG export request.')
            if(v.theme!==undefined&&v.theme!=='light'&&v.theme!=='dark') throw new Error('Invalid SVG theme.')
            const rep=await engineering.readSweep(v.taskId)
            const content=sweepStudySvg(rep,{theme:v.theme??'light'})
            const chosen=await dialog.showSaveDialog(window,{title:t('dialog.exportSweepSvg'),defaultPath:suggestNewDestination(store.path?dirname(store.path):undefined,`sweep-${rep.dimensions}d-${v.taskId.slice(0,8)}.svg`),filters:[{name:'SVG',extensions:['svg']}]})
            if(!chosen.canceled&&chosen.filePath){
              try{const stat=await lstat(chosen.filePath);if(stat.isSymbolicLink()||!stat.isFile())throw Error(t('dialog.destinationRegular'))}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
              await atomicWrite(chosen.filePath,Buffer.from(content,'utf8'))
            }
            return {status:'ok',value:{exported:!chosen.canceled}}
          }
          if(Object.keys(v).some(k=>!['id','format'].includes(k))||!['json','svg'].includes(v.format)) throw new Error('Invalid export request.')
          const answer=await workspace.analysisById(v.id)
          const content=v.format==='json'?JSON.stringify(answer,null,2):analysisSvg(answer)
          const chosen=await dialog.showSaveDialog(window,{title:t('dialog.exportAnalysis'),defaultPath:`analysis-${v.id}.${v.format}`,filters:[{name:'Analysis',extensions:[v.format]}]})
          if(!chosen.canceled&&chosen.filePath){
            try{const stat=await lstat(chosen.filePath);if(stat.isSymbolicLink()||!stat.isFile())throw Error(t('dialog.destinationRegular'))}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
            await atomicWrite(chosen.filePath,Buffer.from(content,'utf8'))
          }
          return {status:'ok',value:{exported:!chosen.canceled}}
        }
        if(action==='importResource') {
          const v=args[0] as any
          if(!v||Object.keys(v).join()!=='name'||typeof v.name!=='string'||!resourceReferences(store.snapshot().text).some(r=>r.name===v.name))throw new Error('Invalid declared resource mapping.')
          const chosen=await dialog.showOpenDialog(window,{title:`Select bytes for declared relative resource: ${v.name}`,properties:['openFile']})
          if(chosen.canceled||!chosen.filePaths[0])return {status:'ok',value:{cancelled:true}}
          const consent=await dialog.showMessageBox(window,{type:'question',buttons:[t('dialog.cancel'),`Copy/replace declared resource`],defaultId:0,cancelId:0,message:`Copy selected bytes into project-relative ${v.name}?`,detail:'Only a matching declared SHA-256 is accepted. Existing corrupt bytes may be replaced atomically; native references and project JSON stay unchanged.'})
          if(consent.response!==1)return {status:'ok',value:{cancelled:true}}
          return {status:'ok',value:await importDeclaredResource(dirname(store.path!),store.snapshot().text,v.name,chosen.filePaths[0])}
        }
        if (action === 'resources') return {status:'ok',value:await inspectResources(dirname(store.path!),store.snapshot().text)}
        if (action === 'undo' || action === 'redo') { const project = await store.travel(action); return {status:'ok',project,action:'saved'} }
        if (action === 'editModel') { const project = await workspace.editModel(args[0]); return {status:'ok',project,action:'saved'} }
        if (action === 'edit') { const project = await workspace.edit(validateEdit(args[0])); return { status: 'ok', project, action: 'saved' } }
        const envAction = action as string
        const executeAction = async (): Promise<unknown> => {
          if (envAction === 'analyze') return workspace.analyze(args[0], progress)
          if (envAction === 'run') { const report = await workspace.run(progress); agentService?.recordLatestRun(report); return report }
          if (envAction === 'setup') return workspace.engine.setup(progress)
          if (envAction === 'updates') return workspace.engine.updateStatus()
          if (envAction === 'prepareCandidate') return workspace.engine.prepareCandidate(progress)
          if (envAction === 'validateCandidate') return workspace.engine.validateCandidate(args[0] as string, progress)
          if (envAction === 'activateCandidate') return workspace.engine.activateCandidate(args[0] as string, false)
          if (envAction === 'rollbackEnvironment') return workspace.engine.rollback(false)
          return workspace.engine.doctor()
        }
        const trackedActions = ['run', 'analyze', 'setup', 'prepareCandidate', 'validateCandidate', 'activateCandidate', 'rollbackEnvironment', 'environment']
        const value = trackedActions.includes(envAction) ? await operations.run(envAction, executeAction, !['activateCandidate', 'rollbackEnvironment', 'environment'].includes(envAction)) : await executeAction()
        return { status: 'ok', value }
      } catch (e) { return { status: 'error', message: e instanceof Error ? e.message : 'Operation failed.' } }
      finally {
        busy = false
        if (['undo', 'redo', 'editModel', 'edit', 'run', 'setup', 'activateCandidate', 'rollbackEnvironment'].includes(action)) notifyAgentState()
      }
    })
  }
  buildMenu()
  createWindow()
  app.on('activate', () => { if (!window) createWindow() })
})
function buildMenu(): void {
  const english = locale === 'en'
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: english ? 'File' : '文件', submenu: [
      { label: english ? 'New sensor imaging example…' : '新建 Sensor 成像示例…', click: () => run('createImaging') },
      { label: english ? 'New beam expander…' : '新建扩束器…', accelerator: 'CmdOrCtrl+N', click: () => run('create') },
      { label: english ? 'Open Project…' : '打开项目…', accelerator: 'CmdOrCtrl+O', click: () => run('open') },
      { label: english ? 'Save' : '保存', accelerator: 'CmdOrCtrl+S', click: () => run('save') },
      { label:english ? 'Export portable directory…' : '导出便携目录…',click:()=>run('exportPortable') },
      { label:english ? 'Import/open portable directory…' : '导入/打开便携目录…',click:()=>run('importPortable') },
      { label: english ? 'Save As…' : '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => run('saveAs') },
      { type: 'separator' }, { label: t('menu.quit'), role: 'quit' }
    ] },
    { label: t('menu.view'), submenu: [{ label: locale === 'en' ? 'Reset Zoom' : '重置缩放', role: 'resetZoom' }, { label: locale === 'en' ? 'Zoom In' : '放大', role: 'zoomIn' }, { label: locale === 'en' ? 'Zoom Out' : '缩小', role: 'zoomOut' },
      { type: 'separator' }, { label: locale === 'en' ? 'Toggle Full Screen' : '切换全屏', role: 'togglefullscreen' }] },
    { label: english ? 'Help' : '帮助', submenu: [
      { label: english ? 'About RimeOptics / Check for Updates…' : '关于 RimeOptics / 检查更新…', click: () => emitAppUpdateEvent({ kind: 'openAbout' }) }
    ] }
  ]))
}
const quitCoordinator = createQuitCoordinator({
  abortImmediate: () => {
    agentService?.dispose()
    operations?.abortActiveImmediate()
  },
  cleanupAsync: async () => {
    await Promise.allSettled([
      operations?.shutdown(2400),
      terminateActiveProcesses({ graceMs: 600, totalTimeoutMs: 2200 }),
      desktopUpdater?.dispose(),
    ])
  },
  requestQuit: () => app.quit(),
  timeoutMs: 3000,
})
app.on('before-quit', event => {
  quitCoordinator.handleBeforeQuit(event)
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
