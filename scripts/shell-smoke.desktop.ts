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
    await page.getByRole('heading', { name: 'Native components', exact: true }).waitFor()
    await page.getByRole('button', { name: '设计', exact: true }).waitFor()
    await page.getByText('PROJECT EXPLORER', { exact: true }).waitFor()
    await page.getByText('COMMANDS & TASKS', { exact: true }).waitFor()
    const prefs = await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }
      const p = contents.getLastWebPreferences()
      return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration }
    })
    assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false })
    const bridge = await page.evaluate(() => {
      const w = window as unknown as { require?: unknown; process?: unknown; project: object }
      return { require: typeof w.require, process: typeof w.process, frozen: Object.isFrozen(w.project), keys: Object.keys(w.project) }
    })
    assert.equal(bridge.require, 'undefined'); assert.equal(bridge.process, 'undefined'); assert.equal(bridge.frozen, true)
    for (const forbidden of ['exec', 'spawn', 'readFile', 'writeFile', 'shell']) assert.ok(!bridge.keys.includes(forbidden))
    assert.ok(bridge.keys.includes('open') && bridge.keys.includes('save'))
    await page.screenshot({ path: join(profile, 'initial.png') })
    await page.getByRole('button', { name: '环境', exact: true }).click()
    await page.getByRole('heading', { name: 'Private Python environment', exact: true }).waitFor()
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
