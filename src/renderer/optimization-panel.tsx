import { useI18n } from './i18n'
import { useState } from 'react'
import type { ProjectResult } from '../shared/contracts'
import type { OptimizeReport, OptimizeRequest } from '../shared/optimization'

export function OptimizationPanel({projectName,busy,onBusy,onProject}:{projectName?:string;busy:boolean;onBusy:(v:boolean)=>void;onProject:(v:ProjectResult)=>void}) {
 const { t } = useI18n()

 const [spec,setSpec]=useState(''),[report,setReport]=useState<OptimizeReport|null>(null),[message,setMessage]=useState(''),[taskId,setTaskId]=useState(''),[studyId,setStudyId]=useState(''),[study,setStudy]=useState<any>(null),[workers,setWorkers]=useState(1)
 const request=async(value:OptimizeRequest)=>{
  onBusy(true);setMessage(t('optimization.working'))
  try{
   const r=await window.project!.optimize(value)
   if(r.status==='error')throw new Error(r.message)
   if(r.status==='ok'&&'project' in r){onProject(r);setMessage(t('optimization.adopted'));setReport(null)}
   else if(r.status==='ok'&&'value'in r){
    if(value.kind==='load'){setSpec(JSON.stringify(r.value,null,2));setReport(null);setMessage(t('optimization.loaded'))}
    else if(value.kind.startsWith('study')){const data=r.value as any; if(data.studyId)setStudyId(data.studyId); setStudy(data); setMessage(t('study.finished', { operation: t(({ studyCandidates: 'study.plan', studyRun: 'study.run', studyStatus: 'study.status', studyAggregate: 'study.aggregate' } as const)[value.kind as 'studyCandidates' | 'studyRun' | 'studyStatus' | 'studyAggregate']) }))}
    else{const data=r.value as OptimizeReport;setReport(data);setTaskId(data.taskId);setMessage(t('optimization.resultLoaded'))}
   }
  }catch(e){setMessage(e instanceof Error?e.message:t('optimization.failed'))}finally{onBusy(false)}
 }
 return <section className="runtime optimization-panel" aria-label={t('nav.optimization')}>
  <h1>{t('optimization.title')} </h1>
  <p>{t('optimization.currentProject', { name: projectName ?? t('common.none') })}{t('optimization.flow')} </p>
  <p>{t('optimization.specHelp')} </p>
  <button disabled={busy||!projectName} onClick={()=>void request({kind:'load'})}>{t('optimization.load')} </button>
  <label>{t('optimization.spec')} <textarea aria-label={t('optimization.spec')} rows={18} style={{width:'100%'}} value={spec} onChange={e=>setSpec(e.target.value)}/></label>
  <button disabled={busy||!spec} onClick={()=>{try{void request({kind:'run',spec:JSON.parse(spec)})}catch{setMessage(t('optimization.invalidJson'))}}}>{t('optimization.run')} </button>
  <label>{t('optimization.taskId')} <input value={taskId} onChange={e=>setTaskId(e.target.value)}/></label>
  <button disabled={busy||!taskId} onClick={()=>void request({kind:'read',taskId})}>{t('optimization.read')} </button>
  <p role="status">{message}</p>
  {report&&<><h2>{report.result?.status ?? t('optimization.failed')} · {t(report.verified ? 'optimization.verified' : 'optimization.notVerified')}</h2>
   <p>{t('optimization.execution', { execution: report.execution, exit: report.exitCode ?? t('common.missing'), reproduction: report.result?.verification?.reproduction?.status ?? t('common.missing'), valid: String(report.result?.verification?.dense?.valid ?? t('common.missing')), feasible: String(report.result?.verification?.dense?.feasible_after ?? t('common.missing')) })}</p>
   <button disabled={busy||!report.verified} onClick={()=>void request({kind:'adopt',taskId:report.taskId})}>{t('optimization.adopt')} </button>
   <pre aria-label={t('optimization.result')}>{JSON.stringify(report,null,2)}</pre></>}
  <p>{t('optimization.verificationHelp')} </p>
  <hr/><h2>{t('study.title')} </h2>
  <p>{t('study.help')} </p>
  <button disabled={busy||!projectName} onClick={()=>void request({kind:'studyCandidates',candidates:[{kind:'current'}]})}>{t('study.plan')} </button>
  <label>{t('study.id')} <input value={studyId} onChange={e=>setStudyId(e.target.value)}/></label>
  <label>{t('study.workers')} <input type="number" min={1} max={4} value={workers} onChange={e=>setWorkers(Number(e.target.value))}/></label>
  <button disabled={busy||!studyId} onClick={()=>void request({kind:'studyRun',studyId,workers,resume:false})}>{t('study.run')} </button>
  <button disabled={busy||!studyId} onClick={()=>void request({kind:'studyRun',studyId,workers,resume:true})}>{t('study.resume')} </button>
  <button disabled={busy||!studyId} onClick={()=>void request({kind:'studyStatus',studyId})}>{t('study.status')} </button>
  <button disabled={busy||!studyId} onClick={()=>void request({kind:'studyAggregate',studyId})}>{t('study.aggregate')} </button>
  {study&&<pre aria-label={t('study.result')}>{JSON.stringify(study,null,2)}</pre>}
  <p>{t('study.resumeHelp')} </p>
 </section>
}
