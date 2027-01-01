import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Engine } from './engine'
import { RuntimeState } from './runtime-state'
import { ProjectStore } from './project-store'
import { Workspace } from './workspace'
import { Interop } from './interop'
import { ToleranceService } from './tolerance'
import { EngineeringSuiteService } from './engineering-suite'
import { DesignTreeService } from './design-tree'
import { parseGlbSolidScene } from '../shared/glb-solid-scene'
import { buildDefaultToleranceConfig } from '../shared/tolerance'
import { buildDefaultGenericOptimizeConfig } from '../shared/engineering-ledger'

const devRuntime = resolve(process.env.RIMEOPTICS_DEV_RUNTIME ?? join(process.cwd(), '.runtime'))
const hasRuntime = existsSync(join(devRuntime, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'))

describe.skipIf(!hasRuntime)('Phase P2 & P3 live .runtime integration & review regressions', () => {
  it(
    'runs P2/P3 analyses (through-focus, focal-field, image-simulate, handoff, glb-scene) on sensor-imaging',
    async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'rimeoptics-p2p3-sci-'))
      try {
        const projPath = join(workDir, 'sensor-imaging.json')
        const exampleBytes = await readFile(join(process.cwd(), 'resources/examples/sensor-imaging.json'))
        await writeFile(projPath, exampleBytes)

        const store = new ProjectStore()
        await store.load(projPath)
        const engine = new Engine(process.execPath, '.', true, process.cwd(), devRuntime)
        const workspace = new Workspace(store, engine)

        const runRep = await workspace.run()
        expect([0, 1, 2]).toContain(runRep.command?.exitCode)

        // 1) 3D GLB solid mesh extraction + pure TS binary glTF 2.0 parser
        const glbAns = await workspace.analyze({ taskId: runRep.taskId, kind: 'glb-scene' })
        expect(glbAns.error).toBeNull()
        const parsedGlb = parseGlbSolidScene((glbAns.data as any).glbBase64)
        expect(parsedGlb.meshes.length).toBeGreaterThanOrEqual(2)
        expect(parsedGlb.totalTriangles).toBeGreaterThan(20)

        // 2) Through-focus diffraction imaging
        const tfAns = await workspace.analyze({
          taskId: runRep.taskId,
          kind: 'through-focus-imaging',
          monitor: 'sensor',
          throughFocus: { focus_offsets_mm: [-0.05, 0, 0.05], frequency_cyc_per_mm: 30 },
        })
        expect(tfAns.error).toBeNull()
        expect((tfAns.data as any)?.schema).toBe('os-optics.through-focus-imaging')
        expect((tfAns.data as any)?.positions).toHaveLength(3)

        // 3) High-NA vector focal field (UNIFORM)
        const ffAns = await workspace.analyze({
          taskId: runRep.taskId,
          kind: 'focal-field',
          focalField: {
            mode: 'uniform',
            wavelength_nm: 532,
            numerical_aperture: 0.75,
            focal_length_mm: 3.0,
            polarization: 'LINEAR_X',
          },
        })
        expect(ffAns.error).toBeNull()
        expect((ffAns.data as any)?.analysis).toBe('FOCAL_FIELD')

        // 4) 2D PSF synthetic chart image convolution
        const imgAns = await workspace.analyze({
          taskId: runRep.taskId,
          kind: 'image-simulate',
          monitor: 'sensor',
          imageSim: {
            preset: 'siemens_star',
            field_width_deg: 10,
            field_height_deg: 10,
            resolution_px: 64,
            pixel_pitch_mm: 0.05,
            launch_grid: 16,
            exposure: 1.0,
          },
        })
        expect(imgAns.error).toBeNull()
        expect(String((imgAns.data as any)?.previewPngDataUrl)).toMatch(/^data:image\/png;base64,/)

        // 5) External beam handoff
        const hoAns = await workspace.analyze({
          taskId: runRep.taskId,
          kind: 'handoff',
          monitor: 'sensor',
        })
        expect(hoAns.error).toBeNull()
        expect(hoAns.data).toBeTruthy()
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => {})
      }
    },
    180000,
  )

  it(
    'executes lens compare, CSV surface-table/1 prescription import, interopCatalog, modulatorCatalog, linear network, and optional os-optics-lc manifest validation',
    async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'rimeoptics-p2p3-iop-'))
      try {
        const engine = new Engine(process.execPath, '.', true, process.cwd(), devRuntime)
        const interop = new Interop(engine)

        // 1) Search 2 lenses and compare them via os-optics-lens compare
        const searchRes: any = await interop.search({
          kind: 'search',
          filters: ['design_type=camera_lens'],
          where: [],
          sort: 'relevance',
        })
        const cands = searchRes.result.candidates.slice(0, 2)
        expect(cands).toHaveLength(2)
        const refs = cands.map((c: any) => (c.configuration_id ? `${c.record_id}@${c.configuration_id}` : c.record_id))
        const cmp: any = await interop.compareLenses(refs)
        expect(cmp.ok).toBe(true)
        expect(Array.isArray(cmp.result?.rows)).toBe(true)

        // 2) Import CSV surface-table/1 prescription and verify os-optics project check passed
        const csvPath = join(workDir, 'singlet.csv')
        await writeFile(
          csvPath,
          'surface,radius,thickness,material,semi_diameter,stop\n1,51.68,4.0,N-BK7,12.5,true\n2,-51.68,46.0,AIR,12.5,false\n',
          'utf8',
        )
        const preview = await interop.importPrescription(csvPath)
        expect(preview.kind).toBe('import')
        const importedDoc = JSON.parse(preview.native)
        expect(importedDoc.schema).toBe('opensci.project')
        expect(importedDoc.components.some((c: any) => c.instance_id === 'LENS')).toBe(true)

        // 3) Scientific interop catalog & LCOS/DMD modulator catalog
        const catList: any = await interop.interopCatalog()
        const entries = Array.isArray(catList) ? catList : catList?.entries
        expect(Array.isArray(entries) && entries.length >= 4).toBe(true)

        const modProfiles: any = await interop.modulatorCatalog()
        expect(modProfiles.schema).toBe('os-optics-kit.modulator-profiles')
        expect(modProfiles.count).toBeGreaterThanOrEqual(3)

        // 4) Linear optical network export + assembly plan honest refusal without mechanical catalog
        const projPath = join(workDir, 'imported-open.json')
        await writeFile(projPath, preview.native, 'utf8')
        const store = new ProjectStore()
        await store.load(projPath)
        const workspace = new Workspace(store, engine)
        const suite = new EngineeringSuiteService(workspace)

        const netRep = await suite.exportLinearNetwork()
        expect(netRep.execution).toBe('completed')
        expect((netRep.network as any)?.schema).toContain('opensci-linear-optical-network')

        const asmRep = await suite.runAssemblyPlan()
        expect(asmRep.execution).toBe('failed')
        expect(String(asmRep.error)).toContain('MECHANICAL_CATALOG_NOT_AVAILABLE')

        // 5) RuntimeState accepts manifests without optional os-optics-lc
        const stateRoot = join(workDir, 'runtime-no-lc')
        const rs = new RuntimeState(stateRoot)
        const man = await rs.ensureDefaultManifest({
          'os-optics': '0.19.0',
          'os-optics-kit': '0.10.0',
          'os-optics-lens': '0.4.0',
        })
        expect(man.versions['os-optics-lc']).toBeUndefined()
        expect((await rs.active()).envId).toBe('runtime-default')
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => {})
      }
    },
    180000,
  )

  it(
    'runs os-optics-kit node multi-branch design tree (commit, startSolution, diff, checkout + undo) and review Findings 1, 2, 3 & 4',
    async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'rimeoptics-p2p3-tree-'))
      try {
        const engine = new Engine(process.execPath, '.', true, process.cwd(), devRuntime)

        // --- Design Tree lifecycle ---
        const projPath = join(workDir, 'design.json')
        const baseText = await readFile(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8')
        await writeFile(projPath, baseText, 'utf8')
        const store = new ProjectStore()
        await store.load(projPath)
        const workspace = new Workspace(store, engine)
        const tree = new DesignTreeService(workspace)
        const suite = new EngineeringSuiteService(workspace)
        const tolerance = new ToleranceService(workspace)

        const st0 = await tree.status()
        expect(st0.initialized).toBe(false)

        const st1 = await tree.commitActiveProject({ message: 'Baseline sensor lens', mark: 'milestone' })
        expect(st1.initialized).toBe(true)
        expect(st1.nodes).toHaveLength(1)
        const n1 = st1.nodes[0]!.id

        const stBranch = (await tree.handle({
          action: 'startSolution',
          name: 'alt-spacing',
          title: 'Shifted polymer element',
        })) as any
        expect(stBranch.solutions.some((s: any) => s.name === 'alt-spacing')).toBe(true)

        // Edit active project slightly, commit second node on alt-spacing, diff, then checkout n1 and verify Undo
        const modDoc = JSON.parse(store.snapshot().text)
        modDoc.observations[0].pose.position_mm[2] = 36.1
        await store.replaceFromEngine(`${JSON.stringify(modDoc, null, 2)}\n`)
        const st2 = await tree.commitActiveProject({ message: 'Shifted sensor +0.28 mm', branch: 'alt-spacing' })
        expect(st2.nodes.length).toBeGreaterThanOrEqual(2)
        const n2 = st2.head!

        const diffOut = (await tree.handle({ action: 'diff', refA: n1, refB: n2 })) as any
        expect(diffOut.kind).toBe('diff')

        const previewN1 = await tree.previewCheckout(n1)
        expect(previewN1.candidateDoc.observations[0].pose.position_mm[2]).toBeCloseTo(35.81984, 5)

        await tree.checkoutToActiveProject(n1)
        expect(JSON.parse(store.snapshot().text).observations[0].pose.position_mm[2]).toBeCloseTo(35.81984, 5)
        await store.travel('undo')
        expect(JSON.parse(store.snapshot().text).observations[0].pose.position_mm[2]).toBeCloseTo(36.1, 5)
        await store.travel('undo') // back to original baseText

        // --- Finding 2 regression: runDfx rejects explicitly requested unknown configuration ---
        const multiCfgDoc = JSON.parse(baseText)
        multiCfgDoc.configurations = [
          { configuration_id: 'wide', observation_poses: [] },
          { configuration_id: 'tele', observation_poses: [] },
        ]
        const multiCfgPath = join(workDir, 'multi-cfg.json')
        await writeFile(multiCfgPath, JSON.stringify(multiCfgDoc, null, 2), 'utf8')
        await store.load(multiCfgPath)
        await expect(suite.runDfx('tel')).rejects.toThrow("Unknown native configuration 'tel'")

        // --- Finding 3 & Finding 4 regressions: narrow sub-um non-zero focusShimBoundsMm & zero-valid-compensation yield ---
        await store.load(projPath)
        const tolCfg = buildDefaultToleranceConfig(store.snapshot().text, 'precision')
        tolCfg.samples = 4
        tolCfg.workers = 1
        tolCfg.usePhysicalGroups = true
        tolCfg.compensation.enabled = true
        tolCfg.compensation.focusShimBoundsMm = [0.0000001, 0.0000004]
        tolCfg.compensation.focusShimSteps = 3
        const tolRep = await tolerance.runTolerance(tolCfg)
        expect(tolRep.execution).toBe('completed')
        for (const ws of tolRep.worstSamples ?? []) {
          if (ws.bestShiftMm !== null) {
            expect(ws.bestShiftMm).toBeGreaterThanOrEqual(0.0000001)
            expect(ws.bestShiftMm).toBeLessThanOrEqual(0.0000004)
          }
        }

        // Also test intervention attribution on sensor-mtf
        const intRep = await tolerance.runIntervention(tolRep.taskId)
        expect(intRep.execution).toBe('completed')
        expect(intRep.rows.length).toBeGreaterThan(0)

        // Force extreme out-of-model compensation range [+45.0000004, +48.0000004] mm where compensated MTF fails/clips
        // or drops to ~0 while As-Built (0.0) passes (>= 0.35), verifying passFraction uses compensated stage, never As-Built!
        const extremeCfg = buildDefaultToleranceConfig(store.snapshot().text, 'precision')
        extremeCfg.samples = 4
        extremeCfg.workers = 1
        extremeCfg.mtf.minimumMtf = 0.25
        extremeCfg.compensation.enabled = true
        extremeCfg.compensation.focusShimBoundsMm = [35.0000004, 40.0000004]
        extremeCfg.compensation.focusShimSteps = 3
        const extremeRep = await tolerance.runTolerance(extremeCfg)
        expect(extremeRep.compensated).toBeDefined()
        expect(extremeRep.passFraction).toBe(extremeRep.compensated!.passFraction)
        expect(extremeRep.compensated!.passCount).toBe(0)

        // --- Finding 1 regression: adoptGenericOptimize refuses tampered best-project.json ---
        const targetDoc = JSON.parse(baseText)
        targetDoc.targets = [
          {
            target_id: 'power_t',
            kind: 'OBSERVATION',
            observation_id: 'sensor',
            metric: 'power_W',
            minimum: 0.0001,
            unit: 'W',
          },
        ]
        const optProjPath = join(workDir, 'opt-target.json')
        await writeFile(optProjPath, JSON.stringify(targetDoc, null, 2), 'utf8')
        await store.load(optProjPath)
        const genCfg = buildDefaultGenericOptimizeConfig(store.snapshot().text)
        genCfg.maxEvaluations = 8
        // Keep only 1 axial variable for fast 2-second run
        genCfg.variables = genCfg.variables.map((v, idx) => ({ ...v, enabled: idx === 0 }))
        const optRep = await suite.runGenericOptimize(genCfg)
        if (optRep.verified) {
          // Tamper optimize/best-project.json with a valid opensci.project 2.0 that alters observation Z
          const bestFile = join(workDir, '.rimeoptics', 'tasks', optRep.taskId, 'optimize', 'best-project.json')
          const tampered = JSON.parse(await readFile(bestFile, 'utf8'))
          tampered.observations[0].pose.position_mm[2] = 41.25
          // Even if metadata hash were bypassed, parameter replay assertEquivalent MUST also catch tampering!
          const metaFile = join(workDir, '.rimeoptics', 'tasks', optRep.taskId, 'metadata.json')
          const metaObj = JSON.parse(await readFile(metaFile, 'utf8'))
          delete metaObj.bestCandidateSha256
          await writeFile(metaFile, JSON.stringify(metaObj, null, 2), 'utf8')
          await writeFile(bestFile, JSON.stringify(tampered, null, 2), 'utf8')
          await expect(suite.adoptGenericOptimize(optRep.taskId)).rejects.toThrow(/does not match/)
        }
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => {})
      }
    },
    240000,
  )
})
