import { expect, it, vi } from 'vitest'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { Workspace } from './workspace'
import { ProjectStore } from './project-store'
import { Engine } from './engine'
import { validateAnalysisReport } from './science'
const taskId='12345678-1234-1234-1234-123456789abc', analysisId='12345678-1234-1234-1234-123456789abd'
const bytes=Buffer.from('{"immutable":"input"}'), hash=createHash('sha256').update(bytes).digest('hex')
const answer=()=>({analysisId,taskId,inputSha256:hash,request:{taskId,kind:'sensor-imaging',monitor:'sensor'},settings:{schema_version:'1.0',observation_id:'sensor',spectrum:[{wavelength_nm:550,weight:1}],reference_wavelength_nm:550,fields:[{field_id:'selected',angle_deg:0,azimuth_deg:0}],pupil_samples:[17],frequencies_cyc_per_mm:[20]},environment:null,command:{executable:'python',args:['results','sensor-imaging'],cwd:'test',exitCode:0,stdout:'{}',stderr:'',truncated:false},data:{positions:[]},error:null})
it('validates persisted AnalysisReport envelope, required command fields, request and task/input identity',()=>{
 expect(()=>validateAnalysisReport(answer(),analysisId)).not.toThrow()
 for(const change of [null,{}, {request:null},{request:{taskId,kind:'invented'}},{taskId:analysisId},{inputSha256:'fake'},{command:{}},{command:{...answer().command,args:{}}},{command:{...answer().command,exitCode:'0'}},{data:{positions:{}}},{settings:{}},{error:42}]){
 const value=change===null?null:Object.keys(change).length?{...answer(),...change}:{}
 expect(()=>validateAnalysisReport(value,analysisId)).toThrow()
 }
 for(const key of Object.keys(answer().command)){
 const a:any=answer();delete a.command[key];expect(()=>validateAnalysisReport(a,analysisId)).toThrow()
 }
})
it('skips and reports corrupt pins, preserves good pins, and binds them to persisted run input',async()=>{
 const root=join(process.cwd(),'.thinkrail/context/_science-validation/history',randomUUID()),tasks=join(root,'.rimeoptics/tasks')
 const store=new ProjectStore(),workspace=new Workspace(store,new Engine(process.execPath,root,true,process.cwd()))
 await mkdir(root,{recursive:true})
 const project=join(root,'project.json');await writeFile(project,await readFile(join(process.cwd(),'resources/examples/sensor-imaging.json')));await store.load(project)
 for(const id of [taskId,analysisId,'history'])await mkdir(join(tasks,id),{recursive:true})
 await writeFile(join(tasks,taskId,'input.json'),bytes);await writeFile(join(tasks,taskId,'metadata.json'),JSON.stringify({inputSha256:hash}))
 const save=async(a:any)=>writeFile(join(tasks,analysisId,'analysis.json'),JSON.stringify(a))
 await save(answer());expect(await workspace.history(analysisId)).toHaveLength(1)
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
 try {
 for(const malformed of [null,{analysisId},{...answer(),request:null},{...answer(),command:{}},{...answer(),data:{positions:{}}},{...answer(),data:{positions:[{sensor_shift_mm:0,fields:{}}]}}]){
 await save(malformed);expect(await workspace.history()).toEqual([])
 }
 await save(answer());await writeFile(join(tasks,taskId,'input.json'),'changed input');expect(await workspace.history()).toEqual([])
 await writeFile(join(tasks,taskId,'input.json'),bytes);expect(await workspace.history()).toHaveLength(1)
 const brokenId=randomUUID();await mkdir(join(tasks,brokenId));await writeFile(join(tasks,brokenId,'analysis.json'),'{broken');await writeFile(join(tasks,'history/pins.json'),JSON.stringify([analysisId,brokenId]));expect(await workspace.history()).toHaveLength(1)
 expect(warn).toHaveBeenCalled()
 await writeFile(join(tasks,'history/pins.json'),'{broken');expect(await workspace.history()).toEqual([])
 } finally {warn.mockRestore()}
})
