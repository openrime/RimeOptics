import { useI18n } from './i18n'
import type { MessageKey } from '../shared/i18n'
import { useState } from 'react'
import type { ProjectBridge, ProjectResult } from '../shared/contracts'
import type { InteropRequest } from '../shared/interop'
export function projectConfigurations(text?: string): { configurations: { configuration_id: string }[]; state: Extract<MessageKey, 'resources.noConfigurations'> | null } {
 try {
  const value = text ? JSON.parse(text) : null
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.configurations)) return { configurations: [], state: 'resources.noConfigurations' }
  const configurations = value.configurations.filter((entry: any) => entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.configuration_id === 'string')
  return { configurations, state: configurations.length ? null : 'resources.noConfigurations' }
 } catch { return { configurations: [], state: 'resources.noConfigurations' } }
}
export function ResourcePanel({bridge,busy,onBusy,onProject,onLog,text}:{bridge?:ProjectBridge;busy:boolean;onBusy:(v:boolean)=>void;onProject:(v:ProjectResult)=>void;onLog:(v:string)=>void;text?:string}) {
 const { t } = useI18n()

 const [discovery,setDiscovery]=useState<any>(null),[answer,setAnswer]=useState<any>(null),[preview,setPreview]=useState<any>(null)
 const [filters,setFilters]=useState(''),[where,setWhere]=useState(''),[configuration,setConfiguration]=useState('')
 async function call(v:InteropRequest){if(!bridge||busy)return;onBusy(true);try{const r=await bridge.interop(v);if(r.status==='error')onLog(r.message);else if(r.status==='ok'){if('project'in r)onProject(r);else if(v.kind==='discover')setDiscovery(r.value);else if(['inspect','case','import'].includes(v.kind))setPreview(r.value);else setAnswer(r.value)}}catch{onLog(t('resources.failed'))}finally{onBusy(false)}}
 const candidates=Array.isArray(answer?.result?.candidates)?answer.result.candidates:[],{configurations,state:configurationState}=projectConfigurations(text)
 return <section className="runtime resources-panel"><h1>{t('resources.title')} </h1><p>{t('resources.offline')} <strong>{t('resources.unconfirmed')} </strong>{t('resources.discoveryHelp')} </p>
 <button disabled={busy} onClick={()=>void call({kind:'discover'})}>{t('resources.load')} </button> <button disabled={busy} onClick={()=>void call({kind:'import'})}>{t('resources.import')} </button>
 <details><summary>{t('resources.facets')} </summary><pre>{JSON.stringify(discovery&&{info:discovery.info,facets:discovery.facets,fields:discovery.fields},null,2)}</pre></details>
 <h2>{t('resources.searchTitle')} </h2><label>{t('resources.filters')} <textarea aria-label={t('resources.filtersAria')} value={filters} onChange={e=>setFilters(e.target.value)} placeholder="design_type=camera_lens"/></label>
 <label>{t('resources.criteria')} <textarea aria-label={t('resources.criteriaAria')} value={where} onChange={e=>setWhere(e.target.value)} placeholder="first_order.effective_focal_length_mm between_inclusive [17.1,18.9]"/></label>
 <button disabled={busy} onClick={()=>void call({kind:'search',filters:filters.split('\n').map(s=>s.trim()).filter(Boolean),where:where.split('\n').map(s=>s.trim()).filter(Boolean)})}>{t('resources.search')} </button>
 {candidates.map((c:any)=><article key={`${c.record_id}:${c.configuration_id}`}><h3>{c.title}</h3><p>{t('resources.candidateIdentity', { id: c.record_id, configuration: c.configuration_id ?? t('resources.asWritten'), outcome: c.outcome })}</p><pre>{JSON.stringify({facts:c.facts,constraints:c.constraints,unknowns:c.unknowns,shortfalls:c.shortfalls},null,2)}</pre><button disabled={busy} onClick={()=>void call({kind:'inspect',id:c.record_id,configuration:c.configuration_id??null})}>{t('resources.inspect')} </button></article>)}
 <h2>{t('resources.cases')} </h2><p>{t('resources.caseHelp')} </p>
 <select aria-label={t('resources.caseAria')} defaultValue="" disabled={busy} onChange={e=>{if(e.target.value)void call({kind:'case',id:e.target.value})}}><option value="">{t('resources.chooseCase')} </option>{discovery?.cases?.cases?.map((c:any)=><option key={c.name} value={c.name}>{c.name} · {c.provenance}</option>)}</select>
 {preview&&<section><h2>{t('resources.previewTitle', { kind: preview.kind })}</h2><p>{t('resources.previewHelp', { sha256: preview.sha256 })}</p><details open><summary>{t('resources.auditDetails')} </summary><pre>{JSON.stringify({details:preview.details,notices:preview.notices},null,2)}</pre></details><details><summary>{t('resources.native')} </summary><pre>{preview.native}</pre></details><button disabled={busy} onClick={()=>void call({kind:'copy',token:preview.token})}>{t('resources.copy')} </button></section>}
 <h2>{t('resources.exportTitle')} </h2><p>{t('resources.exportHelp')} </p><label>{t('resources.configuration')} <select aria-label={t('resources.exportConfiguration')} value={configuration} onChange={e=>setConfiguration(e.target.value)}><option value="">{t('resources.default')} </option>{configurations.map(c=><option key={c.configuration_id} value={c.configuration_id}>{c.configuration_id}</option>)}</select></label>{configurationState&&<p role="status">{configurationState && t(configurationState)}</p>}
 {(['zmx','manufacturing'] as const).map(format=><button key={format} disabled={busy||!text} onClick={()=>void call({kind:'export',format,configuration:configuration||null})}>{t(format === 'zmx' ? 'resources.exportZmx' : 'resources.exportManufacturing')}</button>)}
 <details open><summary>{t('resources.response')} </summary><pre>{JSON.stringify(answer,null,2)}</pre></details></section>
}
