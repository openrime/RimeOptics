import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, isAbsolute, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicWrite } from './project-store'
import { assertSafeTaskDirectory, assertSafeTaskWrite, createTaskDirectory } from './task-path'
import type { CommandRecord } from '../shared/tasks'

export type TaskStatus='queued'|'validating'|'running'|'cancelling'|'succeeded'|'failed'|'cancelled'|'interrupted'
export interface TaskRecord {id:string;taskId:string;type:string;status:TaskStatus;createdAt:string;updatedAt:string;sessionId:string;envId?:string;projectHash:string;argv:string[];logs:string[];artifacts:string[];reportPath?:string;error?:string;cwd?:string;executable?:string;commands?:CommandRecord[];cancellable?:boolean}
const statuses:TaskStatus[]=['queued','validating','running','cancelling','succeeded','failed','cancelled','interrupted']
const terminal=new Set<TaskStatus>(['succeeded','failed','cancelled','interrupted'])
const graph:Record<TaskStatus,readonly TaskStatus[]>={queued:['validating','running','cancelling','failed','cancelled'],validating:['running','cancelling','failed','cancelled'],running:['cancelling','succeeded','failed','cancelled'],cancelling:['succeeded','cancelled','failed'],succeeded:[],failed:[],cancelled:[],interrupted:[]}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const MAX_TASK_RECORD_BYTES = 256 * 1024
const bounded=(s:string,n=32768)=>s.slice(0,n)
function sanitizeCommands(commands:readonly CommandRecord[]|undefined,maxOutputChars=4096):CommandRecord[]|undefined {
 if(!Array.isArray(commands))return undefined
 return commands.slice(0,32).map(c=>{
  const rawStdout=typeof c.stdout==='string'?c.stdout:undefined
  const rawStderr=typeof c.stderr==='string'?c.stderr:undefined
  const stdoutCut=rawStdout!==undefined&&rawStdout.length>maxOutputChars
  const stderrCut=rawStderr!==undefined&&rawStderr.length>maxOutputChars
  const out:CommandRecord={
   argv:Array.isArray(c.argv)?c.argv.slice(0,64).map((x:unknown)=>bounded(String(x),512)):[],
   ...(typeof c.cwd==='string'?{cwd:bounded(c.cwd,1024)}:{}),
   ...(c.exitCode===null||typeof c.exitCode==='number'?{exitCode:c.exitCode}:{}),
   ...(typeof c.cancelled==='boolean'?{cancelled:c.cancelled}:{}),
   ...(typeof c.startedAt==='string'?{startedAt:c.startedAt}:{}),
   ...(typeof c.completedAt==='string'?{completedAt:c.completedAt}:{}),
   ...(rawStdout!==undefined?{stdout:rawStdout.slice(0,maxOutputChars)}:{}),
   ...(rawStderr!==undefined?{stderr:rawStderr.slice(0,maxOutputChars)}:{}),
   ...(c.truncated===true||stdoutCut||stderrCut?{truncated:true}:(typeof c.truncated==='boolean'?{truncated:c.truncated}:{})),
  }
  return out
 })
}
const clone=(r:TaskRecord):TaskRecord=>({...r,argv:[...r.argv],logs:[...r.logs],artifacts:[...r.artifacts],...(r.commands?{commands:r.commands.map(c=>({...c,argv:[...c.argv]}))}:{})})
function validRecord(v:unknown,id:string):v is TaskRecord {if(!v||typeof v!=='object')return false;const r=v as TaskRecord;return r.id===id&&r.taskId===id&&typeof r.type==='string'&&typeof r.sessionId==='string'&&typeof r.projectHash==='string'&&statuses.includes(r.status)&&typeof r.createdAt==='string'&&typeof r.updatedAt==='string'&&Array.isArray(r.argv)&&r.argv.every(x=>typeof x==='string')&&Array.isArray(r.logs)&&r.logs.every(x=>typeof x==='string')&&Array.isArray(r.artifacts)&&r.artifacts.every(x=>typeof x==='string')&&['envId','error','reportPath','cwd','executable'].every(k=>(r as any)[k]===undefined||typeof (r as any)[k]==='string')&&(r.commands===undefined||(Array.isArray(r.commands)&&r.commands.length<=32&&r.commands.every(c=>!!c&&Array.isArray(c.argv)&&c.argv.every(x=>typeof x==='string'))))&&(r.cancellable===undefined||typeof r.cancellable==='boolean')&&(!r.reportPath||safeReportPath(r.reportPath))}
function safeReportPath(p:string){return !!p&&!isAbsolute(p)&&!p.startsWith('/')&&!p.split(/[\\/]/).includes('..')&&!p.split(/[\\/]/).includes('')}
export function redactDiagnosticText(input:string):string{return input.replace(/\bBearer\s+[^\s,;]+/gi,'Bearer [redacted]').replace(/((?:token|password|secret|api[_-]?key|authorization)\s*[=:]\s*)[^\s,;]+/gi,'$1[redacted]').replace(/\b[A-Z_]*(?:TOKEN|PASSWORD|SECRET|API_KEY)=[^\s,;]+/gi,'[environment secret redacted]').replace(/(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'<>]+/g,'[path]')}
const safeCommand=(argv:string[])=>argv.length?[argv[0],...argv.slice(1).map(()=> '[argument omitted]')]:[]
export class TaskRegistry {
 private records=new Map<string,TaskRecord>(); private warnings:string[]=[]; private writeTail:Promise<unknown>=Promise.resolve()
 constructor(readonly project:string){}
 get reloadWarnings(){return [...this.warnings]}
 private root(){return join(this.project,'.rimeoptics','tasks')}
 private serialize<T>(work:()=>Promise<T>):Promise<T>{const next=this.writeTail.then(work,work);this.writeTail=next.then(()=>undefined,()=>undefined);return next}
 reload(){return this.serialize(async()=>{this.records.clear();this.warnings=[];try{for(const id of await readdir(this.root())){if(!UUID.test(id))continue;try{const dir=join(this.root(),id);await assertSafeTaskDirectory(this.project,dir);const file=join(dir,'task.json');await assertSafeTaskWrite(this.project,file);let info;try{info=await lstat(file)}catch(statErr){if((statErr as NodeJS.ErrnoException).code==='ENOENT')continue;throw statErr}if(!info.isFile()||info.size>MAX_TASK_RECORD_BYTES)throw Error('Task record exceeds safe size.');const raw=JSON.parse(await readFile(file,'utf8'));if(!validRecord(raw,id))throw Error('Malformed task record.');const r=clone(raw);if(!terminal.has(r.status)){r.status='interrupted';r.updatedAt=new Date().toISOString();await this.save(r)}this.records.set(id,r)}catch(e){const message=`Skipped unreadable task record ${id}: ${e instanceof Error?e.message:'invalid record'}`;this.warnings.push(message);console.warn(message)}}}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT'){const message=`Unable to enumerate task history: ${e instanceof Error?e.message:'error'}`;this.warnings.push(message);console.warn(message)}}})}
 create(type:string,envId?:string,projectHash='unknown',argv:string[]=[],sessionId:string=randomUUID()){return this.serialize(async()=>{const id=randomUUID(),now=new Date().toISOString(),r:TaskRecord={id,taskId:id,type,status:'queued',createdAt:now,updatedAt:now,sessionId,envId,projectHash,argv:argv.slice(0,256).map(x=>bounded(x,4096)),logs:[],artifacts:[]};await this.save(r);this.records.set(id,clone(r));return clone(r)})}
 transition(id:string,status:TaskStatus,patch:Partial<TaskRecord>={}){return this.serialize(async()=>{const current=this.records.get(id);if(!current)throw Error('Unknown task.');if(!statuses.includes(status)||!graph[current.status].includes(status))throw Error(`Invalid task transition: ${current.status} -> ${status}.`);for(const key of Object.keys(patch))if(!['argv','logs','artifacts','error','reportPath','cwd','executable','commands'].includes(key))throw Error(`Task field is immutable: ${key}.`);if(patch.reportPath!==undefined&&!safeReportPath(patch.reportPath))throw Error('Invalid report path.');const nextCommands=patch.commands!==undefined?sanitizeCommands(patch.commands,4096):current.commands;const r:TaskRecord={...current,...patch,status,updatedAt:new Date().toISOString(),argv:(patch.argv??current.argv).slice(0,256).map(x=>bounded(x,4096)),logs:(patch.logs??current.logs).slice(0,16).map(x=>bounded(x,8192)),artifacts:(patch.artifacts??current.artifacts).slice(0,256).map(x=>bounded(x,1024)),...(nextCommands!==undefined?{commands:nextCommands}:{})};if(r.error)r.error=bounded(r.error,8192);const persisted=await this.save(r);this.records.set(id,clone(persisted));return clone(persisted)})}
 private async save(r:TaskRecord):Promise<TaskRecord>{const dir=await createTaskDirectory(this.project,r.id);const file=join(dir,'task.json');await assertSafeTaskWrite(this.project,file);let candidate=r;let bytes=Buffer.from(JSON.stringify(candidate,null,2),'utf8');for(const cap of [2048,512,128,0]){if(bytes.length<=MAX_TASK_RECORD_BYTES)break;candidate={...candidate,logs:candidate.logs.map(x=>bounded(x,cap)),...(candidate.commands?{commands:sanitizeCommands(candidate.commands,cap)}:{})};bytes=Buffer.from(JSON.stringify(candidate,null,2),'utf8')}if(bytes.length>MAX_TASK_RECORD_BYTES){candidate={...candidate,argv:candidate.argv.slice(0,32).map(x=>bounded(x,256)),logs:[],artifacts:candidate.artifacts.slice(0,32).map(x=>bounded(x,256)),...(candidate.commands?{commands:candidate.commands.slice(0,8).map(c=>({argv:c.argv.slice(0,8).map(x=>bounded(x,128)),exitCode:c.exitCode,cancelled:c.cancelled,truncated:true}))}:{})};bytes=Buffer.from(JSON.stringify(candidate,null,2),'utf8')}await atomicWrite(file,bytes);return candidate}
 list(){return [...this.records.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(clone)}
 get(id:string){if(typeof id!=='string'||!UUID.test(id))throw Error('Invalid task id.');const r=this.records.get(id);if(!r)throw Error('Unknown task.');return clone(r)}
 exportRecord(id:string){const r=this.get(id);return {...r,envId:r.envId?'[environment]':undefined,projectHash:'[hash]',sessionId:'[session]',argv:safeCommand(r.argv),logs:r.logs.length?['[omitted for privacy]']:[],cwd:r.cwd?'[path omitted]':undefined,executable:r.executable?'[path omitted]':undefined,artifacts:r.artifacts.map(()=> '[path omitted]'),reportPath:r.reportPath?'[path omitted]':undefined,error:r.error?'[diagnostic omitted for privacy]':undefined}}
}
