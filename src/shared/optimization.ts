import { TOLERANCE_TIERS, validateToleranceConfig, type ToleranceSpecConfig, type ToleranceTier } from './tolerance'
import {
  validateGenericOptimizeConfig,
  validateSweepConfig,
  type GenericOptimizeConfig,
  type SweepSpecConfig,
} from './engineering-ledger'
import { validateDesignTreeRequest, type DesignTreeRequest } from './design-tree'

export interface AssemblyPlanOptions {
  beamHeightMm?: number
  maxBoardSizeMm?: [number, number]
  includePurchaseBom?: boolean
  mechanicalCatalog?: Record<string, unknown>
}

export interface LinearNetworkOptions {
  wavelengthNm?: number
  observationId?: string
  sourceId?: string
  configuration?: string | null
}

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
 | {kind:'toleranceIntervene'; toleranceTaskId?:string}
 | {kind:'dfxRun'; configuration?:string|null}
 | {kind:'sweepRun'; config:SweepSpecConfig}
 | {kind:'sweepRead'; taskId:string}
 | {kind:'genericOptimizeRun'; config:GenericOptimizeConfig}
 | {kind:'genericOptimizeRead'; taskId:string}
 | {kind:'genericOptimizeAdopt'; taskId:string}
 | {kind:'nodeTree'; request:DesignTreeRequest}
 | {kind:'assemblyPlanRun'; options?:AssemblyPlanOptions}
 | {kind:'linearNetworkRun'; options?:LinearNetworkOptions}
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
 if(v.kind==='toleranceIntervene'){
  if(Object.keys(v).some(k=>k!=='kind'&&k!=='toleranceTaskId'))throw new Error('Invalid optimization request.')
  if(v.toleranceTaskId!==undefined&&(typeof v.toleranceTaskId!=='string'||!/^[a-f0-9-]{36}$/.test(v.toleranceTaskId)))throw new Error('Invalid toleranceTaskId.')
  return {kind:'toleranceIntervene',...(v.toleranceTaskId!==undefined?{toleranceTaskId:v.toleranceTaskId}:{})}
 }
 if(v.kind==='nodeTree'){
  if(Object.keys(v).sort().join(',')!=='kind,request')throw new Error('Invalid optimization request.')
  return {kind:'nodeTree',request:validateDesignTreeRequest(v.request)}
 }
 if(v.kind==='assemblyPlanRun'){
  if(Object.keys(v).some(k=>k!=='kind'&&k!=='options'))throw new Error('Invalid optimization request.')
  if(v.options!==undefined){
   if(!v.options||typeof v.options!=='object'||Array.isArray(v.options)||Object.keys(v.options).some(k=>!['beamHeightMm','maxBoardSizeMm','includePurchaseBom','mechanicalCatalog'].includes(k)))throw new Error('Invalid assemblyPlanRun options.')
   if(v.options.beamHeightMm!==undefined&&(typeof v.options.beamHeightMm!=='number'||!Number.isFinite(v.options.beamHeightMm)||v.options.beamHeightMm<=5||v.options.beamHeightMm>1000))throw new Error('Invalid beamHeightMm.')
   if(v.options.maxBoardSizeMm!==undefined&&(!Array.isArray(v.options.maxBoardSizeMm)||v.options.maxBoardSizeMm.length!==2||v.options.maxBoardSizeMm.some((x:any)=>typeof x!=='number'||!Number.isFinite(x)||x<=10||x>10000)))throw new Error('Invalid maxBoardSizeMm.')
   if(v.options.includePurchaseBom!==undefined&&typeof v.options.includePurchaseBom!=='boolean')throw new Error('Invalid includePurchaseBom.')
   if(v.options.mechanicalCatalog!==undefined&&(!v.options.mechanicalCatalog||typeof v.options.mechanicalCatalog!=='object'||Array.isArray(v.options.mechanicalCatalog)||JSON.stringify(v.options.mechanicalCatalog).length>2*1024*1024))throw new Error('Invalid mechanicalCatalog JSON.')
  }
  return {kind:'assemblyPlanRun',...(v.options?{options:v.options}:{})}
 }
 if(v.kind==='linearNetworkRun'){
  if(Object.keys(v).some(k=>k!=='kind'&&k!=='options'))throw new Error('Invalid optimization request.')
  if(v.options!==undefined){
   if(!v.options||typeof v.options!=='object'||Array.isArray(v.options)||Object.keys(v.options).some(k=>!['wavelengthNm','observationId','sourceId','configuration'].includes(k)))throw new Error('Invalid linearNetworkRun options.')
   if(v.options.wavelengthNm!==undefined&&(typeof v.options.wavelengthNm!=='number'||!Number.isFinite(v.options.wavelengthNm)||v.options.wavelengthNm<100||v.options.wavelengthNm>20000))throw new Error('Invalid wavelengthNm.')
   for(const sk of ['observationId','sourceId','configuration'] as const){
    const sv=v.options[sk]
    if(sv!==undefined&&sv!==null&&(typeof sv!=='string'||!sv.trim()||sv.length>128||/[\x00-\x1f/\\]/.test(sv)||sv.startsWith('-')))throw new Error(`Invalid ${sk}.`)
   }
  }
  return {kind:'linearNetworkRun',...(v.options?{options:v.options}:{})}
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
