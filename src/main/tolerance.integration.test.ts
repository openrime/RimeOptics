import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Engine } from './engine'
import { Interop } from './interop'
import { OperationHistory } from './operation-history'
import { Optimization } from './optimization'
import { ProjectStore } from './project-store'
import { prototypeLayoutSvg, toleranceStudySvg } from './science-export'
import { ToleranceService } from './tolerance'
import { Workspace } from './workspace'
import { createOpticalTools } from './agent-tools'
import { buildDefaultToleranceConfig } from '../shared/tolerance'

const runtimeRoot = process.env.RIMEOPTICS_DEV_RUNTIME
  ? resolve(process.env.RIMEOPTICS_DEV_RUNTIME)
  : resolve('.runtime')
const runtimePython = join(
  runtimeRoot,
  'venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)
const hasRuntime = existsSync(runtimePython)

describe('Main-process Prototype Section, ToleranceService, Report Export & Agent Tools', () => {
  it('registers run_sensitivity_analysis and run_tolerance_study as auto-executing non-mutating Agent tools', () => {
    const store = new ProjectStore()
    const engine = new Engine(process.execPath, '.', true, process.cwd())
    const workspace = new Workspace(store, engine)
    const operations = new OperationHistory(store, engine)
    const interop = new Interop(engine)
    const optimization = new Optimization(workspace)
    const tolerance = new ToleranceService(workspace)

    const tools = createOpticalTools({
      workspace,
      operations,
      interop,
      optimization,
      tolerance,
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })
    const sensTool = tools.find(t => t.name === 'run_sensitivity_analysis')
    const tolTool = tools.find(t => t.name === 'run_tolerance_study')
    expect(sensTool).toBeDefined()
    expect(tolTool).toBeDefined()
    expect(sensTool?.annotations?.requiresApproval).toBe(false)
    expect(tolTool?.annotations?.requiresApproval).toBe(false)
  })

  it.skipIf(!hasRuntime)(
    'extracts real Engine optical_section & inspect_optical_solids during Workspace.run and runs sensor-mtf & kit-targets tolerance/sensitivity end-to-end',
    async () => {
      const scratch = resolve('.thinkrail/context/_tolerance-integration', `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
      await mkdir(scratch, { recursive: true })

      const store = new ProjectStore()
      const engine = new Engine(process.execPath, '.', true, process.cwd(), runtimeRoot)
      const workspace = new Workspace(store, engine)
      const interop = new Interop(engine)
      const tolerance = new ToleranceService(workspace)

      // 1. Sensor-imaging project: Workspace.run section/solids extraction + sensor-mtf sensitivity & Monte Carlo tolerance
      const sensorBytes = await readFile(resolve('resources/examples/sensor-imaging.json'))
      const sensorPath = join(scratch, 'sensor-imaging.json')
      await writeFile(sensorPath, sensorBytes)
      await store.load(sensorPath)

      const runReport = await workspace.run()
      expect([0, 1, 2, 3]).toContain(runReport.command.exitCode)
      const protoSec = (runReport.science as any)?.['prototype_section.json']
      expect(protoSec?.schema).toBe('rimeoptics.prototype_section')
      expect(protoSec?.section?.schema).toBe('opensci.optical_section')
      expect(protoSec?.solids?.schema).toBe('opensci.optical_solids_report')
      expect(protoSec?.solids?.status).toBe('VALID')
      // Task commands.json must remain strictly [runReport.command]
      expect(JSON.parse(await readFile(join(runReport.taskDirectory, 'commands.json'), 'utf8'))).toEqual([runReport.command])

      const layoutSvg = prototypeLayoutSvg({
        projectText: store.snapshot().text,
        projectName: 'sensor-imaging.json',
        inputSha256: runReport.inputSha256,
        runReport,
        theme: 'light',
      })
      expect(layoutSvg).toContain('<svg')
      expect(layoutSvg).toContain('TTL ')

      const mtfCfg = buildDefaultToleranceConfig(store.snapshot().text, 'precision')
      mtfCfg.samples = 4
      mtfCfg.verifySeed = true
      // Keep 3 representative DOFs for fast deterministic CI/integration execution
      mtfCfg.parameters = mtfCfg.parameters.map((p, idx) => ({ ...p, enabled: idx < 3 }))

      const mtfSens = await tolerance.runSensitivity(mtfCfg)
      expect(mtfSens.execution).toBe('completed')
      expect(mtfSens.error).toBeNull()
      expect(mtfSens.mode).toBe('sensor-mtf')
      expect(mtfSens.sensitivityRows).toHaveLength(3)
      expect(toleranceStudySvg(mtfSens)).toContain('Sensitivity Tornado')

      const mtfTol = await tolerance.runTolerance(mtfCfg)
      expect(mtfTol.execution).toBe('completed')
      expect(mtfTol.error).toBeNull()
      expect(mtfTol.seedVerified).toBe(true)
      expect(mtfTol.requestedSamples).toBe(4)
      expect(mtfTol.asBuilt?.values.length).toBe(4)
      expect(mtfTol.compensated?.values.length).toBe(4)
      expect(await tolerance.read(mtfTol.taskId)).toEqual(mtfTol)

      // Non-zero-crossing focusShimBoundsMm [0.12, 0.20]: As-Built still evaluates 0.0, while compensated bestShiftMm stays strictly in [0.12, 0.20]
      const nonZeroShimCfg = structuredClone(mtfCfg)
      nonZeroShimCfg.samples = 3
      nonZeroShimCfg.verifySeed = false
      nonZeroShimCfg.compensation.enabled = true
      nonZeroShimCfg.compensation.focusShimBoundsMm = [0.12, 0.20]
      nonZeroShimCfg.compensation.focusShimSteps = 5
      const nonZeroShimTol = await tolerance.runTolerance(nonZeroShimCfg)
      expect(nonZeroShimTol.execution).toBe('completed')
      expect(nonZeroShimTol.asBuilt?.values.length).toBe(3)
      expect(nonZeroShimTol.compensated?.shiftsMm?.length).toBe(3)
      for (const sh of nonZeroShimTol.compensated?.shiftsMm ?? []) {
        expect(sh).toBeGreaterThanOrEqual(0.12 - 1e-9)
        expect(sh).toBeLessThanOrEqual(0.20 + 1e-9)
      }
      for (const ws of nonZeroShimTol.worstSamples ?? []) {
        if (ws.bestShiftMm !== null) {
          expect(ws.bestShiftMm).toBeGreaterThanOrEqual(0.12 - 1e-9)
          expect(ws.bestShiftMm).toBeLessThanOrEqual(0.20 + 1e-9)
        }
      }

      const mtfExportDir = join(scratch, 'export-mtf-tol')
      const mtfCtx = await tolerance.resolveStudyForExport(mtfTol.taskId, mtfSens.taskId)
      const mtfExported = await interop.exportProject(sensorPath, store.bytes(), mtfExportDir, 'tolerance-report', null, mtfCtx)
      expect(mtfExported.files).toContain('tolerance-report.json')
      expect(mtfExported.files).toContain('tolerance-histogram.svg')
      expect(mtfExported.files).toContain('samples.csv')
      expect(mtfExported.files).toContain('loss-log.json')

      // 2. Kit-targets project (interop-optimization beam_expander): os-optics-kit sensitivity, tolerance (including 0/N honest cliff) & export tolerance-report
      const kitCaseBytes = await readFile(
        join(runtimeRoot, 'venv/Lib/site-packages/os_optics_kit/_data/cases/interop-optimization/project.json'),
      )
      const kitPath = join(scratch, 'expander.json')
      await writeFile(kitPath, kitCaseBytes)
      await store.load(kitPath)

      const kitCfg = buildDefaultToleranceConfig(store.snapshot().text, 'alignment')
      kitCfg.samples = 4
      kitCfg.workers = 1
      kitCfg.verifySeed = true
      kitCfg.compensation.enabled = false
      kitCfg.parameters = kitCfg.parameters.map((p, idx) => ({ ...p, enabled: idx < 2 }))

      const kitSens = await tolerance.runSensitivity(kitCfg)
      expect(kitSens.execution).toBe('completed')
      expect(kitSens.mode).toBe('kit-targets')
      expect(kitSens.sensitivityRows?.length).toBe(2)

      // Note: interop-optimization nominal L2=350 mm fails its tight collimated target, producing exitCode=1 (0/4 PASS) — MUST complete honestly, NOT fail!
      const kitTol = await tolerance.runTolerance(kitCfg)
      expect(kitTol.execution).toBe('completed')
      expect(kitTol.error).toBeNull()
      expect([0, 1]).toContain(kitTol.exitCode)
      expect(kitTol.seedVerified).toBe(true)
      expect(kitTol.requestedSamples).toBe(4)
      expect(kitTol.evaluatedSamples).toBe(4)

      const kitExportDir = join(scratch, 'export-kit-tol')
      const kitCtx = await tolerance.resolveStudyForExport(kitTol.taskId, kitSens.taskId)
      const kitExported = await interop.exportProject(kitPath, store.bytes(), kitExportDir, 'tolerance-report', null, kitCtx)
      expect(kitExported.files).toContain('tolerance-report.json')
      expect(kitExported.files).toContain('tolerance-report.md')
      expect(kitExported.files).toContain('tolerance-histogram.svg')
      expect(kitExported.files).toContain('loss-log.json')

      // Project isolation check: reading sensor-imaging task while expander.json is open must refuse
      await expect(tolerance.read(mtfTol.taskId)).rejects.toThrow('another project')
    },
    180000,
  )
})
