import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import type { ElectronApplication, Page } from 'playwright'
import type { Workspace } from '../src/main/workspace'

const root = process.cwd()
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const evidence = join(root, '.thinkrail/context/_gui-smoke', stamp)
const screenshots = join(root, '.thinkrail/context/screenshots')
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
type Report = Awaited<ReturnType<Workspace['run']>>

// This file deliberately does not match Vitest's *.test.* / *.spec.* patterns.
test('native Electron window, secure bridge, real Engine and preserved source', { timeout: 240_000 }, async () => {
  await mkdir(evidence, { recursive: true })
  await mkdir(screenshots, { recursive: true })
  const events: { kind: string; text: string }[] = []
  const failures: string[] = []
  let application: ElectronApplication | undefined
  let page: Page | undefined
  let passed = false
  const project = join(evidence, '中文 beam expander.json')
  const unknown = join(evidence, 'unknown.json')
  const copy = join(evidence, 'unknown-copy.json')
  const check = async (label: string, action: () => Promise<void>) => {
    await action()
    events.push({ kind: 'check', text: label })
    console.log(`PASS ${label}`)
  }
  try {
    await readFile(join(root, '.runtime/venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'))
    const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !/^(ELECTRON_RUN_AS_NODE|ELECTRON_RENDERER_URL|RIMEOPTICS_DEV_RUNTIME)$/i.test(key))) as Record<string, string>
    application = await _electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [root, `--user-data-dir=${join(evidence, 'profile')}`], cwd: root, env, timeout: 30_000
    })
    application.process().stdout?.on('data', chunk => events.push({ kind: 'main.stdout', text: String(chunk) }))
    application.process().stderr?.on('data', chunk => events.push({ kind: 'main.stderr', text: String(chunk) }))
    const observe = (window: Page) => {
      window.on('pageerror', error => { failures.push(error.message); events.push({ kind: 'pageerror', text: error.stack ?? error.message }) })
      window.on('console', message => {
        events.push({ kind: `console.${message.type()}`, text: message.text() })
        if (message.type() === 'error') failures.push(message.text())
      })
      window.on('crash', () => failures.push('Renderer crashed'))
    }
    application.on('window', observe)
    page = await application.firstWindow({ timeout: 30_000 })
    observe(page)
    const window = page
    window.setDefaultTimeout(60_000)
    await window.getByRole('heading', { name: '原生组件', exact: true }).waitFor()
    await check('visible native window and sandboxed narrow bridge', async () => {
      // DOM readiness may precede the first paint and main's ready-to-show handler.
      const deadline = Date.now() + 10_000
      while (!await application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())) {
        assert.ok(Date.now() < deadline, 'Native window did not become visible')
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      const native = await application!.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        // Electron exposes this diagnostic at runtime but omits it from public typings.
        const prefs = (win.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }).getLastWebPreferences()
        return { visible: win.isVisible(), sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration, webSecurity: prefs.webSecurity }
      })
      assert.deepEqual(native, { visible: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true })
      const bridge = await window.evaluate(() => ({
        require: typeof (globalThis.window as unknown as { require?: unknown }).require,
        process: typeof (globalThis.window as unknown as { process?: unknown }).process,
        keys: Object.keys(globalThis.window.project ?? {}).sort(), frozen: Object.isFrozen(globalThis.window.project)
      }))
      assert.equal(bridge.require, 'undefined')
      assert.equal(bridge.process, 'undefined')
      assert.equal(bridge.frozen, true)
      assert.deepEqual(bridge.keys, ['appUpdate','onAppUpdateEvent','agent','onAgentEvent','optimize','interop','importResource','exportPortable','importPortable','editModel','undo','redo','resources','history','pin','exportAnalysis','getLocale','setLocale','createImaging','analyze', 'create', 'edit', 'environment', 'onChanged', 'onProgress', 'open', 'run', 'save', 'saveAs', 'setup','updates','prepareCandidate','validateCandidate','activateCandidate','rollbackEnvironment','taskControl','taskList','taskGet','taskExport'].sort())
    })
    const idle = async (notice: string) => {
      await window.locator('footer.status [role="status"]').filter({ hasText: notice }).waitFor()
      await window.locator('.toolbar').getByRole('button', { name: '打开…', exact: true }).waitFor({ state: 'visible' })
      assert.equal(await window.locator('.toolbar').getByRole('button', { name: '打开…', exact: true }).isEnabled(), true)
    }
    await check('Updates page exposes metadata and the complete candidate lifecycle', async () => {
      await window.getByRole('button', { name: '更新', exact: true }).click()
      await window.getByRole('heading', { name: '组件更新', exact: true }).waitFor()
      for (const name of ['检查上游版本', '准备候选环境', '验证候选环境', '激活候选环境', '回退']) await window.getByRole('button', { name, exact: true }).waitFor()
      assert.match(await window.locator('.runtime').innerText(), /仅供参考|informational only/)
      await window.getByRole('button', { name: '环境', exact: true }).click()
    })
    await check('real private .runtime environment through UI', async () => {
      await window.getByRole('button', { name: '环境', exact: true }).click()
      await window.getByRole('button', { name: '检查环境', exact: true }).click()
      await idle('私有运行时已验证。')
      assert.equal(await window.locator('.runtime .json-fold pre').isVisible(), false)
      await window.locator('.runtime .json-fold > summary').click()
      assert.match(await window.locator('.runtime .json-fold pre').innerText(), /0\.19\.0/)
      await window.getByRole('button', { name: '设计', exact: true }).click()
    })
    await check('create beam_expander through UI wizard and native save-dialog stub', async () => {
      await application!.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, project)
      await window.locator('.toolbar').getByRole('button', { name: '新建', exact: true }).click()
      await window.getByRole('dialog').waitFor()
      await window.getByRole('dialog').getByRole('button', { name: '选择保存位置并创建…', exact: true }).click()
      await window.getByRole('heading', { name: '原生组件', exact: true }).waitFor()
      await window.getByRole('spinbutton', { name: 'L2 X mm', exact: true }).waitFor()
      assert.ok(JSON.parse(await readFile(project, 'utf8')).components.some((c: { instance_id: string }) => c.instance_id === 'L2'))
    })
    const original = await readFile(project)
    const calculate = async () => {
      await window.getByRole('button', { name: '▶ 计算', exact: true }).click()
      await idle('计算已返回。请分别检查执行情况与目标判定。')
      await window.getByRole('button', { name: '设计', exact: true }).click()
      await window.locator('.workspace-tabs').getByRole('tab', { name: '分析', exact: true }).click()
      await window.locator('.analysis-area').getByRole('tab',{name:'结果',exact:true}).click()
      assert.equal(await window.locator('#analysis-panel .json-fold pre').isVisible(), false)
      await window.locator('#analysis-panel .json-fold > summary').click()
      const report: Report = await window.locator('#analysis-panel pre').count().then(async count => count ? JSON.parse(await window.locator('#analysis-panel pre').innerText()) : (await window.locator('#analysis-panel').innerText(), null as never))
      assert.equal(resolve(report.command.executable), resolve(root, '.runtime/venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'))
      assert.deepEqual(report.command.args.slice(0, 5), ['-I', '-m', 'os_optics.cli', 'project', 'run'])
      assert.ok([0, 1, 2, 3].includes(report.command.exitCode!))
      assert.equal(report.command.truncated, false)
      assert.equal(report.inputSha256, hash(await readFile(project)))
      assert.equal(hash(await readFile(join(report.taskDirectory, 'input.json'))), report.inputSha256)
      assert.deepEqual(JSON.parse(await readFile(join(report.taskDirectory, 'report.json'), 'utf8')), report)
      assert.deepEqual(JSON.parse(await readFile(join(report.taskDirectory, 'commands.json'), 'utf8')), [report.command])
      assert.ok(report.artifacts.some(a => a.path === 'manifest.json'))
      assert.ok(report.artifacts.some(a => a.path === 'optical_scene.glb'))
      for (const artifact of report.artifacts) {
        const bytes = await readFile(join(report.taskDirectory, 'run', artifact.path))
        assert.equal(bytes.length, artifact.bytes)
        assert.equal(hash(bytes), artifact.sha256)
        if (artifact.path === 'manifest.json') assert.equal(typeof JSON.parse(bytes.toString()), 'object')
        if (artifact.path.endsWith('.glb')) { assert.equal(bytes.toString('ascii', 0, 4), 'glTF'); assert.equal(bytes.readUInt32LE(8), bytes.length) }
      }
      return report
    }
    let first: Report
    await check('calculate real CLI results and verify artifact content/hashes', async () => { first = await calculate() })
    await check('edit L2 pose through UI clears result and retains original backup', async () => {
      await window.locator('.workspace-tabs').getByRole('tab', { name: '原生组件', exact: true }).click()
      const x = window.getByRole('spinbutton', { name: 'L2 X mm', exact: true })
      await x.fill('153')
      await x.locator('xpath=ancestor::tr').getByRole('button', { name: '应用并保存', exact: true }).click()
      await idle('项目已更新：中文 beam expander.json')
      assert.equal(await window.getByRole('spinbutton', { name: 'L2 X mm', exact: true }).inputValue(), '153')
      await window.locator('.workspace-tabs').getByRole('tab', { name: '分析', exact: true }).click()
      assert.equal(await window.locator('#analysis-panel pre').count(), 0)
      await window.locator('.analysis-area').getByRole('tab',{name:'概览',exact:true}).click()
      assert.match(await window.locator('#analysis-panel').innerText(), /请计算以获取实际功率/)
      const edited = JSON.parse(await readFile(project, 'utf8'))
      assert.deepEqual(edited.components.find((c: { instance_id: string }) => c.instance_id === 'L2').nominal_pose.position_mm, [153, 0, 0])
      const backups = (await readdir(evidence)).filter(name => name.includes('.backup-'))
      assert.ok(backups.length > 0)
      assert.ok((await Promise.all(backups.map(name => readFile(join(evidence, name))))).some(bytes => bytes.equals(original)))
    })
    await check('recalculate edited design into a distinct task', async () => {
      const second = await calculate()
      assert.notEqual(second.taskDirectory, first!.taskDirectory)
      assert.notEqual(second.inputSha256, first!.inputSha256)
    })
    await check('native SVG, ray query, geometric wavefront and pinned comparison', async () => {
      await window.locator('.workspace-tabs').getByRole('tab', { name: '光路', exact: true }).click()
      assert.ok(await window.locator('.optics-svg .ray-chief').count() > 0)
      await window.locator('.workspace-tabs').getByRole('tab', { name: '分析', exact: true }).click()
      const analysis = window.locator('.analysis-area')
      await analysis.getByLabel('分析', { exact: true }).selectOption('rays')
      // Materialize retained selection state before switching to a report with different IDs.
      await analysis.getByLabel('观察面', { exact: true }).selectOption('output')
      await analysis.getByLabel('光路', { exact: true }).selectOption('SRC#0')
      await analysis.getByLabel('穿越序号', { exact: true }).fill('0.5')
      assert.equal(await analysis.getByRole('button', { name: '运行分析', exact: true }).isEnabled(), false)
      await analysis.getByLabel('穿越序号', { exact: true }).fill('0')
      await analysis.getByRole('button', { name: '运行分析', exact: true }).click()
      await idle(' 的分析已返回。')
      assert.ok(await analysis.locator('.ray-plot circle').count() > 0)
      await analysis.getByRole('button', { name: '固定结果（保留最近两个）', exact: true }).click()
      await analysis.getByLabel('分析', { exact: true }).selectOption('wavefront')
      await analysis.getByRole('button', { name: '运行分析', exact: true }).click()
      await idle(' 的分析已返回。')
      assert.match(await analysis.innerText(), /RMS/)
      await analysis.getByRole('button', { name: '固定结果（保留最近两个）', exact: true }).click()
      await analysis.getByRole('tab', { name: '比较', exact: true }).click()
      assert.equal(await analysis.locator('.comparison > section').count(), 2)
    })
    await check('StrictMode Source/Environment remount reloads both persisted comparison pins', async () => {
      const expected = await window.locator('.comparison > section h3').allTextContents()
      assert.equal(expected.length, 2)
      for (const tab of ['source', 'environment', 'source', 'environment']) {
        await window.getByRole('button', { name: tab==='source'?'源文件':'环境', exact: true }).click()
        await window.getByRole('button', { name: '设计', exact: true }).click()
        const analysis = window.locator('.analysis-area')
        await analysis.getByRole('tab', { name: '比较', exact: true }).click()
        await analysis.locator('.comparison > section').nth(1).waitFor()
        assert.deepEqual(await analysis.locator('.comparison > section h3').allTextContents(), expected)
      }
      // Remount resets query controls; restore the next scenario's retained-selection setup.
      await window.locator('.analysis-area').getByLabel('分析', { exact: true }).selectOption('wavefront')
    })
    await check('sensor template, converged multi-colour fields, 3D orbit, safe exports and pin reload', async () => {
      const imaging=join(evidence,'sensor imaging.json')
      await application!.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},imaging)
      await window.locator('.more-actions').locator('summary').click()
      await window.getByRole('button',{name:'新建传感器成像项目…',exact:true}).click()
      await window.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
      await window.getByLabel('组件',{exact:true}).waitFor()
      const createDeadline=Date.now()+15_000
      while(Date.now()<createDeadline){try{await readFile(imaging);break}catch{await new Promise(resolve=>setTimeout(resolve,50))}}
      assert.ok(JSON.parse(await readFile(imaging,'utf8')).components.length>0,`Sensor Project was not created; UI status: ${await window.locator('footer.status').innerText()}`)
      const nativeBytes=await readFile(imaging)
      await window.getByLabel('组件',{exact:true}).selectOption('DOUBLET')
      await window.getByLabel('共享几何操作',{exact:true}).selectOption('all')
      const radius=window.getByRole('textbox',{name:'doublet-L1 S1 radius_mm',exact:true})
      await radius.fill('9.9')
      await radius.locator('xpath=..').getByRole('button',{name:'应用',exact:true}).click()
      await idle('项目已更新：sensor imaging.json')
      assert.equal(JSON.parse(await readFile(imaging,'utf8')).optical_models[2].model.surfaces[0].radius_mm,'9.9')
      await window.locator('.more-actions').locator('summary').click()
      await window.locator('.action-menu').getByRole('button',{name:'撤销',exact:true}).first().click()
      await idle('项目已更新：sensor imaging.json')
      await window.waitForFunction(()=>globalThis.window.project?.redo!==undefined)
      assert.deepEqual(await readFile(imaging),nativeBytes)
      await window.locator('.more-actions').locator('summary').click()
      assert.equal(await window.locator('.action-menu').getByRole('button',{name:'重做',exact:true}).last().isEnabled(),true)
      await window.getByRole('button',{name:'▶ 计算',exact:true}).click()
      await idle('计算已返回。请分别检查执行情况与目标判定。')
      await window.locator('.workspace-tabs').getByRole('tab',{name:'光路',exact:true}).click()
      await window.getByLabel('光路投影').selectOption('3D')
      const svg=window.locator('.optics-svg')
      const bounds=await svg.boundingBox();assert.ok(bounds)
      await window.mouse.move(bounds.x+100,bounds.y+100);await window.mouse.down();await window.mouse.move(bounds.x+150,bounds.y+120);await window.mouse.up()
      assert.match((await svg.textContent())!,/正交线框/)
      const sensorOutline=svg.locator('.layout-element').filter({hasText:'sensor'}).locator('polyline')
      assert.equal((await sensorOutline.getAttribute('points'))!.split(' ').length,5)
      await window.locator('.workspace-tabs').getByRole('tab',{name:'分析',exact:true}).click()
      const analysis=window.locator('.analysis-area')
      // The sensor report must replace stale beam output/SRC#0 selections.
      assert.equal(await analysis.getByLabel('观察面',{exact:true}).inputValue(),'sensor')
      const pathSelect=analysis.getByLabel('光路',{exact:true})
      assert.ok((await pathSelect.locator('option').allTextContents()).includes(await pathSelect.inputValue()))
      await analysis.getByLabel('分析',{exact:true}).selectOption('sensor-imaging')
      assert.equal(await analysis.getByLabel('观察面',{exact:true}).inputValue(),'sensor')
      await analysis.getByRole('button',{name:'运行分析',exact:true}).click()
      await idle(' 的分析已返回。')
      assert.ok(await analysis.locator('.mtf-plot circle').count()>0)
      assert.match(await analysis.innerText(),/已检查 \/ 通过/)
      await window.screenshot({path:join(screenshots,`sensor-${stamp}.png`),fullPage:true})
      await analysis.getByRole('button',{name:'固定结果（保留最近两个）',exact:true}).click()
      for(const format of ['JSON','SVG']) {
        const output=join(evidence,`sensor-export.${format.toLowerCase()}`)
        await application!.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},output)
        await analysis.getByRole('button',{name:format==='JSON'?'导出分析 JSON…':'导出 MTF SVG…',exact:true}).click()
        await idle('导出对话框已完成。')
        const text=await readFile(output,'utf8');assert.ok(text.includes(format==='JSON'?'inputSha256':'<svg'))
        if(format==='SVG')assert.equal((text.match(/<circle /g)??[]).length,await analysis.locator('.mtf-plot circle').count())
      }
      await window.reload();await window.locator('.toolbar').getByRole('button',{name:'打开…',exact:true}).waitFor()
      await application!.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]})},imaging)
      await window.locator('.toolbar').getByRole('button',{name:'打开…',exact:true}).click();await window.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
      await window.locator('.workspace-tabs').getByRole('tab',{name:'分析',exact:true}).click()
      await window.locator('.analysis-area').getByRole('tab',{name:'比较',exact:true}).click()
      await window.locator('.comparison section').filter({hasText:'sensor-imaging'}).waitFor()
      assert.match(await window.locator('.comparison').innerText(),/历史结果 \/ 非当前结果/)
    })
    await check('identical basename/bytes in different directories reload only their own pins', async () => {
      const bytes=Buffer.from('{"identical":"project"}'), inputSha256=hash(bytes)
      const paths:string[]=[], ids:string[]=[]
      for(const name of ['same-a','same-b']) {
        const directory=join(evidence,name), tasks=join(directory,'.rimeoptics/tasks')
        const taskId=randomUUID(),analysisId=randomUUID(),request={taskId,kind:'describe'}
        for(const id of [taskId,analysisId,'history'])await mkdir(join(tasks,id),{recursive:true})
        const path=join(directory,'same.json');await writeFile(path,bytes);paths.push(path);ids.push(analysisId)
        await writeFile(join(tasks,taskId,'input.json'),bytes)
        await writeFile(join(tasks,taskId,'metadata.json'),JSON.stringify({inputSha256}))
        await writeFile(join(tasks,analysisId,'analysis.json'),JSON.stringify({analysisId,taskId,inputSha256,request,settings:request,environment:null,command:{executable:'fixture',args:[],cwd:'fixture',exitCode:0,stdout:'{}',stderr:'',truncated:false},data:{marker:name},error:null}))
        await writeFile(join(tasks,'history/pins.json'),JSON.stringify([analysisId]))
      }
      const analysis=window.locator('.analysis-area')
      for(const index of [0,1,0]) {
        await application!.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]})},paths[index])
        await window.locator('.toolbar').getByRole('button',{name:'打开…',exact:true}).click();await window.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
        await window.locator('.workspace-tabs').getByRole('tab',{name:'分析',exact:true}).click()
        await analysis.getByRole('tab',{name:'比较',exact:true}).click()
        await analysis.locator('.comparison section').filter({hasText:ids[index]}).waitFor()
        assert.equal(await analysis.locator('.comparison section').count(),1)
        assert.equal(await analysis.locator('.comparison').getByText(ids[1-index],{exact:false}).count(),0)
        // An unrelated render must preserve loaded comparison state.
        await analysis.getByLabel('分析',{exact:true}).selectOption('describe')
        assert.match(await analysis.locator('.comparison').innerText(),new RegExp(ids[index]))
      }
    })
    await check('light and dark rendered screenshots', async () => {
      for (const theme of ['light', 'dark']) {
        if (await window.locator('html').getAttribute('data-theme') !== theme) {
          await window.locator('.theme-button').click()
        }
        await window.waitForFunction(value => document.documentElement.dataset.theme === value && localStorage.getItem('rimeoptics.theme') === value, theme)
        await window.screenshot({ path: join(screenshots, `desktop-${stamp}-${theme}.png`), fullPage: false, timeout: 120_000 })
      }
    })
    await check('open unknown JSON clears stale results; source/save/save-as preserve exact bytes', async () => {
      const bytes = Buffer.from('\ufeff{\r\n  "future": {"keep": [true, "中文"], "decimal": 1.234567890123456789},\r\n  "unknown": "preserve whitespace"\r\n}\r\n')
      await writeFile(unknown, bytes)
      await application!.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, unknown)
      await window.locator('.toolbar').getByRole('button', { name: '打开…', exact: true }).click()
      await window.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
      await window.locator('.workspace-tabs').getByRole('tab', { name: '分析', exact: true }).click()
      await window.locator('.comparison > section').filter({hasText:'sensor-imaging'}).waitFor()
      assert.match(await window.locator('#analysis-panel').innerText(), /历史结果 \/ 非当前结果/)
      assert.equal(await window.locator('.comparison > section').count(), 2)
      await window.locator('.analysis-area').getByRole('tab', { name: '结果', exact: true }).click()
      assert.match(await window.locator('#analysis-panel').innerText(), /尚未计算/)
      await window.getByRole('button', { name: '源文件', exact: true }).click()
      assert.equal(await window.locator('.workspace-content .json-fold pre').isVisible(), false)
      await window.locator('.workspace-content .json-fold > summary').click()
      assert.equal(await window.locator('.workspace-content .json-fold pre').textContent(), bytes.toString('utf8').replace(/^\ufeff/, ''))
      await window.locator('.toolbar').getByRole('button', { name: '保存', exact: true }).click()
      await idle('项目已更新：unknown.json')
      assert.deepEqual(await readFile(unknown), bytes)
      await application!.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, copy)
      await window.locator('.more-actions').locator('summary').click()
      await window.getByRole('button', { name: '另存为…', exact: true }).click()
      await idle('项目已更新：unknown-copy.json')
      assert.deepEqual(await readFile(copy), bytes)
      assert.deepEqual(await readFile(unknown), bytes)
    })
    await check('Resources UI real Lens search, inspect and explicit new-project copy with notices', async()=>{
      await window.getByRole('button',{name:'资源',exact:true}).click()
      const activeBeforeSearch=await readFile(unknown)
      await window.getByRole('combobox',{name:'Kit 案例',exact:true}).locator('option[value="achromatic-imaging"]').waitFor({state:'attached'})
      await window.locator('.advanced-criteria > summary').click()
      await window.getByRole('textbox',{name:'Lens 分类过滤',exact:true}).fill('design_type=camera_lens')
      await window.getByRole('textbox',{name:'Lens 字段条件',exact:true}).fill('first_order.effective_focal_length_mm gte 10')
      await window.getByRole('button',{name:'搜索 Lens',exact:true}).click()
      await window.getByRole('button',{name:'检查并预览原生项目',exact:true}).first().waitFor()
      await window.getByRole('button',{name:'检查并预览原生项目',exact:true}).first().click()
      await window.locator('.resource-preview .json-fold').waitFor()
      assert.equal(await window.locator('.native-json-preview').isVisible(), false)
      await window.locator('.resource-preview .json-fold > summary').click()
      await window.locator('.native-json-preview').waitFor()
      const nativePreview=await window.locator('.native-json-preview').innerText()
      assert.ok(JSON.parse(nativePreview).components?.length>0)
      assert.ok(nativePreview.includes('optical_models'))
      await window.locator('.resource-preview-tabs').getByRole('button',{name:'来源与许可',exact:true}).click()
      assert.equal(await window.locator('.resource-preview .json-fold pre').isVisible(), false)
      await window.locator('.resource-preview .json-fold > summary').click()
      const previewNotices=JSON.parse(await window.locator('.resource-preview pre').innerText())
      assert.ok(previewNotices.attribution)
      assert.ok(Array.isArray(previewNotices.attribution.notice_paths))
      await window.locator('.resource-preview-tabs').getByRole('button',{name:'原生 JSON',exact:true}).click()
      const copyPath=join(evidence,'lens-preview-copy.json')
      await application!.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},copyPath)
      await window.getByRole('button',{name:'保存 JSON 副本…',exact:true}).click()
      await window.locator('.resources-panel .resource-status').filter({hasText:'原生 JSON 副本及来源声明已保存；当前项目未改变。'}).waitFor()
      assert.deepEqual(await readFile(copyPath,'utf8'),nativePreview)
      const copyNotices=JSON.parse(await readFile(`${copyPath}.notices.json`,'utf8'))
      assert.equal(copyNotices.payload.originProjectSha256,hash(await readFile(copyPath)))
      assert.deepEqual(await readFile(unknown),activeBeforeSearch)
      await window.getByRole('button',{name:'复制并打开为新项目…',exact:true}).waitFor()
      assert.match(await window.locator('.resources-panel').innerText(), /未确认/)
      assert.match(await window.locator('.resource-preview').innerText(), /7f5f9870d4a51331777ca484e8935a74cceacc28eb68b7e2b85cab6a105be42b/)
      const lens=join(evidence,'lens-handoff.json')
      await application!.evaluate(({dialog},path)=>{dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},lens)
      await window.getByRole('button',{name:'复制并打开为新项目…',exact:true}).click()
      await window.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
      const native=await readFile(lens),notices=JSON.parse(await readFile(`${lens}.notices.json`,'utf8'))
      assert.equal(notices.payload.originProjectSha256,hash(native))
      assert.ok(notices.payload.evidence.attribution)
      assert.deepEqual(await readFile(unknown),Buffer.from('\ufeff{\r\n  "future": {"keep": [true, "中文"], "decimal": 1.234567890123456789},\r\n  "unknown": "preserve whitespace"\r\n}\r\n'))
      await window.screenshot({path:join(screenshots,`desktop-${stamp}-resources.png`),fullPage:true})
    })
    await check('real Kit fixture optimization load/run/parse/persist/adopt through desktop UI',async()=>{
      const fixture=join(evidence,'optimization-expander.json')
      await application!.evaluate(({dialog},path)=>{dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},fixture)
      await window.getByRole('button',{name:'资源',exact:true}).click()
      await window.getByRole('button',{name:'加载索引、字段与案例',exact:true}).click()
      await window.getByLabel('Kit 案例',{exact:true}).locator('option[value="interop-optimization"]').waitFor({state:'attached'})
      await window.getByLabel('Kit 案例',{exact:true}).selectOption('interop-optimization')
      await window.locator('.resources-panel .resource-preview').waitFor()
      await window.getByRole('button',{name:'复制并打开为新项目…',exact:true}).click()
      await window.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
      const original=await readFile(fixture)
      await window.getByRole('button',{name:'优化',exact:true}).click()
      await window.getByRole('button',{name:'加载实际扩束器优化规范',exact:true}).click()
      const editor=window.getByRole('textbox',{name:'Kit 优化规范 JSON',exact:true})
      await window.getByText('已加载安装案例规范并绑定到当前原生项目。',{exact:true}).waitFor()
      assert.equal(await editor.isVisible(), false)
      await window.locator('.optimization-panel .json-editor-fold > summary').click()
      await editor.waitFor()
      const spec=JSON.parse(await editor.inputValue());spec.solver.method='slsqp'
      await editor.fill(JSON.stringify(spec,null,2))
      await window.getByRole('button',{name:'运行 Kit 优化',exact:true}).click()
      await window.getByRole('heading',{name:'CONVERGED · 已验证',exact:true}).waitFor()
      assert.equal(await window.getByLabel('优化结果',{exact:true}).isVisible(), false)
      await window.locator('.optimization-panel .json-fold:not(.json-editor-fold) > summary').first().click()
      const report=JSON.parse(await window.getByLabel('优化结果',{exact:true}).innerText())
      assert.equal(report.result.verification.reproduction.status,'REPRODUCED')
      assert.equal(report.result.verification.dense.valid,true)
      assert.equal(report.result.verification.dense.feasible_after,true)
      assert.ok(Math.abs(report.result.best.candidate.separation-200.057287)<1e-4)
      const task=join(evidence,'.rimeoptics/tasks',report.taskId)
      assert.deepEqual(JSON.parse(await readFile(join(task,'optimization.json'),'utf8')),report)
      assert.ok((await readFile(join(task,'optimize/history.jsonl'),'utf8')).length>0)
      await window.getByRole('button',{name:'加载已持久化的优化结果',exact:true}).click()
      await window.getByText('已加载优化结果。',{exact:true}).waitFor()
      assert.deepEqual(await readFile(fixture),original)
      await window.screenshot({path:join(screenshots,`optimization-${stamp}.png`),fullPage:true})
      await window.getByRole('button',{name:'明确采用已验证的原生候选',exact:true}).click()
      await window.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
      await window.locator('footer.status [role="status"]').filter({hasText:'项目已更新：optimization-expander.json'}).waitFor()
      assert.ok(Math.abs(JSON.parse(await readFile(fixture,'utf8')).components.find((c:any)=>c.instance_id==='L2').nominal_pose.position_mm[0]-300.057287)<1e-4)
    })
    assert.deepEqual(failures, [], 'Renderer console errors, page errors or crashes')
    passed = true
  } catch (error) {
    events.push({ kind: 'failure', text: error instanceof Error ? error.stack ?? error.message : String(error) })
    await page?.screenshot({ path: join(evidence, 'failure.png'), timeout: 5_000 }).catch(() => {})
    throw error
  } finally {
    if (application) {
      const child = application.process()
      const kill = setTimeout(() => child.kill(), 8_000)
      try { await application.close() } catch (error) { events.push({ kind: 'cleanup', text: String(error) }) } finally { clearTimeout(kill) }
    }
    await writeFile(join(evidence, 'events.json'), JSON.stringify(events, null, 2))
    await writeFile(join(evidence, 'result.json'), JSON.stringify({ passed, platform: process.platform, node: process.version, failures, screenshots, evidence }, null, 2))
    console.log(`GUI smoke evidence: ${evidence}`)
  }
})
