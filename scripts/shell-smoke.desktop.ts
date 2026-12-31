import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { _electron } from 'playwright'

// No Python runtime, user projects, network setup, or development override required.
test('clean checkout opens the isolated workbench in both themes', { timeout: 45000 }, async () => {
  const root = process.cwd()
  const profile = join(root, '.thinkrail/context/_shell-smoke', String(Date.now()))
  await mkdir(profile, { recursive: true })
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !/^(ELECTRON_RUN_AS_NODE|ELECTRON_RENDERER_URL|RIMEOPTICS_DEV_RUNTIME)$/i.test(key))) as Record<string, string>
  const app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron') as string, args: [root, `--user-data-dir=${profile}`], cwd: root, env })
  try {
    const page = await app.firstWindow()
    const failures: string[] = []
    page.on('pageerror', error => failures.push(error.message))
    await page.getByRole('heading', { name: '原生组件', exact: true }).waitFor()
    await page.getByRole('button', { name: '设计', exact: true }).waitFor()
    await page.getByText('项目资源管理器', { exact: true }).waitFor()
    await page.getByText('命令与任务', { exact: true }).waitFor()
    const workspaceTabs = page.locator('.workspace-tabs [role="tab"]')
    assert.deepEqual(await workspaceTabs.allTextContents(), ['原生组件', '光路', '分析'])
    assert.equal(await workspaceTabs.nth(0).getAttribute('aria-selected'), 'true')
    assert.equal(await page.locator('#workspace-panel-components').isVisible(), true)
    assert.equal(await page.locator('#workspace-panel-opticalPath').isVisible(), false)
    assert.equal(await page.locator('#workspace-panel-analysis').isVisible(), false)
    await workspaceTabs.nth(1).click()
    await page.getByRole('heading', { name: '光路', exact: true }).waitFor()
    assert.equal(await workspaceTabs.nth(1).getAttribute('aria-selected'), 'true')
    assert.equal(await page.locator('#workspace-panel-components').isVisible(), false)
    assert.equal(await page.locator('#workspace-panel-opticalPath').isVisible(), true)
    assert.equal(await page.locator('#workspace-panel-analysis').isVisible(), false)
    await workspaceTabs.nth(2).click()
    await page.locator('#workspace-panel-analysis .tabs').waitFor()
    assert.equal(await workspaceTabs.nth(2).getAttribute('aria-selected'), 'true')
    assert.equal(await page.locator('#workspace-panel-components').isVisible(), false)
    assert.equal(await page.locator('#workspace-panel-opticalPath').isVisible(), false)
    assert.equal(await page.locator('#workspace-panel-analysis').isVisible(), true)
    await workspaceTabs.nth(0).click()
    await page.getByRole('heading', { name: '原生组件', exact: true }).waitFor()
    const prefs = await app.evaluate(({ BrowserWindow, nativeImage }, iconFile) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }
      const p = contents.getLastWebPreferences()
      const icon = nativeImage.createFromPath(iconFile)
      return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, iconEmpty: icon.isEmpty(), iconSize: icon.getSize() }
    }, join(root, 'docs/images/rimeoptics-icon.png'))
    assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false, iconEmpty: false, iconSize: { width: 512, height: 512 } })
    const bridge = await page.evaluate(() => {
      const w = window as unknown as { require?: unknown; process?: unknown; project: object }
      return { require: typeof w.require, process: typeof w.process, frozen: Object.isFrozen(w.project), keys: Object.keys(w.project) }
    })
    assert.equal(bridge.require, 'undefined'); assert.equal(bridge.process, 'undefined'); assert.equal(bridge.frozen, true)
    for (const forbidden of ['exec', 'spawn', 'readFile', 'writeFile', 'shell']) assert.ok(!bridge.keys.includes(forbidden))
    assert.ok(bridge.keys.includes('open') && bridge.keys.includes('save') && bridge.keys.includes('agent') && bridge.keys.includes('onAgentEvent'))
    await page.locator('.inspector-switcher').getByRole('button', { name: 'AI 协同', exact: true }).click()
    await page.locator('[data-agent-dock="ready"]').waitFor()
    await page.getByLabel('模型接口类型 (BYOK)').selectOption('ollama')
    await page.getByRole('button', { name: '保存模型配置', exact: true }).click()
    await page.locator('.agent-provider-pill.ready').filter({ hasText: 'Ollama' }).waitFor()
    await page.locator('.inspector-switcher').getByRole('button', { name: '属性', exact: true }).click()
    await page.screenshot({ path: join(profile, 'initial.png') })
    await page.getByRole('button', { name: '环境', exact: true }).click()
    await page.getByRole('heading', { name: '私有 Python 环境', exact: true }).waitFor()
    await page.getByRole('button', { name: '检查环境', exact: true }).click()
    const dismiss = page.locator('footer.status').getByRole('button', { name: '关闭提示', exact: true })
    await dismiss.waitFor()
    assert.equal(await page.locator('.workbench-notice').count(), 0)
    const geometry = await page.evaluate(() => {
      const header = document.querySelector('header.header')!.getBoundingClientRect()
      const status = document.querySelector('footer.status')!.getBoundingClientRect()
      return { headerTop: header.top, statusBottom: status.bottom, statusTop: status.top, viewportHeight: window.innerHeight }
    })
    assert.equal(geometry.headerTop, 0)
    assert.ok(geometry.statusTop > geometry.headerTop)
    assert.ok(Math.abs(geometry.statusBottom - geometry.viewportHeight) <= 2, `Status bar is not anchored to window bottom: ${JSON.stringify(geometry)}`)
    await dismiss.click()
    assert.equal(await dismiss.count(), 0)
    await page.getByRole('button', { name: '设计', exact: true }).click()
    const theme = page.locator('.theme-button')
    assert.equal(await theme.count(), 1)
    const before = await page.locator('html').getAttribute('data-theme')
    await theme.click()
    const after = await page.locator('html').getAttribute('data-theme')
    assert.notEqual(after, before)
    await page.screenshot({ path: join(profile, 'alternate.png') })
    assert.deepEqual(failures, [])
  } finally { await app.close() }
})
