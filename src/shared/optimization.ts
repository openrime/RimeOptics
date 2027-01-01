import { TOLERANCE_TIERS, validateToleranceConfig, type ToleranceSpecConfig, type ToleranceTier } from './tolerance'
import {
  validateGenericOptimizeConfig,
  validateSweepConfig,
  type GenericOptimizeConfig,
  type SweepSpecConfig,
} from './engineering-ledger'

export type StudyCandidate = { kind:'current' } | { kind:'adopted'; taskId:string }
export type StudyRequest =
 {kind:'load'} | {kind:'run';spec:unknown} | {kind:'read';taskId:string} | {kind:'adopt';taskId:string}
 | {kind:'studyCandidates'; candidates:StudyCandidate[]; targets?:string[]; planOnly?:boolean}
 | {kind:'studyRun'; studyId:string; workers:number; resume?:boolean}
 | {kind:'studyStatus'|'studyAggregate'; studyId:string}
 | {kind:'toleranceDefault'; tier?:ToleranceTier}
 | {kind:'sensitivityRun'; config:ToleranceSpecConfig}
 | {kind:'toleranceRun'; config:ToleranceSpecConfig}
 | {kind:'toleranceRead'; taskId:string}
 | {kind:'dfxRun'; configuration?:string|null}
 | {kind:'sweepRun'; config:SweepSpecConfig}
 | {kind:'sweepRead'; taskId:string}
 | {kind:'genericOptimizeRun'; config:GenericOptimizeConfig}
 | {kind:'genericOptimizeRead'; taskId:string}
 | {kind:'genericOptimizeAdopt'; taskId:string}
export type OptimizeRequest = StudyRequest
export interface OptimizeReport { taskId:string; inputSha256:string; execution:'completed'|'failed'; exitCode:number|null; verified:boolean; candidateAvailable:boolean; result:any; error:string|null; cancelled?:boolean }
export interface StudyReport { studyId:string; execution:'planned'|'completed'|'failed'; exitCode:number|null; summary:any; error:string|null }
export function validateOptimizeRequest(v:any):OptimizeRequest {
 if(!v||typeof v!=='object'||Array.isArray(v)||typeof v.kind!=='string')throw new Error('Invalid optimization request.')
 if(v.kind==='toleranceDefault'){
  if(Object.keys(v).some(k=>k!=='kind'&&k!=='tier'))throw new Error('Invalid optimization request.')
  if(v.tier!==undefined&&!TOLERANCE_TIERS.includes(v.tier))throw new Error('Invalid tolerance tier.')
  return v
 }
 if(v.kind==='sensitivityRun'||v.kind==='toleranceRun'){
  if(Object.keys(v).sort().join(',')!=='config,kind')throw new Error('Invalid optimization request.')
  return {kind:v.kind,config:validateToleranceConfig(v.config)}
 }
 if(v.kind==='toleranceRead'||v.kind==='sweepRead'||v.kind==='genericOptimizeRead'||v.kind==='genericOptimizeAdopt'){
  if(Object.keys(v).sort().join(',')!=='kind,taskId'||typeof v.taskId!=='string'||!/^[a-f0-9-]{36}$/.test(v.taskId))throw new Error('Invalid optimization identity.')
  return {kind:v.kind,taskId:v.taskId}
 }
 if(v.kind==='dfxRun'){
  if(Object.keys(v).some(k=>k!=='kind'&&k!=='configuration'))throw new Error('Invalid optimization request.')
  if(v.configuration!==undefined&&v.configuration!==null&&(typeof v.configuration!=='string'||!v.configuration.trim()||v.configuration.length>128||/[\x00-\x1f/\\]/.test(v.configuration)||v.configuration.startsWith('-')))throw new Error('Invalid configuration.')
  return {kind:'dfxRun',...(v.configuration!==undefined?{configuration:v.configuration}:{})}
 }
 if(v.kind==='sweepRun'){
  if(Object.keys(v).sort().join(',')!=='config,kind')throw new Error('Invalid optimization request.')
  return {kind:'sweepRun',config:validateSweepConfig(v.config)}
 }
 if(v.kind==='genericOptimizeRun'){
  if(Object.keys(v).sort().join(',')!=='config,kind')throw new Error('Invalid optimization request.')
  return {kind:'genericOptimizeRun',config:validateGenericOptimizeConfig(v.config)}
 }
 const allowed=['load','run','read','adopt','studyCandidates','studyRun','studyStatus','studyAggregate']
 if(!allowed.includes(v.kind))throw new Error('Invalid optimization request.')
 const keys=v.kind==='run'?['kind','spec']:v.kind==='read'||v.kind==='adopt'?['kind','taskId']:v.kind==='studyCandidates'?['kind','candidates','planOnly','targets']:v.kind==='studyRun'?['kind','studyId','workers','resume']:v.kind==='studyStatus'||v.kind==='studyAggregate'?['kind','studyId']:['kind']
 const actual=Object.keys(v).sort(); const required=v.kind==='studyCandidates'?['candidates','kind']:v.kind==='studyRun'?['kind','studyId','workers']:keys
 if(actual.some(k=>!keys.includes(k))||required.some(k=>!actual.includes(k)))throw new Error('Invalid optimization request.')
 if((v.kind==='read'||v.kind==='adopt'||v.kind==='studyRun'||v.kind==='studyStatus'||v.kind==='studyAggregate')&&(typeof v.taskId==='string'&&!/^[a-f0-9-]{36}$/.test(v.taskId)) || (v.kind==='studyRun'||v.kind==='studyStatus'||v.kind==='studyAggregate')&&(!/^[a-f0-9-]{36}$/.test(v.studyId)))throw new Error('Invalid optimization identity.')
 if(v.kind==='studyRun'&&(!Number.isInteger(v.workers)||v.workers<1||v.workers>4))throw new Error('Workers must be 1–4.')
 if(v.kind==='studyCandidates'&&(!Array.isArray(v.candidates)||v.candidates.length<1||v.candidates.length>100||v.candidates.some((c:any)=>!c||!['current','adopted'].includes(c.kind)||(c.kind==='adopted'&&typeof c.taskId!=='string'))))throw new Error('Invalid study candidates.')
 return v
}
export function verificationPassed(result:any):boolean { const v=result?.verification; return ['CONVERGED','STOPPED'].includes(result?.status)&&!!result?.best&&v?.reproduction?.status==='REPRODUCED'&&v.reproduction.valid===true&&v.reproduction.feasible===true&&v.dense?.valid===true&&v.dense.feasible_after===true&&result.counts?.verification_evaluations>=2 }
