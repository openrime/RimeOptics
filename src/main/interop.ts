import { mkdir, mkdtemp, readFile, writeFile, readdir, lstat, rename, rm, link } from 'node:fs/promises'
import { join, dirname, extname, basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Engine, execute, runtimeEnvironment } from './engine'
import { inspectBytes } from './project-store'
import { resourceReferences, safeResourcePath } from './project-resources'
import { noticeBytes, readNotices, sha256 } from './resource-notices'
import { validateInterop, type ResourcePreview } from '../shared/interop'
interface Staged {directory:string;project:string;preview:ResourcePreview;notices:Buffer}
export class Interop {
 private previews=new Map<string,Staged>()
 constructor(readonly engine:Engine){}
 private async stage(){const root=join(this.engine.root,'interop');await mkdir(root,{recursive:true});return mkdtemp(join(root,'preview-'))}
 async command(module:'os_optics_lens'|'os_optics_kit',args:string[],cwd=this.engine.root,allowRefused=false){
  const r=await execute(this.engine.python,['-I','-m',module,...args],cwd,runtimeEnvironment(this.engine.root))
  if(r.truncated)throw new Error('Upstream output exceeded its bound; not accepted.')
  let value:any;try{value=JSON.parse(r.stdout)}catch{throw new Error(`Upstream returned no JSON audit: ${r.stderr.slice(0,1500)}`)}
  if((r.exitCode!==0&&!allowRefused)||value.ok===false)throw new Error(`Upstream refused: ${JSON.stringify(value).slice(0,4000)}`)
  return value
 }
 async discover(){return {info:await this.command('os_optics_lens',['info']),facets:await this.command('os_optics_lens',['facets']),fields:await this.command('os_optics_lens',['fields','--limit','100']),cases:await this.command('os_optics_kit',['cases','list'])}}
 async search(input:unknown){const v=validateInterop(input);if(v.kind!=='search')throw new Error('Expected search.');return this.command('os_optics_lens',['search','--mode',v.where.length?'specification':'starting_point','--include','MATCH,UNCONFIRMED','--detail','full','--limit','20','--max-output-bytes','262144',...v.filters.flatMap(s=>['--filter',s]),...v.where.flatMap(s=>['--where',s])])}
 private async packagePath(module:string){
  const r=await execute(this.engine.python,['-I','-c',`import ${module},pathlib; print(pathlib.Path(${module}.__file__).parent)`],this.engine.root,runtimeEnvironment(this.engine.root))
  if(r.exitCode!==0||r.truncated)throw new Error('Installed resource package unavailable.')
  return r.stdout.trim()
 }
 private async remember(directory:string,project:string,kind:ResourcePreview['kind'],details:unknown,notices:unknown){
  const bytes=await readFile(project),native=inspectBytes(bytes)
  const token=randomUUID(),preview={token,kind,native,sha256:sha256(bytes),details,notices}
  this.previews.set(token,{directory,project,preview,notices:noticeBytes(bytes,notices)})
  // Tokens are session-local and bounded; no renderer-supplied filesystem paths.
  if(this.previews.size>12){const key=this.previews.keys().next().value!;this.previews.delete(key)}
  return preview
 }
 async lens(id:string,configuration:string|null){
  validateInterop({kind:'inspect',id,configuration})
  const details=await this.command('os_optics_lens',['inspect',id,...(configuration?['--configuration',configuration]:[]),'--fields','first_order,aperture,performance,spectrum','--evidence','all','--prescription','full','--max-output-bytes','262144'])
  const directory=await this.stage(),project=join(directory,'project.json')
  await this.command('os_optics_lens',['project',id,'--revision',String(details.result.revision),'--out',project])
  if(sha256(await readFile(project))!==details.result.native_project.sha256)throw new Error('Lens native handoff hash mismatch.')
  const corpus=join(await this.packagePath('os_optics_lens'),'_data/corpus')
  const attributions=JSON.parse(await readFile(join(corpus,'licenses/attributions.json'),'utf8')),attribution=attributions[id]
  if(!attribution||!Array.isArray(attribution.notice_paths))throw new Error('Record attribution unavailable; copy refused.')
  const notices=[]
  for(const path of attribution.notice_paths){const file=await safeResourcePath(corpus,path);notices.push({path,text:await readFile(file,'utf8')})}
  const record=JSON.parse(await readFile(await safeResourcePath(corpus,`records/${id.slice(5,7)}/${id}/record.json`),'utf8'))
  return this.remember(directory,project,'lens',details,{package:'os-optics-lens',version:'0.4.0',snapshot:details.snapshot,record,attribution,notices})
 }
 async case(id:string){
  validateInterop({kind:'case',id})
  const index=await this.command('os_optics_kit',['cases','list']),entry=index.cases.find((c:any)=>c.name===id)
  if(!entry)throw new Error('Unknown installed case.')
  const directory=await this.stage()
  await this.command('os_optics_kit',['cases','copy',id,'--dest',directory])
  const project=join(directory,id,'project.json')
  if(sha256(await readFile(project))!==entry.project_sha256)throw new Error('Case native hash mismatch.')
  // show is Markdown, not JSON. It is displayed, never executed.
  const shown=await execute(this.engine.python,['-I','-m','os_optics_kit','cases','show',id],this.engine.root,runtimeEnvironment(this.engine.root))
  if(shown.exitCode!==0||shown.truncated)throw new Error('Case provenance unavailable.')
  const caseRoot=dirname(project),files:Record<string,string>={}
  for(const name of entry.files.filter((p:string)=>/\.(md|json|csv|txt)$/i.test(p))){const path=await safeResourcePath(caseRoot,name),s=await lstat(path);if(s.size>1024*1024)throw new Error('Case evidence too large.');files[name]=await readFile(path,'utf8')}
  const kit=await this.packagePath('os_optics_kit')
  const license=await readFile(join(kit,'..','os_optics_kit-0.10.0.dist-info/licenses/LICENSE'),'utf8')
  return this.remember(directory,project,'case',{entry,description:shown.stdout,parameters:JSON.parse(await readFile(project,'utf8'))},{package:'os-optics-kit',version:'0.10.0',entry,license,files,warning:'Scripts are not executed or published. Missing FILE resources require separate explicit import.'})
 }
 async importPrescription(source:string){
  if(!['.zmx','.seq','.len'].includes(extname(source).toLowerCase()))throw new Error('Select a ZMX, SEQ or LEN prescription.')
  const directory=await this.stage(),project=join(directory,'project.json'),input=join(directory,`source${extname(source).toLowerCase()}`)
  const st=await lstat(source);if(!st.isFile()||st.isSymbolicLink()||st.size>8*1024*1024)throw new Error('Prescription must be a regular file below 8 MiB.')
  const bytes=await readFile(source);await writeFile(input,bytes,{flag:'wx'})
  let audit:any
  try {audit=await this.command('os_optics_kit',['import-prescription',input,'--out',project,'--audit','--unknown-glass','refuse'])}
  catch(e){await writeFile(join(directory,'import-refusal.json'),JSON.stringify({sourceName:basename(source),sourceSha256:sha256(bytes),error:e instanceof Error?e.message:'Refused'},null,2));throw e}
  if(audit.status!=='IMPORTED'||!audit.audit?.reader)throw new Error('Missing Engine import audit; activation refused.')
  await writeFile(join(directory,'import-audit.json'),JSON.stringify(audit,null,2))
  return this.remember(directory,project,'import',audit,{sourceName:basename(source),sourceSha256:sha256(bytes),audit,notice:'Source rights remain with its owner. Reader warnings and approximations are not compatibility certification.'})
 }
 get(token:string){const item=this.previews.get(token);if(!item)throw new Error('Preview expired; inspect again.');return item}
 async saveNative(token:string,destination:string){
  if(extname(destination).toLowerCase()!=='.json')throw new Error('Choose a new .json filename.')
  const item=this.get(token),bytes=await readFile(item.project)
  if(sha256(bytes)!==item.preview.sha256)throw new Error('Preview changed; inspect again.')
  inspectBytes(bytes)
  await safeResourcePath(dirname(destination),basename(destination))
  const destinations=[`${destination}.notices.json`,destination]
  for(const path of destinations){try{await lstat(path);throw new Error('JSON copy and notices require new destinations.')}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}}
  const directory=await mkdtemp(join(dirname(destination),'.rimeoptics-preview-')),created:{source:string;destination:string}[]=[]
  try{
   await writeFile(join(directory,'project.json'),bytes,{flag:'wx'})
   await writeFile(join(directory,'notices.json'),item.notices,{flag:'wx'})
   for(const [from,to] of [[join(directory,'project.json'),destination],[join(directory,'notices.json'),`${destination}.notices.json`]]){await link(from,to);created.push({source:from,destination:to})}
   return destination
  }catch(e){
   const failures:unknown[]=[]
   for(const file of created){
    try{
     const [source,target]=await Promise.all([lstat(file.source,{bigint:true}),lstat(file.destination,{bigint:true})])
     if(source.dev===target.dev&&source.ino!==0n&&source.ino===target.ino&&!target.isSymbolicLink())await rm(file.destination)
    }catch(rollback){if((rollback as NodeJS.ErrnoException).code!=='ENOENT')failures.push(rollback)}
   }
   if(failures.length)throw new AggregateError([e,...failures],'JSON copy failed and rollback was incomplete.')
   throw e
  }finally{await rm(directory,{recursive:true,force:true})}
 }
 async publish(token:string,destination:string){
  if(extname(destination).toLowerCase()!=='.json')throw new Error('Choose a NEW .json native project filename.')
  const item=this.get(token),bytes=await readFile(item.project)
  if(sha256(bytes)!==item.preview.sha256)throw new Error('Preview changed; inspect again.')
  inspectBytes(bytes)
  // New JSON + immutable origin sidecar, no overwrite. Hard links publish fully written
  // same-volume staging files exclusively; rollback removes only our newly linked files.
  await safeResourcePath(dirname(destination),basename(destination))
  const directory=await mkdtemp(join(dirname(destination),'.rimeoptics-handoff-')),created:string[]=[]
  try{
   await writeFile(join(directory,'project.json'),bytes,{flag:'wx'})
   await writeFile(join(directory,'notices.json'),item.notices,{flag:'wx'})
   for(const [from,to] of [[join(directory,'notices.json'),`${destination}.notices.json`],[join(directory,'project.json'),destination]]){await link(from,to);created.push(to)}
   return destination
  }catch(e){for(const p of created)await rm(p,{force:true});throw e}finally{await rm(directory,{recursive:true,force:true})}
 }
 async exportProject(project:string,bytes:Buffer,destination:string,format:'zmx'|'manufacturing',configuration:string|null){
  validateInterop({kind:'export',format,configuration})
  await safeResourcePath(dirname(destination),basename(destination))
  try{await lstat(destination);throw new Error('Export requires a NEW directory.')}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
  const stage=await mkdtemp(join(dirname(destination),'.rimeoptics-export-'))
  try{
   const input=join(stage,'input.json');await writeFile(input,bytes,{flag:'wx'})
   const output=join(stage,'output'),reply=await this.command('os_optics_kit',['export',format,input,'--out',output,...(configuration?['--configuration',configuration]:[])],stage,true)
   const loss=JSON.parse(await readFile(join(output,'loss-log.json'),'utf8'))
   if(!['REFUSED','EXACT','DEGRADED','EXPORTED','INVALID'].includes(loss.status)&&!loss.entries)throw new Error('Missing conversion loss audit.')
   const notices=await readNotices(project)
   if(notices)await writeFile(join(output,'origin.notices.json'),notices)
   await writeFile(join(output,'native-input.json'),bytes)
   await writeFile(join(output,'rimeoptics-export.json'),JSON.stringify({nativeSha256:sha256(bytes),configuration,reply,claim:'Coaxial subset only; no commercial software compatibility certification.',resources:resourceReferences(inspectBytes(bytes))},null,2))
   // All files, including refusal evidence, publish together. No active-project mutation.
   await rename(output,destination)
   return {reply,loss,files:await readdir(destination)}
  }finally{await rm(stage,{recursive:true,force:true})}
 }
}
