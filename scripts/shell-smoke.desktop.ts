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
    const brandMark = await page.evaluate(async () => {
      const img = document.querySelector<HTMLImageElement>('header.header .brand img.mark')
      if (!img) return null
      if (!img.complete) await img.decode()
      const rect = img.getBoundingClientRect()
      return {
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
    })
    assert.deepEqual(brandMark, { complete: true, naturalWidth: 512, naturalHeight: 512, width: 27, height: 27 })
    const bridge = await page.evaluate(() => {
      const w = window as unknown as { require?: unknown; process?: unknown; project: object }
      return { require: typeof w.require, process: typeof w.process, frozen: Object.isFrozen(w.project), keys: Object.keys(w.project) }
    })
    assert.equal(bridge.require, 'undefined'); assert.equal(bridge.process, 'undefined'); assert.equal(bridge.frozen, true)
    for (const forbidden of ['exec', 'spawn', 'readFile', 'writeFile', 'shell']) assert.ok(!bridge.keys.includes(forbidden))
    assert.ok(bridge.keys.includes('open') && bridge.keys.includes('save') && bridge.keys.includes('agent') && bridge.keys.includes('onAgentEvent') && bridge.keys.includes('appUpdate') && bridge.keys.includes('onAppUpdateEvent'))
    await page.locator('footer.status .status-version-btn').click()
    await page.locator('[data-testid="about-dialog"]').waitFor()
    await page.locator('[data-testid="about-dialog"]').getByRole('button', { name: '关闭', exact: true }).click()
    assert.equal(await page.locator('[data-testid="about-dialog"]').count(), 0)
    // Right panel exclusively hosts AI collaboration dock; left panel multiplexes Project Explorer and Inspector properties
    assert.equal(await page.locator('.inspector .inspector-switcher').count(), 0)
    await page.locator('.inspector [data-agent-dock="ready"]').waitFor()
    await page.getByLabel('模型接口类型 (BYOK)').selectOption('ollama')
    await page.getByRole('button', { name: '保存模型配置', exact: true }).click()
    await page.locator('.agent-provider-pill.ready').filter({ hasText: 'Ollama' }).waitFor()

    const leftSwitcher = page.locator('.project-panel .inspector-switcher')
    assert.equal(await leftSwitcher.getByRole('button', { name: '项目资源管理器', exact: true }).getAttribute('aria-pressed'), 'true')
    assert.equal(await leftSwitcher.getByRole('button', { name: '属性', exact: true }).getAttribute('aria-pressed'), 'false')
    assert.equal(await page.locator('.project-panel .tree').isVisible(), true)
    assert.equal(await page.locator('.project-panel .inspector-content').count(), 0)

    await leftSwitcher.getByRole('button', { name: '属性', exact: true }).click()
    assert.equal(await leftSwitcher.getByRole('button', { name: '属性', exact: true }).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.project-panel .tree').count(), 0)
    await page.locator('.project-panel .inspector-content').getByText('项目概览', { exact: true }).waitFor()
    await page.locator('.project-panel .inspector-content').getByText('保留原生数据', { exact: true }).waitFor()
    assert.equal(await page.locator('.inspector [data-agent-dock="ready"]').isVisible(), true)

    await leftSwitcher.getByRole('button', { name: '项目资源管理器', exact: true }).click()
    await page.locator('.project-panel .tree').waitFor()
    assert.equal(await page.locator('.project-panel .inspector-content').count(), 0)

    // Verify background Agent simulation & analysis events synchronize the central Design views
    const bgTaskId = '44444444-4444-4444-8444-444444444444'
    const bgAnalysisId = '55555555-5555-4555-8555-555555555555'
    await app.evaluate(({ BrowserWindow }, ids) => {
      const win = BrowserWindow.getAllWindows()[0]!
      win.webContents.send('agent:event', {
        kind: 'calculation_completed',
        report: {
          taskId: ids.bgTaskId,
          inputSha256: 'a'.repeat(64),
          command: { executable: 'python', args: ['project', 'run'], cwd: '.', exitCode: 0, stdout: '{}', stderr: '', truncated: false },
          summary: { status: 'PASS' },
          science: {
            'optical_scene.json': {
              schema: 'opensci.optical_simulation_scene',
              schema_version: '3.0',
              elements: [
                {
                  element_id: 'L1',
                  label: 'Fisheye front',
                  pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] },
                  geometry: { kind: 'OPTIC_BODY', shape: 'CYLINDER', diameter_mm: 12, z_min_mm: 0, z_max_mm: 2, edge_radius_mm: 6 },
                },
              ],
              observation_planes: [
                {
                  observation_id: 'sensor',
                  pose: { position_mm: [0, 0, 10], quaternion_wxyz: [1, 0, 0, 0] },
                  aperture: { shape: 'rectangle', half_width_mm: 4.8, half_height_mm: 3.6 },
                },
              ],
              beam_paths: [
                {
                  path_id: 'p0',
                  chief_ray: { points_mm: [[0, 0, -5], [0, 0, 0], [0, 0, 10]] },
                  pupil_rays: [],
                },
              ],
            },
          },
          scienceErrors: [],
        },
      })
    }, { bgTaskId })
    await page.locator('#workspace-panel-opticalPath .optics-svg').waitFor()
    assert.equal(await workspaceTabs.nth(1).getAttribute('aria-selected'), 'true')

    await app.evaluate(({ BrowserWindow }, ids) => {
      const win = BrowserWindow.getAllWindows()[0]!
      win.webContents.send('agent:event', {
        kind: 'analysis_completed',
        analysis: {
          analysisId: ids.bgAnalysisId,
          taskId: ids.bgTaskId,
          inputSha256: 'a'.repeat(64),
          environment: null,
          request: { taskId: ids.bgTaskId, kind: 'describe' },
          settings: { taskId: ids.bgTaskId, kind: 'describe' },
          command: { executable: 'python', args: ['results', 'describe'], cwd: '.', exitCode: 0, stdout: '{}', stderr: '', truncated: false },
          data: { effective_focal_length_mm: 2.6, total_track_mm: 14.2 },
          error: null,
        },
      })
    }, { bgTaskId, bgAnalysisId })
    await page.locator('#workspace-panel-analysis').getByText(bgAnalysisId, { exact: false }).waitFor()
    assert.equal(await workspaceTabs.nth(2).getAttribute('aria-selected'), 'true')
    // JSON blocks in analysis query & results views must be collapsed by default until explicitly expanded by user
    const queryJsonFold = page.locator('#workspace-panel-analysis .json-fold').first()
    await queryJsonFold.waitFor()
    assert.equal(await queryJsonFold.locator('pre').isVisible(), false)
    await queryJsonFold.locator('> summary').click()
    assert.equal(await queryJsonFold.locator('pre').isVisible(), true)
    assert.equal(JSON.parse(await queryJsonFold.locator('pre').innerText()).kind, 'describe')
    await queryJsonFold.getByRole('button', { name: '树状折叠', exact: true }).click()
    await queryJsonFold.locator('.json-tree').waitFor()
    await queryJsonFold.getByRole('button', { name: '原文 JSON', exact: true }).click()
    await queryJsonFold.locator('> summary').click()
    assert.equal(await queryJsonFold.locator('pre').isVisible(), false)

    await page.locator('#workspace-panel-analysis').getByRole('tab', { name: '结果', exact: true }).click()
    const resultsJsonFold = page.locator('#workspace-panel-analysis .json-fold').first()
    await resultsJsonFold.waitFor()
    assert.equal(await resultsJsonFold.locator('pre').isVisible(), false)
    await resultsJsonFold.locator('> summary').click()
    assert.equal(await resultsJsonFold.locator('pre').isVisible(), true)
    assert.equal(JSON.parse(await resultsJsonFold.locator('pre').innerText()).taskId, bgTaskId)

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
