import { it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile, symlink, unlink } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { Engine } from './engine'
import { ProjectStore } from './project-store'
import { Workspace } from './workspace'
import { Optimization } from './optimization'
import { createTaskDirectory } from './task-path'
import { validateOptimizeRequest, verificationPassed } from '../shared/optimization'
it('bounded candidate reads reject linked sources',async()=>{
 const root=resolve('.thinkrail/context/_optimization-helper',String(Date.now())); await mkdir(root,{recursive:true})
 const project=join(root,'project.json'); await writeFile(project,JSON.stringify({components:[]}))
 const store=new ProjectStore(); await store.load(project)
 const service=new Optimization(new Workspace(store,new Engine(process.execPath,'.',true,process.cwd())))
 const directory=await createTaskDirectory(root,'11111111-1111-4111-8111-111111111111'); const source=join(directory,'best-project.json'); await writeFile(source,'{}')
 expect((await (service as any).fileBytes(directory,'best-project.json')).toString()).toBe('{}')
 const link=join(directory,'linked.json')
 try { await symlink(source,link); await expect((service as any).fileBytes(directory,'linked.json')).rejects.toThrow('Unsafe task path') }
 catch(error) { if ((error as NodeJS.ErrnoException).code !== 'EPERM' && (error as NodeJS.ErrnoException).code !== 'EACCES') throw error }
 finally { await unlink(link).catch(()=>{}) }
})
it('rejects paths/unknown keys; both independent gates required',()=>{
 for(const v of [{kind:'run',spec:{},path:'evil'},{kind:'read',taskId:'../x'},{kind:'adopt',taskId:'x'}])expect(()=>validateOptimizeRequest(v)).toThrow()
 const r:any={status:'CONVERGED',best:{},counts:{verification_evaluations:2},verification:{reproduction:{status:'REPRODUCED',valid:true,feasible:true},dense:{valid:true,feasible_after:true}}}
 expect(verificationPassed(r)).toBe(true)
 for(const dense of [null,{valid:false,feasible_after:true},{valid:true,feasible_after:false}])expect(verificationPassed({...r,verification:{...r.verification,dense}})).toBe(false)
 expect(verificationPassed({...r,verification:{...r.verification,reproduction:{status:'MISMATCH'}}})).toBe(false)
})
it.skipIf(!existsSync(resolve('.runtime/venv/Scripts/python.exe')))('real private Kit optimize, strict binding, persisted result, native adoption and undo',async()=>{
 const root=resolve('.thinkrail/context/_optimization-integration',String(Date.now()));await mkdir(root,{recursive:true})
 const bytes=await readFile(resolve('.runtime/venv/Lib/site-packages/os_optics_kit/_data/cases/interop-optimization/project.json'))
 const path=join(root,'expander.json');await writeFile(path,bytes)
 const store=new ProjectStore();await store.load(path)
 const service=new Optimization(new Workspace(store,new Engine(process.execPath,'.',true,process.cwd())))
 const spec=await service.load();spec.solver.method='slsqp'
 await expect(service.run({...spec,project:'C:/arbitrary.json'})).rejects.toThrow()
 const report=await service.run(spec)
 expect(report.error).toBeNull();expect(report.execution).toBe('completed');expect(report.verified).toBe(true)
 expect(report.result.best.candidate.separation).toBeCloseTo(200.057287,4)
 expect(await service.read(report.taskId)).toEqual(report)
 expect(await readFile(path)).toEqual(bytes)
 // rc_3fc69439: a candidate cannot enter a study until main has written its adoption marker.
 await expect((service as any).stagedCandidates('rc_3fc69439', [{kind:'adopted',taskId:report.taskId}])).rejects.toThrow()
 await service.adopt(report.taskId)
 expect(JSON.parse(store.snapshot().text).components.find((c:any)=>c.instance_id==='L2').nominal_pose.position_mm[0]).toBeCloseTo(300.057287,4)
 await expect(service.adopt(report.taskId)).rejects.toThrow()
 await store.travel('undo');expect(await readFile(path)).toEqual(bytes)
 const strict=structuredClone(spec);strict.constraints[0].maximum=1e-9
 const infeasible=await service.run(strict);expect(infeasible.result.status).toBe('NO_FEASIBLE');expect(infeasible.verified).toBe(false)
 await expect(service.adopt(infeasible.taskId)).rejects.toThrow()
 await writeFile(join(root,'other.json'),bytes);await store.load(join(root,'other.json'))
 await expect(service.read(report.taskId)).rejects.toThrow('another project')
 // rc_76411b38: a study owned by another project is rejected even with a matching input hash.
 const studyRoot=join(dirname(path),'.rimeoptics','tasks','76411b38-0000-4000-8000-000000000000')
 await mkdir(join(studyRoot,'study'),{recursive:true})
 await writeFile(join(studyRoot,'metadata.json'),JSON.stringify({kind:'study',studyId:'76411b38-0000-4000-8000-000000000000',project:path,inputSha256:(await import('./resource-notices')).sha256(bytes),candidateIds:[]}))
 await expect((service as any).studyDir('76411b38-0000-4000-8000-000000000000')).rejects.toThrow('another project')
},180000)
