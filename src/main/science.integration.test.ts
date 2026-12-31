import { expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Engine } from './engine'
import { Workspace } from './workspace'
import { ProjectStore } from './project-store'
const runtimeCwd = existsSync(resolve('.runtime/venv/Scripts/python.exe')) ? process.cwd() : existsSync(resolve('../../.runtime/venv/Scripts/python.exe')) ? resolve('../..') : process.cwd()
const available = existsSync(join(runtimeCwd, '.runtime/venv/Scripts/python.exe'))
it.skipIf(!available)('real private Engine scene, monitors, wavefront, readings and checked sensor request',async()=> {
 const cwd=process.cwd(),root=join(cwd,'.thinkrail/context/_science-validation',String(Date.now()))
 await mkdir(root,{recursive:true})
 const workspace=new Workspace(new ProjectStore(),new Engine(process.execPath,cwd,true,runtimeCwd))
 await workspace.create(join(root,'中文 optical.json'))
 const report=await workspace.run(), taskId=report.taskId
 expect((report.science['optical_scene.json'] as any).beam_paths[0].chief_ray.points_mm.length).toBeGreaterThan(2)
 const answers=[]
 for(const kind of ['describe','power-budget','targets','readings','rays','wavefront','sensor-imaging'] as const) {
 const request={taskId,kind,...(['readings','rays','wavefront','sensor-imaging'].includes(kind)?{monitor:'output'}:{}),...(['rays','wavefront'].includes(kind)?{path:'SRC#0'}:{}),...(kind==='sensor-imaging'?{samples:16,stop:'L1/S1'}:{})}
 const answer=await workspace.analyze(request);answers.push(answer)
 expect(answer.taskId).toBe(taskId);expect(answer.error).toBeNull();expect(answer.command.truncated).toBe(false)
 expect([0,1,2]).toContain(answer.command.exitCode)
 if(kind==='readings'){expect(answer.command.exitCode).toBe(0);expect((answer.data as any).readings[0].refusal).toBeUndefined()}
 if(kind==='rays')expect((answer.data as any).rows.length).toBe(97)
 if(kind==='wavefront')expect((answer.data as any).rms_waves).toBeGreaterThan(0)
 }
 await expect(workspace.analyze({taskId:'00000000-0000-0000-0000-000000000000',kind:'describe'})).rejects.toThrow('Unknown task')
 await writeFile(join(root,'science-evidence.json'),JSON.stringify({report,answers},null,2))
},180000)
