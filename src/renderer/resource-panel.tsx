import { ResourcePreview } from './resource-preview'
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
export function ResourcePanel({bridge,busy,onBusy,onProject,onLog,onOpenedCopy,text}:{bridge?:ProjectBridge;busy:boolean;onBusy:(v:boolean)=>void;onProject:(v:ProjectResult)=>void;onLog:(v:string)=>void;onOpenedCopy:()=>void;text?:string}) {
 const { t } = useI18n()

 const [discovery,setDiscovery]=useState<any>(null),[answer,setAnswer]=useState<any>(null),[preview,setPreview]=useState<any>(null),[selectedCandidate,setSelectedCandidate]=useState<any>(null),[localStatus,setLocalStatus]=useState<string|null>(null),[localError,setLocalError]=useState<string|null>(null)
 const [filters,setFilters]=useState(''),[where,setWhere]=useState(''),[configuration,setConfiguration]=useState(''),[previewTab,setPreviewTab]=useState<'native'|'details'|'notices'>('native')
 async function call(v:InteropRequest){if(v.kind==='inspect'){const candidate=candidates.find((c:any)=>c.record_id===v.id&&(c.configuration_id??null)===v.configuration);if(candidate){await openPreview(candidate);return}}if(!bridge){const message=t('resources.bridgeMissing');setLocalError(message);onLog(message);return}if(busy){const message=t('resources.busy');setLocalStatus(message);onLog(message);return}setLocalStatus(v.kind==='search'?t('resources.searching'):t('resources.working'));setLocalError(null);if(v.kind==='search'){setAnswer(null);setPreview(null);setSelectedCandidate(null)}if(['case','import'].includes(v.kind))setPreview(null);onBusy(true);try{const r=await bridge.interop(v);if(r.status==='error'){setLocalStatus(null);setLocalError(r.message);onLog(r.message)}else if(r.status==='cancelled'){setLocalStatus(t('resources.cancelled'))}else if(r.status==='ok'){setLocalStatus(null);if('project'in r){setLocalStatus(t('resources.projectOpened'));onOpenedCopy();window.dispatchEvent(new Event('rimeoptics:project-opened'));onProject(r);setSelectedCandidate(null);setPreview(null)}else if(v.kind==='discover'){setDiscovery(r.value);setLocalStatus(t('resources.loaded'))}else if(v.kind==='search'){setAnswer(r.value);setLocalStatus(t('resources.searchComplete',{count:Array.isArray((r.value as any)?.result?.candidates)?(r.value as any).result.candidates.length:0}))}else if(['case','import'].includes(v.kind)){if(!(r.value as any)?.token||typeof (r.value as any)?.native!=='string')throw new Error(t('resources.invalidPreview'));setPreview(r.value);setPreviewTab('native');setLocalStatus(v.kind==='import'?t('resources.imported'):t('resources.previewLoaded'));setSelectedCandidate(null)}else if(v.kind==='saveNative')setLocalStatus(t('resources.savedNative'));else if(v.kind==='copy')setLocalStatus(t('resources.projectOpened'));else if(v.kind==='export'){setAnswer(r.value);setLocalStatus(t('resources.exported'))}else setAnswer(r.value)}}catch(e){const message=e instanceof Error?e.message:t('resources.failed');setLocalStatus(null);setLocalError(message);onLog(message)}finally{onBusy(false)}}
 const candidates=Array.isArray(answer?.result?.candidates)?answer.result.candidates:[],{configurations,state:configurationState}=projectConfigurations(text)
 const openPreview=async(candidate:any)=>{
  setSelectedCandidate(candidate);setPreview(null);setLocalError(null);setLocalStatus(t('resources.working'));onBusy(true)
  try{
   if(!bridge)throw new Error(t('resources.bridgeMissing'))
   const response=await bridge.interop({kind:'inspect',id:candidate.record_id,configuration:candidate.configuration_id??null})
   if(response.status==='error')throw new Error(response.message)
   if(response.status==='cancelled'){setLocalStatus(t('resources.cancelled'));return}
   if(!('value'in response))throw new Error(t('resources.invalidPreview'))
   const value=response.value as any
   if(!value?.token||typeof value.native!=='string')throw new Error(t('resources.invalidPreview'))
   setPreview(value);setPreviewTab('native');setLocalStatus(t('resources.previewLoaded'))
  }catch(e){const message=e instanceof Error?e.message:t('resources.failed');setLocalError(message);setLocalStatus(null);onLog(message)}finally{onBusy(false)}
 }
 return <section className="runtime resources-panel"><h1>{t('resources.title')} </h1><p>{t('resources.offline')} <strong>{t('resources.unconfirmed')} </strong>{t('resources.discoveryHelp')} </p>{localStatus&&<p role="status" className="resource-status">{localStatus}</p>}{localError&&<p role="alert" className="resource-error">{t('resources.errorPrefix')} {localError}</p>}
 <button disabled={busy} onClick={()=>void call({kind:'discover'})}>{t('resources.load')} </button> <button disabled={busy} onClick={()=>void call({kind:'import'})}>{t('resources.import')} </button>
 <details><summary>{t('resources.facets')} </summary><pre>{JSON.stringify(discovery&&{info:discovery.info,facets:discovery.facets,fields:discovery.fields},null,2)}</pre></details>
 <h2>{t('resources.searchTitle')} </h2><label>{t('resources.filters')} <textarea aria-label={t('resources.filtersAria')} value={filters} onChange={e=>setFilters(e.target.value)} placeholder="design_type=camera_lens"/></label>
 <label>{t('resources.criteria')} <textarea aria-label={t('resources.criteriaAria')} value={where} onChange={e=>setWhere(e.target.value)} placeholder="first_order.effective_focal_length_mm between_inclusive [17.1,18.9]"/></label>
 <button disabled={busy} onClick={()=>void call({kind:'search',filters:filters.split('\n').map(s=>s.trim()).filter(Boolean),where:where.split('\n').map(s=>s.trim()).filter(Boolean)})}>{t('resources.search')} </button>
 <div className="resource-workspace"><div className="resource-results"><h2>{t('resources.results')}</h2>{candidates.length===0?<p>{answer?t('resources.noResults'):t('resources.searchHelp')}</p>:candidates.map((c:any)=><article className={selectedCandidate?.record_id===c.record_id&&selectedCandidate?.configuration_id===c.configuration_id?'selected-resource':''} key={`${c.record_id}:${c.configuration_id}`}><h3>{c.title}</h3><p>{t('resources.candidateIdentity', { id: c.record_id, configuration: c.configuration_id ?? t('resources.asWritten'), outcome: c.outcome })}</p><details><summary>{t('resources.candidateEvidence')}</summary><pre>{JSON.stringify({facts:c.facts,constraints:c.constraints,unknowns:c.unknowns,shortfalls:c.shortfalls},null,2)}</pre></details><button disabled={busy} onClick={()=>void openPreview(c)}>{t('resources.inspect')}</button></article>)}</div>{preview?<ResourcePreview preview={preview} tab={previewTab} setTab={setPreviewTab} busy={busy} onAction={kind=>void call({kind,token:preview.token})}/>:<aside className="resource-preview-empty"><h2>{t('resources.previewWaiting')}</h2><p>{t('resources.previewHint')}</p></aside>}</div>
<h2>{t('resources.cases')} </h2><p>{t('resources.caseHelp')} </p>
 <select aria-label={t('resources.caseAria')} value={selectedCandidate?.kind==='case'?selectedCandidate.id:''} disabled={busy||!discovery} onChange={e=>{if(e.target.value){setSelectedCandidate({kind:'case',id:e.target.value});void call({kind:'case',id:e.target.value})}}}><option value="">{t('resources.chooseCase')} </option>{discovery?.cases?.cases?.map((c:any)=><option key={c.name} value={c.name}>{c.name} · {c.provenance}</option>)}</select>

 <h2>{t('resources.exportTitle')} </h2><p>{t('resources.exportHelp')} </p><label>{t('resources.configuration')} <select aria-label={t('resources.exportConfiguration')} value={configuration} onChange={e=>setConfiguration(e.target.value)}><option value="">{t('resources.default')} </option>{configurations.map(c=><option key={c.configuration_id} value={c.configuration_id}>{c.configuration_id}</option>)}</select></label>{configurationState&&<p role="status">{configurationState && t(configurationState)}</p>}
 {(['zmx','manufacturing'] as const).map(format=><button key={format} disabled={busy||!text} onClick={()=>void call({kind:'export',format,configuration:configuration||null})}>{t(format === 'zmx' ? 'resources.exportZmx' : 'resources.exportManufacturing')}</button>)}
 <details open><summary>{t('resources.response')} </summary><pre>{JSON.stringify(answer,null,2)}</pre></details></section>
}
