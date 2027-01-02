import { randomUUID } from 'node:crypto'
import { assertEquivalent, lossless, sorted } from './native-edit'
import { reachableModels, surfaceFields, type ModelEdit } from '../shared/model-editor'
const ids: Record<string, string> = { components: 'instance_id', observations: 'observation_id', optical_models: 'model_id', surfaces: 'surface_id', configurations: 'configuration_id' }
function unique(list: any[], key: string, id: string): any {
  const found = (list ?? []).filter(v => v[key] === id)
  if (found.length !== 1) throw new Error('Native identity is missing or ambiguous.')
  return found[0]
}
function identifier(id: unknown): asserts id is string { if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(id)) throw new Error('Unsupported stable identity.') }
function number(text: unknown, decimal: boolean): string | number {
  if (typeof text !== 'string' || text.length > 120 || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d{1,3})?$/.test(text) || !Number.isFinite(Number(text)) || Math.abs(Number(text)) > 1e12) throw new Error('Enter a finite decimal (maximum magnitude 1e12).')
  if (decimal) return text
  const n = Number(text); assertEquivalent(text, JSON.stringify(n)); return n
}
export interface EditPlan { ops: any[]; inverse: any[]; expected: any }
export function planModelEdit(text: string, input: unknown, catalog?: any): EditPlan {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid model intent.')
  const v = input as ModelEdit, doc = JSON.parse(text), expected = lossless(text)
  if(v.configurationId !== undefined) return planConfigurationEdit(text,v)
  if (doc.configurations?.length) throw new Error('Configurations exist. Select a configuration explicitly; base edits are blocked.')
  const allowed: Record<string, string[]> = {
    asphere: ['kind','instanceId','modelId','surfaceId','coefficients','scope'], surfaceStructure: ['kind','instanceId','modelId','surfaceId','action','scope'], lifecycle: ['kind','entity','id','action','newId'], componentPose: ['kind','instanceId','field','value'],
    surface: ['kind','instanceId','modelId','surfaceId','field','value','scope'], medium: ['kind','instanceId','modelId','gap','materialId','scope'],
    source: ['kind','instanceId','field','value'], observation: ['kind','observationId','field','value'], aperture: ['kind','field','value'], catalog: ['kind','instanceId']
  }
  if (!allowed[v.kind]) {
    throw new Error(`Invalid model intent fields. Unsupported kind "${String(v.kind)}"; expected one of: ${Object.keys(allowed).join(', ')}.`)
  }
  const expectedKeys = [...allowed[v.kind]].sort()
  const actualKeys = Object.keys(v).sort()
  if (actualKeys.join() !== expectedKeys.join()) {
    const missing = expectedKeys.filter(k => !actualKeys.includes(k))
    const extra = actualKeys.filter(k => !expectedKeys.includes(k))
    const parts = [`Expected [${allowed[v.kind].join(', ')}] for kind "${v.kind}"`]
    if (missing.length > 0) parts.push(`missing [${missing.join(', ')}]`)
    if (extra.length > 0) parts.push(`unexpected [${extra.join(', ')}]`)
    throw new Error(`Invalid model intent fields. ${parts.join('; ')}.`)
  }
  const ops: any[] = [], inverse: any[] = []
  const set = (address: string, value: any) => {
    const parts = address.split('/'); let obj = expected
    for (let i=0;i<parts.length-1;i++) obj = Array.isArray(obj) ? (ids[parts[i-1]] ? unique(obj, ids[parts[i-1]], parts[i]) : obj[Number(parts[i])]) : obj[parts[i]]
    const key = parts.at(-1)!, old = obj[key]
    // Inverse values come from original JSON, not the comparison representation.
    let raw = doc
    for (let i=0;i<parts.length;i++) raw = Array.isArray(raw) ? (ids[parts[i-1]] ? unique(raw, ids[parts[i-1]], parts[i]) : raw[Number(parts[i])]) : raw?.[parts[i]]
    ops.push({ op: 'set_value', address, value }); inverse.unshift({ op: 'set_value', address, value: raw ?? null })
    obj[key] = lossless(JSON.stringify(value))
    if (old === undefined && value === null) delete obj[key]
  }
  if (v.kind === 'componentPose') {
    identifier(v.instanceId); const axis=['x','y','z'].indexOf(v.field)
    if(axis<0) throw new Error('Unsupported pose axis.')
    unique(doc.components,'instance_id',v.instanceId)
    set(`components/${v.instanceId}/nominal_pose/position_mm/${axis}`,number(v.value,false))
  } else if (v.kind === 'lifecycle') {
    identifier(v.id); identifier(v.newId)
    if(!['source','observation'].includes(v.entity)||!['duplicate','remove'].includes(v.action)) throw new Error('Unsupported lifecycle operation.')
    const list=v.entity==='source'?'components':'observations', key=ids[list], item=unique(doc[list],key,v.id)
    if(v.entity==='source'&&!item.source_model) throw new Error('Only source components can be managed here.')
    if(v.action==='duplicate') {
      if(doc[list].some((x:any)=>x[key]===v.newId)) throw new Error('Identity already exists.')
      const copy={...structuredClone(item),[key]:v.newId}
      if(v.entity==='observation'&&copy.aperture&&!Object.hasOwn(copy.aperture,'center_offset_mm')) copy.aperture.center_offset_mm=[0,0]
      ops.push(v.entity==='source'?{op:'add_component',component:copy}:{op:'add_observation',observation:copy})
      inverse.push(v.entity==='source'?{op:'remove_component',instance_id:v.newId}:{op:'remove_observation',observation_id:v.newId})
      expected[list].push(lossless(JSON.stringify(copy)))
    } else {
      ops.push(v.entity==='source'?{op:'remove_component',instance_id:v.id}:{op:'remove_observation',observation_id:v.id})
      inverse.push(v.entity==='source'?{op:'add_component',component:item}:{op:'add_observation',observation:item})
      expected[list]=expected[list].filter((x:any)=>x[key]!==v.id)
    }
  } else if(v.kind==='asphere'||v.kind==='surfaceStructure') {
    identifier(v.instanceId); identifier(v.modelId); identifier(v.surfaceId)
    const c=unique(doc.components,'instance_id',v.instanceId), entry=unique(doc.optical_models,'model_id',v.modelId)
    if(!reachableModels(doc,c.optical_model_id).includes(v.modelId)||entry.model.model_kind!=='SURFACE_SEQUENCE'||v.scope!=='all') throw new Error('Select a SURFACE_SEQUENCE and explicit edit-all scope.')
    unique(entry.model.surfaces,'surface_id',v.surfaceId)
    if(v.kind==='asphere') {
      if(!Array.isArray(v.coefficients)||v.coefficients.length<1||v.coefficients.length>8) throw new Error('Supply one to eight coefficients: A4, A6, ... A18.')
      set(`optical_models/${v.modelId}/model/surfaces/${v.surfaceId}/aspheric_coefficients`,v.coefficients.map(n=>number(n,true)))
    } else {
      const surfaces=structuredClone(entry.model.surfaces), media=[...entry.model.media], index=surfaces.findIndex((s:any)=>s.surface_id===v.surfaceId)
      if(v.action==='insertAfter') {
        if(index>=surfaces.length-1||surfaces.length>=16) throw new Error('Insert requires a following gap and fewer than 16 surfaces.')
        const z=(Number(surfaces[index].vertex_z_mm)+Number(surfaces[index+1].vertex_z_mm))/2
        if(!(z>Number(surfaces[index].vertex_z_mm)&&z<Number(surfaces[index+1].vertex_z_mm))) throw new Error('No finite insertion interval.')
        const id=Array.from({length:99},(_,i)=>`S${i+1}`).find(id=>!surfaces.some((s:any)=>s.surface_id===id))
        const plane={surface_id:id,vertex_z_mm:String(z),clear_radius_mm:surfaces[index].clear_radius_mm,traced:surfaces[index].traced,status:surfaces[index].status}
        if(!plane.clear_radius_mm) throw new Error('Insertion requires a circular clear aperture.')
        surfaces.splice(index+1,0,plane); media.splice(index,0,media[index])
      } else if(v.action==='delete') {
        if(surfaces.length<=1) throw new Error('Cannot delete the only surface.')
        if(index>0&&index<surfaces.length-1&&media[index-1]!==media[index]) throw new Error('Delete would merge unlike media; edit media explicitly first.')
        surfaces.splice(index,1); media.splice(index===0?0:index-1,1)
      } else throw new Error('Unsupported structural operation.')
      // Engine requires contiguous S1..Sn labels. Refuse any external surface-id
      // references rather than silently retargeting a port/annotation/coating binding.
      const outside=structuredClone(doc);unique(outside.optical_models,'model_id',v.modelId).model.surfaces=[]
      const oldIds=new Set(entry.model.surfaces.map((s:any)=>s.surface_id))
      const referenced=(x:any):boolean=>typeof x==='string'?oldIds.has(x):!!x&&typeof x==='object'&&Object.values(x).some(referenced)
      // Other models' own surface labels are independent, not cross references.
      for(const m of outside.optical_models??[]) if(m.model?.surfaces) m.model.surfaces=[]
      if(referenced(outside))throw new Error('Surface identities are referenced outside their profile; structural relabelling refused.')
      surfaces.forEach((s:any,i:number)=>s.surface_id=`S${i+1}`)
      set(`optical_models/${v.modelId}/model/surfaces`,surfaces); set(`optical_models/${v.modelId}/model/media`,media)
    }
  } else if (v.kind === 'surface' || v.kind === 'medium') {
    identifier(v.instanceId); identifier(v.modelId)
    const component = unique(doc.components, 'instance_id', v.instanceId)
    if (!reachableModels(doc, component.optical_model_id).includes(v.modelId)) throw new Error('Model is not used by selected component.')
    const entry = unique(doc.optical_models, 'model_id', v.modelId)
    if (entry.model.model_kind !== 'SURFACE_SEQUENCE') throw new Error('Only SURFACE_SEQUENCE geometry is editable.')
    if (!['all','instance'].includes(v.scope)) throw new Error('Choose edit-all or copy-for-instance explicitly.')
    if (v.scope === 'instance') {
      // A compound needs a complete graph copy, never an accidental shared-child edit.
      if (component.optical_model_id !== v.modelId || entry.model.members) throw new Error('Copy-for-instance currently requires a directly attached SURFACE_SEQUENCE. Compound child: choose explicit edit-all or keep read-only.')
      const newId = `copy-${randomUUID()}`
      const copy = { ...structuredClone(entry), model_id: newId }
      ops.push({ op:'add_optical_model', optical_model:copy }, { op:'set_component_model', instance_id:v.instanceId, optical_model_id:newId })
      // The native op preserves custom_part. Reject any unexpected normalization below.
      expected.optical_models.push(lossless(JSON.stringify(copy)))
      unique(expected.components,'instance_id',v.instanceId).optical_model_id = newId
      inverse.push({op:'set_component_model',instance_id:v.instanceId,optical_model_id:v.modelId},{op:'remove_optical_model',model_id:newId})
      // New copy's leaf is edited as part of its add op; inverse only removes the copy.
      if (v.kind==='surface') { identifier(v.surfaceId); if (!surfaceFields.includes(v.field)) throw new Error('Unsupported surface field.'); const surface=unique(copy.model.surfaces,'surface_id',v.surfaceId); surface[v.field]=number(v.value,true) }
      else { validateMedium(doc,copy,v); copy.model.media[v.gap]=v.materialId }
      expected.optical_models[expected.optical_models.length-1]=lossless(JSON.stringify(copy))
    } else if (v.kind === 'surface') {
      identifier(v.surfaceId); if (!surfaceFields.includes(v.field)) throw new Error('Unsupported surface field.')
      unique(entry.model.surfaces,'surface_id',v.surfaceId)
      set(`optical_models/${v.modelId}/model/surfaces/${v.surfaceId}/${v.field}`,number(v.value,true))
    } else { validateMedium(doc,entry,v); set(`optical_models/${v.modelId}/model/media/${v.gap}`,v.materialId) }
  } else if (v.kind === 'source') {
    identifier(v.instanceId); const c = unique(doc.components,'instance_id',v.instanceId)
    if (!['wavelength_nm','power_w'].includes(v.field) || !c.source_model || c.source_model.spectral_lines?.length || c.source_model[v.field] === undefined) throw new Error('Only existing single-line source wavelength and power are editable.')
    set(`components/${v.instanceId}/source_model/${v.field}`,number(v.value,false))
  } else if (v.kind === 'observation') {
    identifier(v.observationId); const o = unique(doc.observations,'observation_id',v.observationId)
    const axis = ['x','y','z'].indexOf(v.field)
    if (axis>=0) { if (!o.pose?.position_mm) throw new Error('Observation pose unavailable.'); set(`observations/${v.observationId}/pose/position_mm/${axis}`,number(v.value,false)) }
    else { if (!['half_width_mm','half_height_mm','radius_mm'].includes(v.field) || o.aperture?.[v.field] === undefined) throw new Error('Unsupported observation aperture field.'); set(`observations/${v.observationId}/aperture/${v.field}`,number(v.value,false)) }
  } else if (v.kind === 'aperture') {
    const allowedApertureFields = ['value', 'entrance_pupil_z_mm', 'primary_wavelength_nm']
    const sysAp = doc.system_aperture
    if (!sysAp || typeof sysAp !== 'object') {
      throw new Error('Only existing system aperture scalar fields are editable. Project has no system_aperture declaration (add system_aperture via apply_native_project_design, or edit an APERTURE_STOP component instead).')
    }
    if (!allowedApertureFields.includes(v.field) || sysAp[v.field] == null) {
      const present = allowedApertureFields.filter(k => sysAp[k] != null)
      throw new Error(`Only existing system aperture scalar fields are editable. Field '${v.field}' is absent or unsupported (editable declared fields: ${present.length ? present.join(', ') : 'none'}; add new fields via apply_native_project_design).`)
    }
    set(`system_aperture/${v.field}`,number(v.value,false))
  } else {
    identifier(v.instanceId); const c=unique(doc.components,'instance_id',v.instanceId)
    if (!c.product || c.optical_model_id || !catalog?.optical_model) throw new Error('Catalog model conversion unavailable.')
    const model=catalog.optical_model
    if (doc.optical_models?.some((m:any)=>m.model_id===model.model_id)) throw new Error('Catalog copy identity already exists.')
    ops.push({op:'add_optical_model',optical_model:model,model_materials:catalog.model_materials??[],model_coatings:catalog.model_coatings??[]},{op:'set_component_model',instance_id:v.instanceId,optical_model_id:model.model_id})
    expected.optical_models ??=[]; expected.optical_models.push(lossless(JSON.stringify(model)))
    for(const key of ['model_materials','model_coatings']) for(const item of catalog[key]??[]) { expected[key]??=[]; const id=key==='model_materials'?'material_id':'coating_id'; if(!expected[key].some((m:any)=>m[id]===item[id])) expected[key].push(lossless(JSON.stringify(item))) }
    const ec=unique(expected.components,'instance_id',v.instanceId); delete ec.product; ec.optical_model_id=model.model_id; ec.custom_part={custom_part_key:`own-${v.instanceId}`,description:model.model_id}
    inverse.push({op:'set_value',address:`components/${v.instanceId}`,value:c},{op:'remove_optical_model',model_id:model.model_id})
  }
  return { ops, inverse, expected }
}
function validateMedium(doc:any, entry:any, v:Extract<ModelEdit,{kind:'medium'}>) {
  if (!Number.isInteger(v.gap)||v.gap<0||v.gap>=entry.model.media.length||!(v.materialId==='AIR'||doc.model_materials?.some((m:any)=>m.material_id===v.materialId))) {
    const declared = (doc.model_materials ?? []).map((m:any) => m?.material_id).filter(Boolean)
    throw new Error(`Select an existing material and gap (valid gaps: 0..${Math.max(0, entry.model.media.length - 1)}; declared materials: AIR${declared.length ? `, ${declared.join(', ')}` : ''}).`)
  }
}
// Engine 0.19 emits this optional default on every update. Remove only a
// newly injected zero center offset; preserve original omission without JS reserialization.
export function preserveNativeOmissions(before:string, after:string):string {
  const original=JSON.parse(before), updated=JSON.parse(after)
  const omitted=new Set((original.observations??[]).filter((o:any)=>o.aperture && !Object.hasOwn(o.aperture,'center_offset_mm')).map((o:any)=>o.observation_id))
  // Token-local replacement, restricted to the exact engine pretty-print sequence.
  for(const o of updated.observations??[]) if(omitted.has(o.observation_id) && JSON.stringify(o.aperture?.center_offset_mm)==='[0,0]') {
    const start=after.indexOf(`"observation_id": ${JSON.stringify(o.observation_id)}`)
    const next=after.indexOf('"observation_id":',start+17), end=next<0?after.length:next
    const chunk=after.slice(start,end), cleaned=chunk.replace(/,?\s*"center_offset_mm": \[\s*0(?:\.0)?,\s*0(?:\.0)?\s*\](,?)/,(_match,comma)=>comma?comma:'')
    after=after.slice(0,start)+cleaned+after.slice(end)
  }
  return after
}
export function assertPlannedResult(plan:EditPlan, after:string) {
  if(JSON.stringify(sorted(plan.expected))!==JSON.stringify(sorted(lossless(after)))) throw new Error('Engine changed unrelated content or decimal precision; original retained.')
}

