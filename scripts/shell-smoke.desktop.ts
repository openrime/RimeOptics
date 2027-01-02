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
    page.on('console', msg => { if (msg.type() === 'error') failures.push(msg.text()) })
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
                  element_id: 'SRC',
                  label: 'Far collimated source',
                  optical_role: 'source',
                  pose: { position_mm: [0, 0, -5000], quaternion_wxyz: [1, 0, 0, 0] },
                  geometry: { kind: 'OPTIC_BODY', emitter_radius_mm: 4 },
                },
                {
                  element_id: 'L1',
                  label: 'Fisheye front',
                  optical_role: 'lens',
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
                  chief_ray: { points_mm: [[0, 0, -5000], [0, 0, 0], [0, 0, 10]] },
                  pupil_rays: [],
                },
              ],
            },
          },
          scienceErrors: [],
        },
      })
    }, { bgTaskId })
    const opticsSvg = page.locator('#workspace-panel-opticalPath .optics-svg')
    await opticsSvg.waitFor()
    assert.equal(await workspaceTabs.nth(1).getAttribute('aria-selected'), 'true')

    // Verify 3D pan, far-source Focus optics, wheel zoom, centered orbit, click selection, and zero drag text selection
    await page.locator('#workspace-panel-opticalPath').getByLabel('光路投影', { exact: true }).selectOption('3D')
    const orbitBtn = page.locator('#workspace-panel-opticalPath').getByRole('button', { name: '旋转', exact: true })
    const panBtn = page.locator('#workspace-panel-opticalPath').getByRole('button', { name: '平移', exact: true })
    assert.equal(await orbitBtn.getAttribute('aria-pressed'), 'true')
    assert.equal(await panBtn.getAttribute('aria-pressed'), 'false')

    const sensorPoly = opticsSvg.locator('.layout-element').filter({ hasText: 'sensor' }).locator('polyline')
    const readSensorCenter = async () => {
      const raw = await sensorPoly.getAttribute('points')
      assert.ok(raw)
      const pts = raw.trim().split(/\s+/).slice(0, 4).map(pair => pair.split(',').map(Number))
      return [
        pts.reduce((s, p) => s + p[0], 0) / pts.length,
        pts.reduce((s, p) => s + p[1], 0) / pts.length,
      ] as [number, number]
    }
    const readSensorSpan = async () => {
      const raw = await sensorPoly.getAttribute('points')
      assert.ok(raw)
      const xs = raw.trim().split(/\s+/).map(pair => Number(pair.split(',')[0]))
      return Math.max(...xs) - Math.min(...xs)
    }

    const spanBeforeFocus = await readSensorSpan()
    await page.locator('#workspace-panel-opticalPath').getByRole('button', { name: '聚焦光组', exact: true }).click()
    const spanAfterFocus = await readSensorSpan()
    assert.ok(spanAfterFocus > spanBeforeFocus * 20, `Expected Focus optics to enlarge compact optics (before=${spanBeforeFocus}, after=${spanAfterFocus})`)

    const svgBox = await opticsSvg.boundingBox()
    assert.ok(svgBox)
    const cx = svgBox.x + svgBox.width / 2
    const cy = svgBox.y + svgBox.height / 2

    // Wheel zoom without passive-listener console errors
    await page.mouse.move(cx, cy)
    await page.mouse.wheel(0, -120)
    const spanAfterWheel = await readSensorSpan()
    assert.ok(spanAfterWheel > spanAfterFocus, `Expected wheel zoom in to enlarge sensor (before=${spanAfterFocus}, after=${spanAfterWheel})`)

    // Right-mouse drag pans in 3D even while toolbar is in Orbit mode, and selects zero text
    const centerBeforeRightPan = await readSensorCenter()
    await page.mouse.move(cx, cy)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(cx + 60, cy + 25, { steps: 4 })
    assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '')
    await page.mouse.up({ button: 'right' })
    const centerAfterRightPan = await readSensorCenter()
    assert.ok(centerAfterRightPan[0] > centerBeforeRightPan[0] + 20, 'Expected right-drag to pan right in 3D')
    assert.ok(centerAfterRightPan[1] > centerBeforeRightPan[1] + 8, 'Expected right-drag to pan down in 3D')

    // Toolbar Pan mode left-drag across SVG labels and outside SVG into surrounding headings/notes selects zero text
    await panBtn.click()
    assert.equal(await panBtn.getAttribute('aria-pressed'), 'true')
    await page.mouse.move(svgBox.x + 40, svgBox.y + 30)
    await page.mouse.down({ button: 'left' })
    await page.mouse.move(svgBox.x + svgBox.width - 20, svgBox.y + svgBox.height + 40, { steps: 6 })
    assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '')
    await page.mouse.up({ button: 'left' })
    assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '')

    // Switch back to Orbit mode, re-focus optics, and verify 3D left-drag rotation keeps compact optics inside viewport despite z=-5000 SRC
    await orbitBtn.click()
    await page.locator('#workspace-panel-opticalPath').getByRole('button', { name: '聚焦光组', exact: true }).click()
    await page.mouse.move(cx, cy)
    await page.mouse.down({ button: 'left' })
    await page.mouse.move(cx + 80, cy - 30, { steps: 5 })
    assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '')
    await page.mouse.up({ button: 'left' })
    const centerAfterOrbit = await readSensorCenter()
    assert.ok(centerAfterOrbit[0] > 50 && centerAfterOrbit[0] < 750 && centerAfterOrbit[1] > 20 && centerAfterOrbit[1] < 280, `Expected optics to stay centered inside viewport after 3D orbit, got ${JSON.stringify(centerAfterOrbit)}`)

    // Shift + left-drag also pans in 3D even while toolbar is in Orbit mode, without selecting text
    const centerBeforeShiftPan = await readSensorCenter()
    await page.keyboard.down('Shift')
    await page.mouse.move(cx, cy)
    await page.mouse.down({ button: 'left' })
    await page.mouse.move(cx - 50, cy - 20, { steps: 4 })
    assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '')
    await page.mouse.up({ button: 'left' })
    await page.keyboard.up('Shift')
    const centerAfterShiftPan = await readSensorCenter()
    assert.ok(centerAfterShiftPan[0] < centerBeforeShiftPan[0] - 15, 'Expected Shift+left-drag to pan left in 3D')

    // Edge-exit before 3px capture threshold + release outside SVG must clean up window selectstart guard and not leave a stale drag
    const centerBeforeEdgeExit = await readSensorCenter()
    await page.mouse.move(cx, svgBox.y + svgBox.height - 1)
    await page.mouse.down({ button: 'left' })
    assert.equal(await page.evaluate(() => document.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))), false)
    await page.mouse.move(cx, svgBox.y + svgBox.height + 1)
    await page.mouse.up({ button: 'left' })
    assert.equal(await page.evaluate(() => document.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))), true)

    // Surrounding workbench text remains selectable after edge-exit release
    const noteLocator = page.locator('#workspace-panel-opticalPath .source-note')
    await noteLocator.scrollIntoViewIfNeeded()
    const noteBox = await noteLocator.boundingBox()
    assert.ok(noteBox)
    await page.mouse.move(noteBox.x + 8, noteBox.y + 8)
    await page.mouse.down({ button: 'left' })
    await page.mouse.move(noteBox.x + 120, noteBox.y + 8, { steps: 4 })
    await page.mouse.up({ button: 'left' })
    const noteSelection = await page.evaluate(() => {
      const text = window.getSelection()?.toString() ?? ''
      window.getSelection()?.removeAllRanges()
      return text
    })
    assert.ok(noteSelection.length > 0, 'Expected surrounding workbench text selection to work after edge-exit release')
    await page.locator('#workspace-panel-opticalPath').evaluate(el => { el.scrollTop = 0 })

    // Moving cursor back across SVG with no button held must not resume a stale drag
    await page.mouse.move(cx - 70, cy - 35, { steps: 5 })
    assert.deepEqual(await readSensorCenter(), centerBeforeEdgeExit)

    // Also verify buttons===0 self-heal if an OS pointerup outside the window were ever dropped
    await page.evaluate(() => {
      const svg = document.querySelector<SVGSVGElement>('#workspace-panel-opticalPath .optics-svg')!
      const r = svg.getBoundingClientRect()
      svg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: r.left + 10, clientY: r.top + 10 }))
    })
    assert.equal(await page.evaluate(() => document.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))), false)
    await page.mouse.move(cx + 40, cy + 20)
    assert.equal(await page.evaluate(() => document.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))), true)
    assert.deepEqual(await readSensorCenter(), centerBeforeEdgeExit)

    // Clicking an element without dragging still selects it in the left-panel Inspector
    await leftSwitcher.getByRole('button', { name: '属性', exact: true }).click()
    assert.notEqual(await page.locator('.project-panel .inspector-hint').innerText(), '已选择')
    await opticsSvg.locator('.layout-element').filter({ hasText: 'sensor' }).locator('text').click()
    assert.equal(await page.locator('.project-panel .inspector-hint').innerText(), '已选择')
    await leftSwitcher.getByRole('button', { name: '项目资源管理器', exact: true }).click()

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

    // Prototype 2D section view regression: delayed pointer capture preserves element single-click selection while drag-panning suppresses accidental click
    const protoDocText = JSON.stringify({
      schema: 'opensci.project',
      project_schema_version: '2.0',
      project_id: 'proto-smoke',
      components: [
        {
          instance_id: 'SRC_PROTO',
          optical_role: 'source',
          source_model: { model_kind: 'GAUSSIAN_BEAM', wavelength_nm: 550, waist_radius_mm: 2 },
          nominal_pose: { position_mm: [0, 0, -20], quaternion_wxyz: [1, 0, 0, 0] },
        },
        {
          instance_id: 'L1_PROTO',
          optical_role: 'lens',
          optical_model_id: 'm_l1',
          nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] },
        },
        {
          instance_id: 'L2_PROTO',
          optical_role: 'lens',
          optical_model_id: 'm_l2',
          nominal_pose: { position_mm: [0, 0, 12], quaternion_wxyz: [1, 0, 0, 0] },
        },
      ],
      optical_models: [
        {
          model_id: 'm_l1',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', radius_mm: 32, vertex_z_mm: 0, clear_radius_mm: 8 },
              { surface_id: 'S2', radius_mm: -48, vertex_z_mm: 4, clear_radius_mm: 8 },
            ],
            media: ['N-BK7'],
          },
        },
        {
          model_id: 'm_l2',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S3', radius_mm: -36, vertex_z_mm: 0, clear_radius_mm: 7 },
              { surface_id: 'S4', radius_mm: 60, vertex_z_mm: 3, clear_radius_mm: 7 },
            ],
            media: ['N-BK7'],
          },
        },
      ],
      model_materials: [
        {
          material_id: 'N-BK7',
          dispersion: { kind: 'SELLMEIER', b: ['1.03961212', '0.231792344', '1.01046945'], c_um2: ['0.00600069867', '0.0200179144', '103.560653'] },
        },
      ],
      observations: [
        {
          observation_id: 'OBS_PROTO',
          pose: { position_mm: [0, 0, 34], quaternion_wxyz: [1, 0, 0, 0] },
          aperture: { shape: 'rectangle', half_width_mm: 4, half_height_mm: 3 },
        },
      ],
    })
    await leftSwitcher.getByRole('button', { name: '属性', exact: true }).click()
    await app.evaluate(({ BrowserWindow }, text) => {
      const win = BrowserWindow.getAllWindows()[0]!
      win.webContents.send('project:changed', {
        status: 'ok',
        action: 'opened',
        project: {
          sessionId: 'proto-smoke-session',
          name: 'proto-smoke.json',
          text,
          byteLength: Buffer.byteLength(text, 'utf8'),
          canUndo: false,
          canRedo: false,
        },
      })
    }, protoDocText)
    await page.getByRole('heading', { name: '原生组件', exact: true }).waitFor()
    await workspaceTabs.nth(1).click()
    await page.locator('#workspace-panel-opticalPath').getByLabel('光路投影', { exact: true }).selectOption('prototype')
    const protoSvg = page.locator('#workspace-panel-opticalPath .prototype-layout-svg')
    await protoSvg.waitFor()
    const protoLenses = protoSvg.locator('path.prototype-lens')
    assert.equal(await protoLenses.count(), 2)

    // 1. Plain single-click on L1_PROTO selects it in Prototype 2D and updates left-panel Inspector
    await protoLenses.nth(0).click()
    assert.ok(((await protoLenses.nth(0).getAttribute('class')) ?? '').includes('prototype-selected'), 'Expected L1_PROTO to receive prototype-selected on single click')
    assert.equal(await page.locator('.project-panel .inspector-hint').innerText(), '已选择')
    await page.locator('.project-panel .inspector-content').getByText('L1_PROTO', { exact: false }).waitFor()

    // 2. Plain single-click on L2_PROTO switches selection cleanly
    await protoLenses.nth(1).click()
    assert.ok(!((await protoLenses.nth(0).getAttribute('class')) ?? '').includes('prototype-selected'))
    assert.ok(((await protoLenses.nth(1).getAttribute('class')) ?? '').includes('prototype-selected'), 'Expected L2_PROTO to receive prototype-selected on single click')
    await page.locator('.project-panel .inspector-content').getByText('L2_PROTO', { exact: false }).waitFor()

    // 3. Dragging >= 3px starting directly over L1_PROTO pans the 2D section and suppresses synthetic click so L2_PROTO stays selected
    const readProtoGroupTransform = async () => (await protoSvg.locator('> g').first().getAttribute('transform')) ?? ''
    const transformBeforePan = await readProtoGroupTransform()
    const l1Box = await protoLenses.nth(0).boundingBox()
    assert.ok(l1Box)
    const l1Cx = l1Box.x + l1Box.width / 2
    const l1Cy = l1Box.y + l1Box.height / 2
    await page.mouse.move(l1Cx, l1Cy)
    await page.mouse.down({ button: 'left' })
    await page.mouse.move(l1Cx + 52, l1Cy + 24, { steps: 5 })
    await page.mouse.up({ button: 'left' })
    const transformAfterPan = await readProtoGroupTransform()
    assert.notEqual(transformAfterPan, transformBeforePan, 'Expected dragging on PrototypeSectionCanvas to update pan transform')
    assert.ok(!((await protoLenses.nth(0).getAttribute('class')) ?? '').includes('prototype-selected'), 'Expected drag release over L1_PROTO not to trigger click selection')
    assert.ok(((await protoLenses.nth(1).getAttribute('class')) ?? '').includes('prototype-selected'), 'Expected L2_PROTO selection to remain intact after drag pan')

    await leftSwitcher.getByRole('button', { name: '项目资源管理器', exact: true }).click()

    // 4. Real Chromium bounding-box & computed-style alignment checks across Header, Toolbar, Optical Path, Native Components, and Design -> Analysis
    const headerToolbarMetrics = await page.evaluate(() => {
      const themeBtn = document.querySelector<HTMLElement>('header.header .theme-button')!.getBoundingClientRect()
      const langSel = document.querySelector<HTMLElement>('header.header .language-control select')!.getBoundingClientRect()
      const toolbarBtns = Array.from(document.querySelectorAll<HTMLElement>('.toolbar .actions > button')).map(el => el.getBoundingClientRect())
      const moreSummary = document.querySelector<HTMLElement>('.toolbar .more-actions summary')!.getBoundingClientRect()
      const plotControls = Array.from(
        document.querySelectorAll<HTMLElement>('#workspace-panel-opticalPath .plot-controls > select, #workspace-panel-opticalPath .plot-controls > button, #workspace-panel-opticalPath .plot-controls > .plot-toggle'),
      ).map(el => el.getBoundingClientRect())
      return { themeBtn, langSel, toolbarBtns, moreSummary, plotControls }
    })
    assert.ok(Math.abs(headerToolbarMetrics.themeBtn.height - headerToolbarMetrics.langSel.height) <= 1, 'Header theme button and language select must match height')
    assert.ok(Math.abs((headerToolbarMetrics.themeBtn.top + headerToolbarMetrics.themeBtn.bottom) / 2 - (headerToolbarMetrics.langSel.top + headerToolbarMetrics.langSel.bottom) / 2) <= 1, 'Header controls must share vertical centerline')
    for (const r of [...headerToolbarMetrics.toolbarBtns, headerToolbarMetrics.moreSummary]) {
      assert.ok(Math.abs(r.height - 30) <= 1, `Expected 30px toolbar control height, got ${r.height}`)
      assert.ok(Math.abs(r.top - headerToolbarMetrics.toolbarBtns[0]!.top) <= 1, 'Top toolbar buttons and overflow summary must align on one horizontal baseline')
    }
    for (const r of headerToolbarMetrics.plotControls) {
      assert.ok(Math.abs(r.height - 28) <= 1, `Expected 28px optical-path toolbar control height, got ${r.height}`)
    }

    // Check Design -> Native Components (ModelEditor selector bar & Scalar input/button alignment)
    await workspaceTabs.nth(0).click()
    await page.locator('.model-editor').getByLabel('组件', { exact: true }).selectOption('L1_PROTO')
    await page.locator('.model-editor').getByLabel('共享几何操作', { exact: true }).selectOption('all')
    const modelAlignment = await page.evaluate(() => {
      const selects = Array.from(document.querySelectorAll<HTMLElement>('.model-editor .model-selector-bar select')).map(el => el.getBoundingClientRect())
      const scalar = document.querySelector<HTMLElement>('.model-editor .scalar-control')!
      const sInput = scalar.querySelector<HTMLElement>('input')!.getBoundingClientRect()
      const sBtn = scalar.querySelector<HTMLElement>('button')!.getBoundingClientRect()
      return { selects, sInput, sBtn }
    })
    assert.ok(modelAlignment.selects.length >= 2)
    assert.ok(Math.abs(modelAlignment.selects[0]!.bottom - modelAlignment.selects[1]!.bottom) <= 1, 'ModelEditor primary selector dropdowns must share bottom baseline')
    for (const r of modelAlignment.selects) {
      assert.ok(Math.abs(r.height - 30) <= 1, `Expected 30px ModelEditor select height, got ${r.height}`)
      if (Math.abs(r.bottom - modelAlignment.selects[0]!.bottom) <= 18) {
        assert.ok(Math.abs(r.bottom - modelAlignment.selects[0]!.bottom) <= 1, 'Same-row ModelEditor selector dropdowns must share bottom baseline')
      }
    }
    assert.ok(Math.abs(modelAlignment.sInput.height - modelAlignment.sBtn.height) <= 1, 'Scalar input and Apply button must match height')
    assert.ok(Math.abs(modelAlignment.sInput.top - modelAlignment.sBtn.top) <= 1, 'Scalar input and Apply button must align vertically')
    assert.ok(modelAlignment.sBtn.left - modelAlignment.sInput.right >= 3, 'Scalar input and Apply button must have clean horizontal gap')

    // Check Design -> Analysis (Quick icon grid, Query form selects + Run / Pin / Auto-run CTA alignment, Tolerance toggles, DFX KPI strip)
    await workspaceTabs.nth(2).click()
    await page.locator('#workspace-panel-analysis').getByLabel('分析', { exact: true }).selectOption('sensor-imaging')
    await page.locator('#workspace-panel-analysis .analysis-params-drawer > summary').click()
    const analysisAlignment = await page.evaluate(() => {
      const iconBar = document.querySelector<HTMLElement>('#workspace-panel-analysis .analysis-icon-bar')!
      const iconBarDisplay = getComputedStyle(iconBar).display
      const iconRects = Array.from(iconBar.querySelectorAll<HTMLElement>('.analysis-icon-btn')).map(el => el.getBoundingClientRect())
      const qForm = document.querySelector<HTMLElement>('#workspace-panel-analysis .query-form')!
      const qFormAlign = getComputedStyle(qForm).alignItems
      const selects = Array.from(qForm.querySelectorAll<HTMLElement>(':scope > label > select')).map(el => el.getBoundingClientRect())
      const actionBtns = Array.from(qForm.querySelectorAll<HTMLElement>('.query-form-actions > button')).map(el => el.getBoundingClientRect())
      const inlineCheckbox = qForm.querySelector<HTMLElement>('.analysis-params-drawer .checkbox-inline')!
      const checkboxDir = getComputedStyle(inlineCheckbox).flexDirection
      const checkboxInputWidth = inlineCheckbox.querySelector<HTMLElement>('input')!.getBoundingClientRect().width
      return { iconBarDisplay, iconRects, qFormAlign, selects, actionBtns, checkboxDir, checkboxInputWidth }
    })
    assert.equal(analysisAlignment.iconBarDisplay, 'grid')
    assert.equal(analysisAlignment.qFormAlign, 'flex-end')
    for (const r of analysisAlignment.iconRects) {
      assert.ok(Math.abs(r.height - 30) <= 1, `Expected 30px analysis quick-icon button height, got ${r.height}`)
    }
    assert.equal(analysisAlignment.selects.length, 2)
    assert.equal(analysisAlignment.actionBtns.length, 3)
    for (const s of analysisAlignment.selects) {
      assert.ok(Math.abs(s.height - 30) <= 1, `Expected 30px query-form select height, got ${s.height}`)
      assert.ok(s.width >= 84, `Expected balanced query-form select width >= 84px, got ${s.width}`)
    }
    assert.ok(Math.abs(analysisAlignment.selects[0]!.bottom - analysisAlignment.selects[1]!.bottom) <= 1, 'Analysis and Monitor selects must share bottom baseline')
    for (const b of analysisAlignment.actionBtns) {
      assert.ok(Math.abs(b.height - 30) <= 1, `Expected 30px query-form action button height, got ${b.height}`)
      // If a button sits on the same row as the selects, its top & bottom must match the selects (never floating mid-label)
      if (Math.abs(b.bottom - analysisAlignment.selects[0]!.bottom) <= 12) {
        assert.ok(Math.abs(b.bottom - analysisAlignment.selects[0]!.bottom) <= 1, `Expected query-form button bottom (${b.bottom}) to align flush with select bottom (${analysisAlignment.selects[0]!.bottom})`)
      }
    }
    assert.equal(analysisAlignment.checkboxDir, 'row')
    assert.ok(analysisAlignment.checkboxInputWidth <= 18, `Expected compact checkbox width <= 18px, got ${analysisAlignment.checkboxInputWidth}`)

    // Check Tolerance toggles & parameter table checkbox sizing + DFX KPI strip grid
    await page.locator('#workspace-panel-analysis').getByRole('tab', { name: '公差与灵敏度', exact: true }).click()
    await page.locator('#workspace-panel-analysis .tolerance-workbench .analysis-params-drawer > summary').click()
    const tolAlignment = await page.evaluate(() => {
      const toggle = document.querySelector<HTMLElement>('.tolerance-workbench .query-form label.plot-toggle')!
      const toggleStyle = getComputedStyle(toggle)
      const toggleRect = toggle.getBoundingClientRect()
      const tableCb = document.querySelector<HTMLElement>('.tolerance-param-table input[type="checkbox"]')!.getBoundingClientRect()
      const tableCell = document.querySelector<HTMLElement>('.tolerance-param-table td:first-child')!.getBoundingClientRect()
      return { dir: toggleStyle.flexDirection, toggleHeight: toggleRect.height, cbWidth: tableCb.width, cellWidth: tableCell.width }
    })
    assert.equal(tolAlignment.dir, 'row')
    assert.ok(Math.abs(tolAlignment.toggleHeight - 30) <= 1, `Expected 30px tolerance plot-toggle height, got ${tolAlignment.toggleHeight}`)
    assert.ok(tolAlignment.cbWidth <= 18 && tolAlignment.cbWidth < tolAlignment.cellWidth, `Expected table checkbox (${tolAlignment.cbWidth}px) to fit inside first column (${tolAlignment.cellWidth}px)`)

    await page.locator('#workspace-panel-analysis').getByRole('tab', { name: '实体/重量/DFX', exact: true }).click()
    const dfxGridDisplay = await page.evaluate(() => getComputedStyle(document.querySelector('.dfx-workbench .tolerance-kpi-strip')!).display)
    assert.equal(dfxGridDisplay, 'grid')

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
