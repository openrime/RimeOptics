import { useI18n } from './i18n'
import { useState } from 'react'
import { reachableModels, surfaceFields, type ModelEdit } from '../shared/model-editor'
import { JsonFold } from './json-fold'
export function ModelEditor({text,busy,onEdit}:{text:string;busy:boolean;onEdit:(v:ModelEdit)=>Promise<void>}) {
 const { t } = useI18n()

  const base=JSON.parse(text), [configurationId,setConfiguration]=useState(''), doc=structuredClone(base), [selected,setSelected]=useState(doc.components?.[0]?.instance_id??''), [scope,setScope]=useState<'all'|'instance'|''>('')
  const config=base.configurations?.find((v:any)=>v.configuration_id===configurationId)
  if(config) {
    for(const o of config.source_models??[]) { const c=doc.components.find((c:any)=>c.instance_id===o.instance_id); if(c)c.source_model=o.source_model }
    for(const o of config.observation_poses??[]) { const p=doc.observations.find((p:any)=>p.observation_id===o.observation_id); if(p)p.pose=o.pose }
    for(const o of config.component_poses??[]) { const c=doc.components.find((c:any)=>c.instance_id===o.instance_id); if(c)c.nominal_pose=o.nominal_pose }
    if(config.system_aperture) doc.system_aperture=config.system_aperture
  }
  const edit=(v:ModelEdit)=>onEdit(configurationId?{...v,configurationId}:v)
  const lifecycle=(entity:'source'|'observation',id:string,action:'duplicate'|'remove')=>{
    const newId=action==='duplicate'?prompt(t('model.newIdentity'),`${id}-copy`):id
    if(newId&&confirm(t('model.lifecycleConfirm', { action: t(action === 'duplicate' ? 'model.duplicate' : 'model.remove'), entity: t(entity === 'source' ? 'model.source' : 'model.observation'), id, newId }))) void edit({kind:'lifecycle',entity,id,action,newId})
  }
  const c=doc.components?.find((c:any)=>c.instance_id===selected), models=reachableModels(doc,c?.optical_model_id)
  const blocked=busy|| (!!base.configurations?.length&&!config), geometryBlocked=blocked||!!config
  return <section><h2>{t('model.title')} </h2><label>{t('model.configuration')} <select aria-label={t('model.editConfiguration')} value={configurationId} onChange={e=>setConfiguration(e.target.value)}><option value="">{t('model.base')} </option>{base.configurations?.map((c:any)=><option key={c.configuration_id}>{c.configuration_id}</option>)}</select></label><label>{t('model.component')} <select aria-label={t('model.component')} value={selected} onChange={e=>{setSelected(e.target.value);setScope('')}}>{doc.components?.map((c:any)=><option key={c.instance_id}>{c.instance_id}</option>)}</select></label>
    {doc.configurations?.length>0&&<p role="alert">{t('model.configurationHelp')} </p>}
    {c?.product&&<div><p>{t('model.catalogHelp')} </p><button disabled={geometryBlocked} onClick={()=>{if(confirm(t('model.detachConfirm'))) void edit({kind:'catalog',instanceId:selected})}}>{t('model.detach')} </button><JsonFold label={t('json.catalogProduct')} value={c.product} resetKey={`${configurationId}:${selected}:product`} /></div>}
    {models.length>0&&<label>{t('model.scope')} <select aria-label={t('model.scope')} value={scope} onChange={e=>setScope(e.target.value as typeof scope)}><option value="">{t('model.chooseScope')} </option><option value="all">{t('model.editAll')} </option><option value="instance">{t('model.copyInstance')} </option></select></label>}
    {models.length>0&&!geometryBlocked&&!scope&&(
      <div className="unlock-banner">
        <span>{t('model.unlockPrompt')}</span>
        <div className="actions">
          <button type="button" className="primary" onClick={()=>setScope('all')}>{t('model.unlockAll')}</button>
          {models.length===1&&doc.optical_models?.find((m:any)=>m.model_id===c?.optical_model_id)?.model?.model_kind==='SURFACE_SEQUENCE'&&(
            <button type="button" onClick={()=>setScope('instance')}>{t('model.unlockInstance')}</button>
          )}
        </div>
      </div>
    )}
    {models.length>0&&!geometryBlocked&&scope==='instance'&&models.some((id:string)=>id!==c?.optical_model_id)&&(
      <p role="status" className="unlock-banner warning">{t('model.compoundInstanceHint')}</p>
    )}
    {models.map(id=>{const m=doc.optical_models?.find((m:any)=>m.model_id===id); if(!m)return null; const users=doc.components.filter((c:any)=>reachableModels(doc,c.optical_model_id).includes(id)).map((c:any)=>c.instance_id)
      return <div key={id}><h3>{id} · {m.model.model_kind}</h3><p className="source-note">{t('model.usersHelp', { users: users.join(', ') })}</p>
      {m.model.model_kind==='SURFACE_SEQUENCE'?<><div className="pose-scroll"><table><thead><tr><th>{t('model.surface')} </th>{surfaceFields.map(f=><th key={f}>{f}</th>)}<th>{t('model.medium')} </th></tr></thead><tbody>{m.model.surfaces.map((s:any,i:number)=><tr key={s.surface_id}><td>{s.surface_id}<button disabled={geometryBlocked||scope!=='all'} onClick={()=>{if(confirm(t('model.insertConfirm', { surface: s.surface_id, users: users.join(', ') }))) void edit({kind:'surfaceStructure',instanceId:selected,modelId:id,surfaceId:s.surface_id,scope:'all',action:'insertAfter'})}}>{t('model.insert')} </button><button disabled={geometryBlocked||scope!=='all'} onClick={()=>{if(confirm(t('model.deleteConfirm', { surface: s.surface_id, users: users.join(', ') }))) void edit({kind:'surfaceStructure',instanceId:selected,modelId:id,surfaceId:s.surface_id,scope:'all',action:'delete'})}}>{t('model.delete')} </button><label>A4, A6, … A18<Scalar label={t('model.asphereLabel', { model: id, surface: s.surface_id })} value={(s.aspheric_coefficients??[]).join(',')} disabled={geometryBlocked||scope!=='all'} apply={value=>edit({kind:'asphere',instanceId:selected,modelId:id,surfaceId:s.surface_id,coefficients:value.split(',').map(s=>s.trim()),scope:'all'})}/></label></td>{surfaceFields.map(field=><td key={field}><Scalar value={s[field]??''} label={`${id} ${s.surface_id} ${field}`} disabled={geometryBlocked||!scope||(scope==='instance'&&c.optical_model_id!==id)} apply={value=>edit({kind:'surface',instanceId:selected,modelId:id,surfaceId:s.surface_id,field,value,scope:scope as 'all'|'instance'})}/></td>)}<td>{i<m.model.media.length?<><small>ΔZ = {Number(m.model.surfaces[i+1]?.vertex_z_mm)-Number(s.vertex_z_mm)} {t('model.displayOnly')} </small><select aria-label={t('model.gapLabel', { model: id, gap: i })} disabled={geometryBlocked||!scope} value={m.model.media[i]} onChange={e=>void edit({kind:'medium',instanceId:selected,modelId:id,gap:i,materialId:e.target.value,scope:scope as 'all'|'instance'})}>{['AIR',...(doc.model_materials??[]).map((m:any)=>m.material_id)].map(mat=><option key={mat}>{mat}</option>)}</select></>: t('model.exit')}</td></tr>)}</tbody></table></div><p className="source-note">{t('model.asphereHelp')} </p></>:<JsonFold label={t('json.opticalModel', { id })} value={m.model} resetKey={`${configurationId}:${selected}:${id}`} />}</div>
    })}
    <h3>{t('model.settingsTitle', { configuration: configurationId || t('model.baseName') })}</h3>
    {config&&c?.nominal_pose&&<div><strong>{t('model.positionTitle', { id: selected })}</strong>{(['x','y','z'] as const).map((field,i)=><label key={field}>{field}<Scalar key={`${configurationId}-${selected}-${field}-${c.nominal_pose.position_mm[i]}`} value={c.nominal_pose.position_mm[i]} label={t('model.positionLabel', { id: selected, field })} disabled={blocked} apply={value=>edit({kind:'componentPose',instanceId:selected,field,value})}/></label>)}</div>}
    {doc.components?.filter((c:any)=>c.source_model).map((c:any)=><div key={c.instance_id}><strong>{c.instance_id}</strong><button disabled={geometryBlocked} onClick={()=>lifecycle('source',c.instance_id,'duplicate')}>{t('model.createSource')} </button><button disabled={geometryBlocked} onClick={()=>lifecycle('source',c.instance_id,'remove')}>{t('model.removeSource')} </button>{(['wavelength_nm','power_w'] as const).map(field=>c.source_model[field]!=null&&<label key={field}>{field}<Scalar key={`${configurationId}-${c.instance_id}-${field}-${c.source_model[field]}`} label={`${c.instance_id} ${field}`} value={c.source_model[field]} disabled={blocked||!!c.source_model.spectral_lines?.length} apply={value=>edit({kind:'source',instanceId:c.instance_id,field,value})}/></label>)}</div>)}
    {doc.observations?.map((o:any)=><div key={o.observation_id}><button disabled={geometryBlocked} onClick={()=>lifecycle('observation',o.observation_id,'duplicate')}>{t('model.createObservation')} </button><button disabled={geometryBlocked} onClick={()=>lifecycle('observation',o.observation_id,'remove')}>{t('model.removeObservation')} </button><strong>{o.observation_id} {o.component_id?t('model.attached'):t('model.frame')}</strong>{(['x','y','z'] as const).map((field,i)=><label key={field}>{field} mm<Scalar key={`${configurationId}-${o.observation_id}-${field}-${JSON.stringify(o)}`} label={`${o.observation_id} ${field}`} value={o.pose?.position_mm?.[i]} disabled={blocked||!o.pose} apply={value=>edit({kind:'observation',observationId:o.observation_id,field,value})}/></label>)}{(['half_width_mm','half_height_mm','radius_mm'] as const).map(field=>o.aperture?.[field]!=null&&<label key={field}>{field}<Scalar key={`${configurationId}-${o.observation_id}-${field}-${JSON.stringify(o)}`} label={`${o.observation_id} ${field}`} value={o.aperture[field]} disabled={geometryBlocked} apply={value=>edit({kind:'observation',observationId:o.observation_id,field,value})}/></label>)}</div>)}
    {doc.system_aperture?<div><strong>{doc.system_aperture.kind}</strong>{(['value','entrance_pupil_z_mm','primary_wavelength_nm'] as const).map(field=>doc.system_aperture[field]!=null&&<label key={field}>{field}<Scalar key={`${configurationId}-${field}-${doc.system_aperture[field]}`} label={t('model.apertureLabel', { field })} value={doc.system_aperture[field]} disabled={blocked} apply={value=>edit({kind:'aperture',field,value})}/></label>)}</div>:<p>{t('model.noAperture')} </p>}
  </section>
}
function Scalar({value,label,disabled,apply}:{value:any;label:string;disabled:boolean;apply:(v:string)=>Promise<void>}) {
 const { t } = useI18n()

  const [draft,setDraft]=useState(String(value??''))
  return <span><input style={{width:'125px'}} aria-label={label} value={draft} disabled={disabled} onChange={e=>setDraft(e.target.value)}/><button disabled={disabled||draft===String(value??'')||!draft} onClick={()=>void apply(draft)}>{t('action.apply')} </button></span>
}
