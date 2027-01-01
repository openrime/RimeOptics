import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { _electron } from 'playwright'

test('locale switches without losing native draft and survives restart', { timeout: 60000 }, async () => {
  const root = process.cwd(), profile = join(root, '.thinkrail/context/_i18n-desktop', String(Date.now()))
  await mkdir(profile, { recursive: true })
  const project = join(profile, 'native.json')
  const bytes = JSON.stringify({ schema: 'opensci.project', project_schema_version: '2.0', components: [{ instance_id: 'L2', nominal_pose: { position_mm: [12,0,0], quaternion_wxyz: [1,0,0,0] } }] })
  await writeFile(project, bytes)
  const env = Object.fromEntries(Object.entries(process.env).filter(([k,v])=>v!==undefined&&!/^(ELECTRON_RUN_AS_NODE|ELECTRON_RENDERER_URL)$/i.test(k))) as Record<string,string>
  const launch = () => _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--user-data-dir=${profile}`], cwd:root, env })
  let app = await launch()
  const waitLocale = async (target: Awaited<ReturnType<typeof app.firstWindow>>, expected: string) => {
    const deadline = Date.now() + 15_000
    while (await target.evaluate(() => window.project?.getLocale()) !== expected) {
      assert.ok(Date.now() < deadline, `Timed out waiting for persisted locale ${expected}`)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  try {
    const page = await app.firstWindow()
    await page.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
    await app.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]})},project)
    await page.locator('.toolbar').getByRole('button',{name:'打开…',exact:true}).click()
    const draft = page.locator('.pose-scroll input').first()
    await draft.waitFor(); await draft.fill('123.456')
    await page.locator('.language-control select').selectOption('en')
    await page.getByRole('heading',{name:'Native components',exact:true}).waitFor()
    assert.deepEqual(await page.locator('.workspace-tabs [role="tab"]').allTextContents(),['Native components','Optical path','Analysis'])
    assert.equal(await draft.inputValue(),'123.456')
    assert.equal(await page.locator('html').getAttribute('lang'),'en')
    await waitLocale(page, 'en')
    assert.equal(await readFile(project,'utf8'),bytes)
    await page.locator('.language-control select').selectOption('zh-CN')
    await page.getByRole('heading',{name:'原生组件',exact:true}).waitFor()
    assert.deepEqual(await page.locator('.workspace-tabs [role="tab"]').allTextContents(),['原生组件','光路','分析'])
    assert.equal(await draft.inputValue(),'123.456')
    await page.locator('.language-control select').selectOption('en')
    await page.getByRole('heading',{name:'Native components',exact:true}).waitFor()
    await waitLocale(page, 'en')
    assert.equal(JSON.parse(await readFile(join(profile,'preferences.json'),'utf8')).locale,'en')
    await app.close()
    app = await launch()
    const reopened = await app.firstWindow()
    await reopened.getByRole('heading',{name:'Native components',exact:true}).waitFor()
    assert.equal(await reopened.locator('.language-control select').inputValue(),'en')
    assert.equal(await readFile(project,'utf8'),bytes)
    await assert.rejects(()=>reopened.evaluate(()=>window.project!.setLocale('invalid' as never)))
    await reopened.locator('.language-control select').selectOption('zh-CN')
    await reopened.locator('.language-control select').selectOption('en')
    await waitLocale(reopened, 'en')
    await reopened.getByRole('heading',{name:'Native components',exact:true}).waitFor()
  } finally { await app.close(); await rm(profile, { recursive: true, force: true }) }
})
