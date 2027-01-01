import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Engine } from './engine'
import { EngineeringSuiteService } from './engineering-suite'
import { Interop } from './interop'
import { OperationHistory } from './operation-history'
import { Optimization } from './optimization'
import { ProjectStore } from './project-store'
import { analysisSvg, sweepStudySvg } from './science-export'
import { ToleranceService } from './tolerance'
import { Workspace } from './workspace'
import { createOpticalTools } from './agent-tools'
import {
  buildDefaultGenericOptimizeConfig,
  buildDefaultSweepConfig,
  discoverProjectTunableParameters,
} from '../shared/engineering-ledger'

const runtimeRoot = process.env.RIMEOPTICS_DEV_RUNTIME
  ? resolve(process.env.RIMEOPTICS_DEV_RUNTIME)
  : resolve('.runtime')
const runtimePython = join(
  runtimeRoot,
  'venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)
const hasRuntime = existsSync(runtimePython)

describe('Phase P1+ Engineering Suite: Solids & DFX, Wave/Fan/Ghost Analyses, 1D/2D Sweep, Generic Optimize & Skills', () => {
  it('registers consult_optical_skill, screen_dfx_manufacturability, run_parameter_sweep, and extended analyze_simulation tools', () => {
    const store = new ProjectStore()
    const engine = new Engine(process.execPath, '.', true, process.cwd())
    const workspace = new Workspace(store, engine)
    const operations = new OperationHistory(store, engine)
    const interop = new Interop(engine)
    const optimization = new Optimization(workspace)
    const tolerance = new ToleranceService(workspace)
    const engineering = new EngineeringSuiteService(workspace)

    const tools = createOpticalTools({
      workspace,
      operations,
      interop,
      optimization,
      tolerance,
      engineering,
      getBinding: () => undefined,
      onProgress: () => {},
      onProjectMutated: () => {},
      onCalculationCompleted: () => {},
    })

    const skillTool = tools.find(t => t.name === 'consult_optical_skill')
    const dfxTool = tools.find(t => t.name === 'screen_dfx_manufacturability')
    const sweepTool = tools.find(t => t.name === 'run_parameter_sweep')
    const analyzeTool = tools.find(t => t.name === 'analyze_simulation')
    const adoptTool = tools.find(t => t.name === 'adopt_optimization_candidate')

    expect(skillTool?.annotations?.readOnly).toBe(true)
    expect(dfxTool?.annotations?.requiresApproval).toBe(false)
    expect(sweepTool?.annotations?.requiresApproval).toBe(false)
    expect((analyzeTool?.parameters as any)?.properties?.kind?.enum).toEqual(
      expect.arrayContaining(['imaging', 'ray-fans', 'ghosts']),
    )
    expect(adoptTool?.annotations?.requiresApproval).toBe(true)
  })

  it.skipIf(!hasRuntime)(
    'executes real .runtime skills consultation, DFX screening, imaging/ray-fans/ghosts analyses, 1D/2D sweeps, and generic optimization',
    async () => {
      const scratch = resolve('.thinkrail/context/_p1-engineering-integration', `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
      await mkdir(scratch, { recursive: true })

      const store = new ProjectStore()
      const engine = new Engine(process.execPath, '.', true, process.cwd(), runtimeRoot)
      const workspace = new Workspace(store, engine)
      const engineering = new EngineeringSuiteService(workspace)

      // 1. Live os-optics-kit skills list & show (UTF-8 isolated mode on Windows) + traversal refusal
      const skillList = await engineering.consultSkill('list')
      expect(skillList.mode).toBe('list')
      expect(skillList.content).toBeTruthy()
      const skillEntry = await engineering.consultSkill('SKILL.md')
      expect(skillEntry.mode).toBe('show')
      expect(String(skillEntry.content)).toContain('os-optics')
      await expect(engineering.consultSkill('../pyproject.toml')).rejects.toThrow(/Invalid optical skill reference/)

      // 2. Sensor-imaging project: DFX check + Workspace.analyze (imaging, ray-fans, ghosts) + 2D sensor-mtf sweep
      const sensorBytes = await readFile(resolve('resources/examples/sensor-imaging.json'))
      const sensorPath = join(scratch, 'sensor-imaging.json')
      await writeFile(sensorPath, sensorBytes)
      await store.load(sensorPath)

      const dfxReport = await engineering.runDfx()
      expect(dfxReport.execution).toBe('completed')
      expect(dfxReport.error).toBeNull()
      expect(dfxReport.profileStatus).toBe('PUBLIC_SCREENING')
      expect(dfxReport.ledger.available).toBe(true)
      expect(dfxReport.ledger.solidsStatus).toBe('VALID')
      expect(dfxReport.ledger.totals.bareVolumeCm3).toBeGreaterThan(0)
      expect(dfxReport.findings.length).toBeGreaterThan(0)

      const runReport = await workspace.run()
      expect([0, 1, 2, 3]).toContain(runReport.command.exitCode)
      const monitorId =
        (runReport.science as any)?.['optical_scene.json']?.observation_planes?.[0]?.observation_id ?? 'sensor'

      const imagingAns = await workspace.analyze({
        taskId: runReport.taskId,
        kind: 'imaging',
        monitor: monitorId,
      })
      expect(imagingAns.error).toBeNull()
      expect((imagingAns.data as any)?.analysis).toBe('IMAGING')
      const reloadedImaging = await workspace.analysisById(imagingAns.analysisId!)
      expect((reloadedImaging.data as any)?.analysis).toBe('IMAGING')
      expect(analysisSvg(imagingAns)).toContain('Diffraction Imaging')

      const fansAns = await workspace.analyze({
        taskId: runReport.taskId,
        kind: 'ray-fans',
        monitor: monitorId,
      })
      expect(fansAns.error).toBeNull()
      expect((fansAns.data as any)?.schema).toBe('os-optics-kit.ray-fans')
      expect(analysisSvg(fansAns)).toContain('Transverse Ray Aberration Fans')

      const ghostsAns = await workspace.analyze({
        taskId: runReport.taskId,
        kind: 'ghosts',
        monitor: monitorId,
      })
      expect(ghostsAns.error).toBeNull()
      expect((ghostsAns.data as any)?.analysis).toBe('GHOST_PATHS')
      expect(analysisSvg(ghostsAns)).toContain('Double-Reflection Ghost')

      // 2D sensor-mtf sweep (2x2 grid for fast integration execution)
      const disc = discoverProjectTunableParameters(store.snapshot().text)
      const sweep2dCfg = buildDefaultSweepConfig(store.snapshot().text)
      sweep2dCfg.axes[0]!.count = 2
      const secondCand = disc.candidates.find(c => c.name !== sweep2dCfg.axes[0]!.name)!
      sweep2dCfg.axes.push({
        name: secondCand.name,
        label: secondCand.label,
        unit: secondCand.unit,
        kind: secondCand.kind,
        start: secondCand.kind.startsWith('component_') ? -0.1 : secondCand.min,
        stop: secondCand.kind.startsWith('component_') ? 0.1 : secondCand.max,
        count: 2,
        ...(secondCand.modelId !== undefined ? { modelId: secondCand.modelId } : {}),
        ...(secondCand.surfaceIndex !== undefined ? { surfaceIndex: secondCand.surfaceIndex } : {}),
        ...(secondCand.kind.startsWith('surface_') ? { nominalValue: secondCand.nominal } : {}),
        ...(secondCand.instanceId !== undefined ? { instanceId: secondCand.instanceId } : {}),
      })
      const sweep2dRep = await engineering.runSweep(sweep2dCfg)
      expect(sweep2dRep.execution).toBe('completed')
      expect(sweep2dRep.dimensions).toBe(2)
      expect(sweep2dRep.samples).toHaveLength(4)
      expect(await engineering.readSweep(sweep2dRep.taskId)).toEqual(sweep2dRep)
      expect(sweepStudySvg(sweep2dRep)).toContain('2D Parameter Sweep')

      // 3. Target-bearing beam_expander template: 1D kit-targets sweep + generic optimization + verified adoption
      const beamPath = join(scratch, 'beam-expander.json')
      await workspace.create(beamPath, 'beam_expander')
      const beamText = store.snapshot().text
      const beamSweepCfg = buildDefaultSweepConfig(beamText)
      expect(beamSweepCfg.mode).toBe('kit-targets')
      beamSweepCfg.axes[0]!.count = 3
      const beamSweepRep = await engineering.runSweep(beamSweepCfg)
      expect(beamSweepRep.execution).toBe('completed')
      expect(beamSweepRep.mode).toBe('kit-targets')
      expect(beamSweepRep.samples).toHaveLength(3)
      expect(sweepStudySvg(beamSweepRep)).toContain('1D Parameter Sweep')

      const genOptCfg = buildDefaultGenericOptimizeConfig(beamText)
      genOptCfg.maxEvaluations = 14
      genOptCfg.variables = genOptCfg.variables.slice(0, 1)
      const genOptRep = await engineering.runGenericOptimize(genOptCfg)
      expect(genOptRep.execution).toBe('completed')
      expect(genOptRep.error).toBeNull()
      expect(await engineering.readGenericOptimize(genOptRep.taskId)).toEqual(genOptRep)
      if (genOptRep.verified) {
        const adopted = await engineering.adoptGenericOptimize(genOptRep.taskId)
        expect(adopted.name).toBe('beam-expander.json')
      }
    },
    180_000,
  )
})
