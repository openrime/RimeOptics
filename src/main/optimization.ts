import { readFile, writeFile, lstat, mkdir, open } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execute, runtimeEnvironment } from './engine'
import { Workspace } from './workspace'
import { createTaskDirectory, assertSafeTaskWrite, assertSafeTaskDirectory } from './task-path'
import { sha256 } from './resource-notices'
import { assertEquivalent, assertOnlyPoseChanged } from './native-edit'
import { preserveNativeOmissions } from './model-editor'
import { verificationPassed, type OptimizeReport, type StudyCandidate, type StudyReport } from '../shared/optimization'

function sameProjectPath(a:string,b:string){
 if (typeof a !== 'string' || typeof b !== 'string') return false
 return process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b)
}

function parseStudyOutput(stdout: string): { summary: any; parseError: string | null } {
 const trimmed = stdout.trim()
 if (!trimmed) return { summary: null, parseError: null }
 try {
  return { summary: JSON.parse(trimmed), parseError: null }
 } catch (e) {
  return { summary: null, parseError: e instanceof Error ? e.message : 'Invalid study JSON output.' }
 }
}

/** Deliberately supports the installed ideal-lens expander case only. No renderer paths or generic ops. */
export class Optimization {
 constructor(readonly workspace:Workspace){}
 private async installed(){
  const e=this.workspace.engine
  const r=await execute(e.python,['-I','-c','import os_optics_kit,pathlib; print(pathlib.Path(os_optics_kit.__file__).parent)'],e.root,runtimeEnvironment(e.root))
  if(r.exitCode!==0||r.truncated)throw new Error('Kit package unavailable.')
  return join(r.stdout.trim(),'_data/cases/interop-optimization')
 }
 async load(){
  const root=await this.installed(), original=JSON.parse(await readFile(join(root,'project.json'),'utf8'))
  const current=JSON.parse(this.workspace.store.snapshot().text)
  const position=current.components?.find((c:any)=>c.instance_id==='L2')?.nominal_pose?.position_mm
  if(!Array.isArray(position)||!Number.isFinite(position[0])||position[0]<250||position[0]>350)throw new Error('Load/copy the interop-optimization beam_expander fixture first (L2 X 250–350 mm).')
  original.components.find((c:any)=>c.instance_id==='L2').nominal_pose.position_mm[0]=position[0]
  assertEquivalent(JSON.stringify(original),JSON.stringify(current))
  const spec=JSON.parse(await readFile(join(root,'studies/optimize-expander.json'),'utf8'))
  spec.project=current
  // This Gaussian case has no pupil-ray density. A real second evaluation uses an increased trace budget;
  // preserve this distinction in UI rather than claiming dense imaging convergence.
  spec.verify={ops:[{op:'set_compute_budget',compute_budget:{max_paths:4096,max_trace_steps:16384,max_interactions_per_path:128,max_interference_pairs:4096}}]}
  return spec
 }
 private async validate(spec:any){
  if(!spec||JSON.stringify(spec).length>1024*1024)throw new Error('Invalid optimize spec.')
  const template=await this.load(), copy=structuredClone(spec)
  const finite=(x:any)=>typeof x==='number'&&Number.isFinite(x)
  const bounds=copy.variables?.[0]?.bounds, solver=copy.solver
  if(!Array.isArray(bounds)||bounds.length!==2||!bounds.every(finite)||bounds[0]<150||bounds[1]>250||bounds[0]>=bounds[1])throw new Error('Supported separation bounds are within 150–250 mm.')
  if(!solver||!['trf','slsqp'].includes(solver.method)||!Number.isInteger(solver.max_evaluations)||solver.max_evaluations<1||solver.max_evaluations>500)throw new Error('Solver budget must be 1–500; method trf or slsqp.')
  const maximum=copy.constraints?.[0]?.maximum
  if(!finite(maximum)||maximum<=0||maximum>0.01)throw new Error('Divergence constraint must be positive and at most 0.01 rad.')
  copy.variables[0].bounds=template.variables[0].bounds
  copy.solver.method=template.solver.method;copy.solver.max_evaluations=template.solver.max_evaluations
  copy.constraints[0].maximum=template.constraints[0].maximum
  assertEquivalent(JSON.stringify(template),JSON.stringify(copy))
  return spec
 }
 private async fileBytes(directory:string,name:string){
  const resources=dirname(this.workspace.store.path!),path=join(directory,name)
  await assertSafeTaskWrite(resources,path)
  const before=await lstat(path)
  if(!before.isFile()||before.size>8*1024*1024)throw new Error('Optimization artifact exceeds limits.')
  // Open with no-follow where the platform provides it, then read only from the
  // opened handle. On Windows O_NOFOLLOW is unavailable; handle identity is
  // compared with the pre-open directory entry to detect an intervening swap.
  // Node cannot atomically pin all parent directories on Windows: a transient
  // ancestor/link swap resolving to the same file identity remains undetectable.
  const flags=fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const handle=await open(path,flags)
  try {
   const opened=await handle.stat()
   const unchanged=(stat:typeof before)=>stat.isFile()&&stat.dev===before.dev&&stat.ino===before.ino&&stat.size===before.size&&stat.mtimeMs===before.mtimeMs&&stat.ctimeMs===before.ctimeMs
   if(!unchanged(opened)||opened.size>8*1024*1024)throw new Error('Optimization artifact changed while it was being opened.')
   // One extra byte detects growth without ever allowing an unbounded read.
   const bytes=Buffer.alloc(opened.size+1)
   let length=0
   while(length<bytes.length){
    const {bytesRead}=await handle.read(bytes,length,bytes.length-length,length)
    if(bytesRead===0)break
    length+=bytesRead
   }
   if(length!==opened.size||!unchanged(await handle.stat()))throw new Error('Optimization artifact changed while it was being read.')
   await assertSafeTaskWrite(resources,path)
   if(!unchanged(await lstat(path)))throw new Error('Optimization artifact changed while it was being read.')
   return bytes.subarray(0,length)
  } finally { await handle.close() }
 }
 private async file(directory:string,name:string){
  return (await this.fileBytes(directory,name)).toString('utf8')
 }
 async run(value:unknown){
  const spec=await this.validate(value), w=this.workspace, e=w.engine
  await e.doctor()
  const environment=await e.activeEnvironment()
  const input=w.store.bytes(),taskId=randomUUID(),directory=await createTaskDirectory(dirname(w.store.path!),taskId)
  const put=async(name:string,data:unknown)=>{const file=join(directory,name);await assertSafeTaskWrite(dirname(w.store.path!),file);await writeFile(file,typeof data==='string'?data:JSON.stringify(data,null,2))}
  await put('input.json',input.toString('utf8'))
  await put('metadata.json',{kind:'optimization',project:w.store.path,inputSha256:sha256(input),environmentId:environment.envId,environmentRoot:environment.root})
  await put('request.json',spec)
  await put('state.json',{state:'running'})
  let result:any=null,error:string|null=null,command,wasCancelled=false
  try{
   command=await execute(join(environment.root,'venv',process.platform==='win32'?'Scripts/python.exe':'bin/python'),['-I','-m','os_optics_kit','optimize',join(directory,'request.json'),'--out',join(directory,'optimize')],directory,runtimeEnvironment(environment.root))
   await put('commands.json',[command])
   if(command.cancelled){wasCancelled=true;throw new Error('Optimization was cancelled.')}
   if(command.truncated)throw new Error('Kit output exceeded bounds.')
   result=JSON.parse(await this.file(join(directory,'optimize'),'result.json'))
   if(result.schema!=='os-optics-kit.optimize'||result.schema_version!==1||![0,1,2].includes(command.exitCode!))throw new Error('Kit optimization did not complete its result contract.')
  }catch(e){
   if((e as {name?:string})?.name==='AbortError')wasCancelled=true
   error=wasCancelled?'Optimization was cancelled.':(e instanceof Error?e.message:'Optimization failed.')
  }
  const report:OptimizeReport={taskId,inputSha256:sha256(input),execution:error?'failed':'completed',exitCode:command?.exitCode??null,verified:!error&&verificationPassed(result),candidateAvailable:!!result?.best,result,error,...(wasCancelled?{cancelled:true}:{})}
  await put('optimization.json',report);await put('state.json',{state:wasCancelled?'cancelled':report.execution})
  return report
 }
 private async studyDir(studyId:string){
  if(!/^[a-f0-9-]{36}$/.test(studyId)) throw new Error('Invalid study identity.')
  const resources=dirname(this.workspace.store.path!), task=join(resources,'.rimeoptics/tasks',studyId), directory=join(task,'study')
  await assertSafeTaskDirectory(resources,task); await assertSafeTaskDirectory(resources,directory)
  const meta=JSON.parse(await this.file(task,'metadata.json'))
  if(meta.kind!=='study'||!sameProjectPath(meta.project,this.workspace.store.path!)||meta.inputSha256!==sha256(this.workspace.store.bytes())||meta.studyId!==studyId||!Array.isArray(meta.candidateIds)) throw new Error('Study belongs to another project or input.')
  return directory
 }
 private async stagedCandidates(studyId:string,candidates:StudyCandidate[]){
  for(const c of candidates) if(c.kind==='adopted') {
   const r=await this.read(c.taskId); if(!r.candidateAvailable) throw new Error('Adopted optimization has no candidate.')
   const root=join(dirname(this.workspace.store.path!),'.rimeoptics/tasks',c.taskId)
   await assertSafeTaskDirectory(dirname(this.workspace.store.path!),root)
   const marker=JSON.parse(await this.file(root,'adoption.json'))
   if(marker.kind!=='adoption'||!sameProjectPath(marker.project,this.workspace.store.path!)||marker.taskId!==c.taskId||marker.inputSha256!==r.inputSha256) throw new Error('Optimization candidate has not been adopted in this project.')
  }
  const taskRoot=await createTaskDirectory(dirname(this.workspace.store.path!),studyId)
  const directory=join(taskRoot,'study'), inputDir=join(directory,'inputs'); await mkdir(directory,{recursive:true}); await mkdir(inputDir,{recursive:true})
  const files:string[]=[]
  for(let i=0;i<candidates.length;i++){
   const c=candidates[i], out=join(inputDir,`candidate-${i+1}.json`)
   let bytes:Buffer
   if(c.kind==='current') bytes=this.workspace.store.bytes()
   else {
    const resources=dirname(this.workspace.store.path!),root=join(resources,'.rimeoptics/tasks',c.taskId),optimize=join(root,'optimize')
    await assertSafeTaskDirectory(resources,root); await assertSafeTaskDirectory(resources,optimize)
    // Read once through the bounded, race-checked helper and stage those exact
    // bytes. Never re-open best-project after validating its adoption marker.
    const report=await this.read(c.taskId)
    bytes=await this.fileBytes(optimize,'best-project.json')
    // Read the marker after the bounded candidate read: this is the final
    // adoption/hash check immediately before copying bytes into the study.
    const marker=JSON.parse(await this.file(root,'adoption.json'))
    if(marker.kind!=='adoption'||!sameProjectPath(marker.project,this.workspace.store.path!)||marker.taskId!==c.taskId||marker.inputSha256!==report.inputSha256||marker.candidateSha256!==sha256(bytes)) throw new Error('Optimization candidate has not been adopted in this project.')
   }
   await writeFile(out,bytes); files.push(out)
  }
  await writeFile(join(taskRoot,'metadata.json'),JSON.stringify({kind:'study',studyId,project:this.workspace.store.path,inputSha256:sha256(this.workspace.store.bytes()),candidateIds:candidates.map(c=>c.kind==='adopted'?c.taskId:null)}))
  return {directory,files}
 }
 async studyCandidates(candidates:StudyCandidate[],targets?:string[],planOnly=false):Promise<StudyReport>{
  const studyId=randomUUID(), {directory,files}=await this.stagedCandidates(studyId,candidates), e=this.workspace.engine
  await e.doctor(); const environment=await e.activeEnvironment(), python=join(environment.root,'venv',process.platform==='win32'?'Scripts/python.exe':'bin/python'); const command=await execute(python,['-I','-m','os_optics_kit','study','candidates',...files,'--out',directory,...(targets?['--targets',...targets]:[]),...(planOnly?['--plan-only']:[])],directory,runtimeEnvironment(environment.root))
  await writeFile(join(directory,'commands.json'),JSON.stringify([command],null,2))
  const {summary,parseError}=parseStudyOutput(command.stdout)
  const ok=!command.cancelled&&command.exitCode===0&&!parseError
  return {studyId,execution:ok?'planned':'failed',exitCode:command.exitCode,summary,error:ok?null:(command.cancelled?'Study planning was cancelled.':command.stderr.trim()||parseError||'Study planning failed.')}
 }
 async studyRun(studyId:string,workers:number,resume=false):Promise<StudyReport>{
  const directory=await this.studyDir(studyId),e=this.workspace.engine; await e.doctor(); const environment=await e.activeEnvironment(),python=join(environment.root,'venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
  const command=await execute(python,['-I','-m','os_optics_kit','study','run',directory,'--workers',String(workers),...(resume?['--resume']:[])],directory,runtimeEnvironment(environment.root))
  await writeFile(join(directory,'commands.json'),JSON.stringify([command],null,2))
  const {summary,parseError}=parseStudyOutput(command.stdout)
  const ok=!command.cancelled&&command.exitCode===0&&!parseError
  return {studyId,execution:ok?'completed':'failed',exitCode:command.exitCode,summary,error:ok?null:(command.cancelled?'Study run was cancelled.':command.stderr.trim()||parseError||'Study run failed.')}
 }
 async studyRead(studyId:string,kind:'status'|'aggregate'):Promise<StudyReport>{
  const directory=await this.studyDir(studyId),e=this.workspace.engine; await e.doctor(); const environment=await e.activeEnvironment(),python=join(environment.root,'venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
  const command=await execute(python,['-I','-m','os_optics_kit','study',kind,directory],directory,runtimeEnvironment(environment.root))
  const {summary,parseError}=parseStudyOutput(command.stdout)
  const ok=!command.cancelled&&command.exitCode===0&&!parseError
  return {studyId,execution:ok?'completed':'failed',exitCode:command.exitCode,summary,error:ok?null:(command.cancelled?`Study ${kind} was cancelled.`:command.stderr.trim()||parseError||`Study ${kind} failed.`)}
 }
 async read(taskId:string){
  if(!/^[a-f0-9-]{36}$/.test(taskId))throw new Error('Invalid optimization identity.')
  const directory=join(dirname(this.workspace.store.path!),'.rimeoptics/tasks',taskId)
  const meta=JSON.parse(await this.file(directory,'metadata.json'))
  if(meta.kind!=='optimization'||!sameProjectPath(meta.project,this.workspace.store.path!))throw new Error('Optimization belongs to another project.')
  const report=JSON.parse(await this.file(directory,'optimization.json')) as OptimizeReport
  if(report.taskId!==taskId||report.inputSha256!==meta.inputSha256||sha256(Buffer.from(await this.file(directory,'input.json')))!==meta.inputSha256)throw new Error('Optimization input identity mismatch.')
  const result=JSON.parse(await this.file(join(directory,'optimize'),'result.json'))
  assertEquivalent(JSON.stringify(report.result),JSON.stringify(result))
  report.verified=report.execution==='completed'&&verificationPassed(result)
  return report
 }
 async adopt(taskId:string){
  const report=await this.read(taskId),w=this.workspace
  if(!report.verified||sha256(w.store.bytes())!==report.inputSha256)throw new Error('Adoption requires both verification gates and unchanged input.')
  const directory=join(dirname(w.store.path!),'.rimeoptics/tasks',taskId)
  const candidate=await this.fileBytes(join(directory,'optimize'),'best-project.json')
  const after=preserveNativeOmissions(w.store.snapshot().text,candidate.toString('utf8'))
  const position=JSON.parse(after).components.find((c:any)=>c.instance_id==='L2').nominal_pose.position_mm
  const separation=report.result.best?.candidate?.separation
  if(!Number.isFinite(separation)||Math.abs(position[0]-(100+separation))>1e-8)throw new Error('Candidate does not match recorded solution.')
  assertOnlyPoseChanged(w.store.snapshot().text,after,{instanceId:'L2',position})
  // Reproduce the supported native operation through the existing check/update/inverse/store transaction.
  const adopted=await w.edit({instanceId:'L2',position})
  const marker=join(directory,'adoption.json'); await assertSafeTaskWrite(dirname(w.store.path!),marker)
  await writeFile(marker,JSON.stringify({kind:'adoption',project:w.store.path,taskId,inputSha256:report.inputSha256,candidateSha256:sha256(candidate)}))
  return adopted
 }
}
