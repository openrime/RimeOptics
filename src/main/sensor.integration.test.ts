import { expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Workspace } from './workspace'
import { Engine } from './engine'
import { ProjectStore } from './project-store'
import { defaultSensor } from '../renderer/sensor-view'
import { defaultChromatic } from '../renderer/chromatic-view'
import { analysisSvg } from './science-export'
const runtimeCwd = existsSync(resolve('.runtime/venv/Scripts/python.exe')) ? process.cwd() : existsSync(resolve('../../.runtime/venv/Scripts/python.exe')) ? resolve('../..') : process.cwd()
const available = existsSync(join(runtimeCwd, '.runtime/venv/Scripts/python.exe'))
it.skipIf(!available)('installed Engine converges public native imaging model, computes CA & distortion, persists pins and exports real curves',async()=>{
 const root=join(process.cwd(),'.thinkrail/context/_sensor-validation',String(Date.now()))
 await mkdir(root,{recursive:true})
 const store=new ProjectStore(), engine=new Engine(process.execPath,process.cwd(),true,runtimeCwd), workspace=new Workspace(store,engine)
 const path=join(root,'imaging.json');await workspace.create(path,true)
 const run=await workspace.run()
 const answer=await workspace.analyze({taskId:run.taskId,kind:'sensor-imaging',monitor:'sensor',sensor:defaultSensor})
 expect(answer.error).toBeNull();expect(answer.command.exitCode).toBe(0)
 const data=answer.data as any
 expect(data.positions[0].fields).toHaveLength(3)
 const axial=data.positions[0].fields[0]
 expect(axial.mtf).toHaveLength(5)
 expect(axial.mtf[4].meridional.numerical.converged).toBe(true)
 expect(axial.mtf[4].meridional.value).toBeCloseTo(.494611818503868,10)
 expect(data.positions[0].fields[1].distortion.measured_focal_length.ideal_mm).toHaveLength(2)

 const caAnswer=await workspace.analyze({taskId:run.taskId,kind:'chromatic-aberration',monitor:'sensor',chromatic:defaultChromatic})
 expect(caAnswer.error).toBeNull();expect(caAnswer.command.exitCode).toBe(0)
 const caData=caAnswer.data as any
 expect(caData.longitudinal.status).toBe('MODELED')
 expect(caData.longitudinal.axial_span_mm).toBeGreaterThan(0.01)
 expect(caData.lateral.status).toBe('MODELED')
 expect(caData.lateral.max_displacement_mm).toBeGreaterThan(0.001)

 await workspace.history(answer.analysisId)
 await workspace.history(caAnswer.analysisId)
 const reopened=new ProjectStore();await reopened.load(path)
 const restored=new Workspace(reopened,engine)
 const restoredPins=await restored.history()
 expect(restoredPins.map(p=>p.analysisId)).toEqual([answer.analysisId,caAnswer.analysisId])
 await expect(restored.analysisById('../../outside')).rejects.toThrow('identity')
 const svg=analysisSvg(answer);expect(svg).toContain('cycles/mm');expect(svg).toContain('<path')
 const caSvg=analysisSvg(caAnswer);expect(caSvg).toContain('Chromatic Aberration (CA)');expect(caSvg).toContain('<path')
 await writeFile(join(root,'mtf.svg'),svg)
 await writeFile(join(root,'ca.svg'),caSvg)
 await writeFile(join(root,'analysis-evidence.json'),JSON.stringify({answer,caAnswer},null,2))
},180000)
