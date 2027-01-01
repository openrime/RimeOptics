import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { _electron } from 'playwright'

test('search Lens, inspect native JSON, save a copy, and copy/open without path IPC', { timeout: 120_000 }, async () => {
  const root=process.cwd(),profile=join(root,'.thinkrail/context/_resources-smoke',String(Date.now()))
  await mkdir(profile,{recursive:true})
  const env=Object.fromEntries(Object.entries(process.env).filter(([k,v])=>v!==undefined&&!/^(ELECTRON_RUN_AS_NODE|ELECTRON_RENDERER_URL|RIMEOPTICS_DEV_RUNTIME)$/i.test(k))) as Record<string,string>
  const app=await _electron.launch({executablePath:createRequire(import.meta.url)('electron'),args:[root,`--user-data-dir=${profile}`],cwd:root,env})
  try{
    const page=await app.firstWindow(),errors:string[]=[]
    page.on('pageerror',error=>errors.push(error.message))
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
    page.on('crash',()=>errors.push('renderer crashed'))
    await page.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
    await app.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},join(profile,'drag-sensor.json'))
    await page.locator('.more-actions').locator('summary').click()
    await page.getByRole('button',{name:'新建传感器成像项目…',exact:true}).click()
    const dragProject=join(profile,'drag-sensor.json')
    const deadline=Date.now()+15_000
    while(Date.now()<deadline){try{await readFile(dragProject);break}catch{await new Promise(resolve=>setTimeout(resolve,50))}}
    assert.ok((await readFile(dragProject).catch(()=>null)),`New sensor project was not created. status=${await page.locator('footer.status').innerText()} errors=${errors.join(' | ')}`)
    await page.getByRole('button',{name:'▶ 计算',exact:true}).click()
    await page.locator('footer.status [role="status"]').filter({hasText:'计算已返回'}).waitFor({timeout:120_000})
    await page.locator('.workspace-tabs').getByRole('tab',{name:'光路',exact:true}).click()
    await page.getByLabel('光路投影').selectOption('XY')
    const layout=page.locator('.optics-svg'),bounds=await layout.boundingBox();assert.ok(bounds)
    await page.mouse.move(bounds.x+bounds.width*.35,bounds.y+bounds.height*.5);await page.mouse.down()
    await page.mouse.move(bounds.x+bounds.width*.4,bounds.y+bounds.height*.55,{steps:12});await page.mouse.up()
    const pan=await layout.locator('g').first().getAttribute('transform');assert.match(pan??'',/translate\(/)
    await page.getByLabel('光路投影').selectOption('3D')
    await page.mouse.move(bounds.x+bounds.width*.4,bounds.y+bounds.height*.5);await page.mouse.down()
    await page.mouse.move(bounds.x+bounds.width*.45,bounds.y+bounds.height*.55,{steps:12});await page.mouse.up()
    assert.deepEqual(errors,[])
    await page.getByRole('button',{name:'资源',exact:true}).click()
    await page.getByRole('combobox',{name:'Kit 案例',exact:true}).locator('option').nth(1).waitFor({state:'attached'})
    await page.getByRole('button',{name:'搜索 Lens',exact:true}).click()
    const inspect=page.getByRole('button',{name:'检查并预览原生项目',exact:true}).first()
    await inspect.waitFor();await inspect.click()
    const preview=page.locator('.resource-preview'),json=page.locator('.native-json-preview')
    await preview.locator('.json-fold').waitFor()
    assert.equal(await json.isVisible(),false,'Native JSON preview must be collapsed by default')
    await preview.locator('.json-fold > summary').click()
    const native=json
    await native.waitFor()
    const previewBox=await preview.boundingBox(),jsonBox=await json.boundingBox(),viewport=await page.evaluate(()=>({width:window.innerWidth,height:window.innerHeight}))
    assert.ok(previewBox&&jsonBox,`Preview geometry unavailable: ${JSON.stringify({previewBox,jsonBox,viewport})}`)
    const intersectsViewport=(box:{x:number;y:number;width:number;height:number})=>Math.min(box.x+box.width,viewport.width)>Math.max(box.x,0)&&Math.min(box.y+box.height,viewport.height)>Math.max(box.y,0)
    assert.ok(intersectsViewport(previewBox),`Preview panel is outside the visible application viewport: ${JSON.stringify({previewBox,viewport})}`)
    assert.ok(intersectsViewport(jsonBox),`Native JSON text is outside the visible application viewport: ${JSON.stringify({jsonBox,viewport})}`)
    assert.ok(jsonBox.x>=previewBox.x&&jsonBox.x+jsonBox.width<=previewBox.x+previewBox.width&&jsonBox.y+jsonBox.height>previewBox.y,`Native JSON is clipped outside its preview panel: ${JSON.stringify({previewBox,jsonBox})}`)
    const text=await native.innerText(),document=JSON.parse(text)
    assert.ok(Array.isArray(document.components)&&document.components.length>0)
    assert.ok(Array.isArray(document.optical_models)&&document.optical_models.length>0)
    assert.match(await page.locator('.resource-preview').innerText(),/SHA-256/)
    const hash=createHash('sha256').update(Buffer.from(text)).digest('hex')

    const copy=join(profile,'lens-preview.json')
    await app.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},copy)
    await page.getByRole('button',{name:'保存 JSON 副本…',exact:true}).click()
    await page.locator('.resource-status,.resource-error').filter({hasText:/保存|Operation|操作/}).waitFor()
    assert.equal(await page.locator('.resource-error').count(),0,await page.locator('.resources-panel').innerText())
    assert.equal((await readFile(copy,'utf8')).replace(/\r\n/g,'\n'),text.replace(/\r\n/g,'\n'))
    const notices=JSON.parse(await readFile(`${copy}.notices.json`,'utf8'))
    assert.equal(notices.payload.originProjectSha256,hash)

    const opened=join(profile,'lens-opened.json')
    await app.evaluate(({dialog},path)=>{dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},opened)
    await page.getByRole('button',{name:'复制并打开为新项目…',exact:true}).click()
    await page.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
    await page.locator('.toolbar').getByText('lens-opened.json',{exact:true}).waitFor()
    assert.equal((await readFile(opened,'utf8')).replace(/\r\n/g,'\n'),text.replace(/\r\n/g,'\n'))
    assert.deepEqual(errors,[])
  }finally{await app.close();await rm(profile,{recursive:true,force:true})}
})