function planConfigurationEdit(text:string, input:ModelEdit):EditPlan {
  const {configurationId,...intent}=input; identifier(configurationId)
  const doc=JSON.parse(text), config=unique(doc.configurations,'configuration_id',configurationId), effective=structuredClone(doc)
  delete effective.configurations
  for(const o of config.source_models??[]) unique(effective.components,'instance_id',o.instance_id).source_model=structuredClone(o.source_model)
  for(const o of config.observation_poses??[]) unique(effective.observations,'observation_id',o.observation_id).pose=structuredClone(o.pose)
  for(const o of config.component_poses??[]) unique(effective.components,'instance_id',o.instance_id).nominal_pose=structuredClone(o.nominal_pose)
  if(config.system_aperture) effective.system_aperture=structuredClone(config.system_aperture)
  if(!(intent.kind==='source'||intent.kind==='aperture'||intent.kind==='componentPose'||(intent.kind==='observation'&&['x','y','z'].includes(intent.field)))) throw new Error('Engine configuration overlays support source models, component/observation poses and system aperture only; geometry, creation/removal and observation aperture cannot be configuration-local.')
  const leaf=planModelEdit(JSON.stringify(effective),intent), updated=structuredClone(config)
  const replace=(list:string,key:string,id:string,field:string,value:any)=>{
    updated[list]??=[]; const item=updated[list].find((o:any)=>o[key]===id)
    if(item) item[field]=value; else updated[list].push({[key]:id,[field]:value})
    updated[list].sort((a:any,b:any)=>a[key]<b[key]?-1:a[key]>b[key]?1:0)
  }
  const value=leaf.ops[0].value
  if(intent.kind==='source') { const model=structuredClone(unique(effective.components,'instance_id',intent.instanceId).source_model); model[intent.field]=value; replace('source_models','instance_id',intent.instanceId,'source_model',model) }
  else if(intent.kind==='componentPose') { const pose=structuredClone(unique(effective.components,'instance_id',intent.instanceId).nominal_pose); pose.position_mm[['x','y','z'].indexOf(intent.field)]=value; replace('component_poses','instance_id',intent.instanceId,'nominal_pose',pose) }
  else if(intent.kind==='observation') { const pose=structuredClone(unique(effective.observations,'observation_id',intent.observationId).pose); pose.position_mm[['x','y','z'].indexOf(intent.field)]=value; replace('observation_poses','observation_id',intent.observationId,'pose',pose) }
  else if(intent.kind==='aperture') { updated.system_aperture=structuredClone(effective.system_aperture); updated.system_aperture[intent.field]=value }
  const expected=lossless(text), i=doc.configurations.findIndex((c:any)=>c.configuration_id===configurationId)
  expected.configurations[i]=lossless(JSON.stringify(updated))
  return {ops:[{op:'set_value',address:`configurations/${configurationId}`,value:updated}],inverse:[{op:'set_value',address:`configurations/${configurationId}`,value:config}],expected}
}
