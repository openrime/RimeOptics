import { it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Engine } from './engine'
import { ProjectStore } from './project-store'
import { Workspace } from './workspace'
const cwd=process.cwd(), available=existsSync(join(cwd,'.runtime/venv/Scripts/python.exe'))
it.skipIf(!available).concurrent('installed Engine validates radius, shared choice, exact byte undo/redo and rejects invalid edits',async()=>{
  const root=join(cwd,'.thinkrail/context/_model-editor-tests',String(Date.now())); await mkdir(root,{recursive:true})
  const path=join(root,'imaging.json'), original=await readFile(join(cwd,'resources/examples/sensor-imaging.json'))
  await writeFile(path,original)
  const store=new ProjectStore(), workspace=new Workspace(store,new Engine(process.execPath,root,true,cwd)); await store.load(path)
  const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
  const intent={kind:'surface',instanceId:'DOUBLET',modelId:'doublet-L1',surfaceId:'S1',field:'radius_mm',value:'9.9',scope:'all'}
  await workspace.editModel(intent)
  const changed=await readFile(path); expect(hash(changed)).not.toBe(hash(original))
  expect(JSON.parse(store.snapshot().text).optical_models[2].model.surfaces[0].radius_mm).toBe('9.9')
  await store.travel('undo'); expect(hash(await readFile(path))).toBe(hash(original))
  await store.travel('redo'); expect(await readFile(path)).toEqual(changed)
  await expect(workspace.editModel({...intent,value:'-1',field:'clear_radius_mm'})).rejects.toThrow()
  expect(await readFile(path)).toEqual(changed)
  await expect(workspace.editModel({...intent,scope:undefined})).rejects.toThrow('Choose')
  await expect(workspace.editModel({...intent,scope:'instance'})).rejects.toThrow('directly attached')
  await workspace.editModel({kind:'source',instanceId:'SRC',field:'power_w',value:'0.002'})
  await workspace.editModel({kind:'observation',observationId:'sensor',field:'z',value:'35.8'})
  // Directly attached native surface model supports an isolated instance copy.
  await store.travel('undo'); await store.travel('undo'); await store.travel('undo')
  const direct=JSON.parse(original.toString()); direct.components[1].optical_model_id='doublet-L1'
  direct.components.push({...structuredClone(direct.components[1]),instance_id:'SECOND',nominal_pose:{position_mm:[20,0,0],quaternion_wxyz:[1,0,0,0]}})
  await writeFile(path,JSON.stringify(direct)); await store.load(path)
  await workspace.editModel({...intent,scope:'instance'})
  const copied=JSON.parse(store.snapshot().text)
  expect(copied.components[1].optical_model_id).not.toBe('doublet-L1')
  expect(copied.components.at(-1).optical_model_id).toBe('doublet-L1')
  expect(copied.optical_models.find((m:any)=>m.model_id==='doublet-L1').model.surfaces[0].radius_mm).toBe(direct.optical_models[2].model.surfaces[0].radius_mm)
  await writeFile(path,'{"external":true}')
  await expect(store.travel('undo')).rejects.toThrow('changed on disk')
  expect(await readFile(path,'utf8')).toBe('{"external":true}')
  const beam=join(root,'beam.json'); await workspace.create(beam)
  const beamBytes=await readFile(beam)
  await workspace.editModel({kind:'catalog',instanceId:'L1'})
  const detached=JSON.parse(store.snapshot().text).components.find((c:any)=>c.instance_id==='L1')
  expect(detached.product).toBeUndefined(); expect(detached.optical_model_id).toMatch(/^catalog-/)
  await store.travel('undo'); expect(await readFile(beam)).toEqual(beamBytes)
  const apertureDoc=JSON.parse(original.toString()); apertureDoc.system_aperture={kind:'ENTRANCE_PUPIL_DIAMETER',value:7,object_conjugate:'INFINITE',entrance_pupil_z_mm:0,primary_wavelength_nm:587.56}
  await writeFile(path,JSON.stringify(apertureDoc));await store.load(path)
  await workspace.editModel({kind:'aperture',field:'value',value:'6.8'})
  expect(JSON.parse(store.snapshot().text).system_aperture.value).toBe(6.8)
  await workspace.editModel({kind:'observation',observationId:'sensor',field:'half_width_mm',value:'5.5'})
  expect(JSON.parse(store.snapshot().text).observations[0].aperture.half_width_mm).toBe(5.5)
},180000)
it.skipIf(!available).concurrent('configuration overlays use real registered stable-address ops and preserve base and other states',async()=>{
  const root=join(cwd,'.thinkrail/context/_model-editor-tests',String(Date.now())+'-config'); await mkdir(root,{recursive:true})
  const path=join(root,'project.json'), doc=JSON.parse(await readFile(join(cwd,'resources/examples/sensor-imaging.json'),'utf8'))
  doc.configurations=[{configuration_id:'a',component_poses:[],observation_poses:[],source_models:[]},{configuration_id:'b',component_poses:[],observation_poses:[],source_models:[]}]
  await writeFile(path,JSON.stringify(doc)); const original=await readFile(path)
  const store=new ProjectStore(), workspace=new Workspace(store,new Engine(process.execPath,root,true,cwd));await store.load(path)
  for(const intent of [{kind:'source',instanceId:'SRC',field:'power_w',value:'0.002'},{kind:'observation',observationId:'sensor',field:'z',value:'35.8'},{kind:'componentPose',instanceId:'DOUBLET',field:'x',value:'0.1'}]) await workspace.editModel({...intent,configurationId:'a'})
  const after=JSON.parse(store.snapshot().text)
  expect(after.components).toEqual(doc.components);expect(after.observations).toEqual(doc.observations);expect(after.optical_models).toEqual(doc.optical_models);expect(after.configurations[1]).toEqual(doc.configurations[1])
  expect(after.configurations[0].source_models[0].source_model.power_w).toBe(0.002)
  await expect(workspace.editModel({kind:'surface',instanceId:'DOUBLET',modelId:'doublet-L1',surfaceId:'S1',field:'radius_mm',value:'10',scope:'all',configurationId:'a'})).rejects.toThrow('configuration')
  await store.travel('undo');await store.travel('undo');await store.travel('undo');expect(await readFile(path)).toEqual(original)
},180000)
it.skipIf(!available).concurrent('Engine validates aspheres, structural insertion/deletion, and entity lifecycle or preserves original on refusal',async()=>{
  const root=join(cwd,'.thinkrail/context/_model-editor-tests',String(Date.now())+'-structure');await mkdir(root,{recursive:true})
  const path=join(root,'project.json');await writeFile(path,await readFile(join(cwd,'resources/examples/sensor-imaging.json')))
  const store=new ProjectStore(),workspace=new Workspace(store,new Engine(process.execPath,root,true,cwd));await store.load(path)
  const target={instanceId:'DOUBLET',modelId:'doublet-L1',surfaceId:'S1',scope:'all'}
  await workspace.editModel({kind:'asphere',...target,coefficients:['0.000000001']})
  expect(JSON.parse(store.snapshot().text).optical_models[2].model.surfaces[0].aspheric_coefficients).toEqual(['0.000000001'])
  await store.travel('undo')
  await workspace.editModel({kind:'surface',...target,field:'radius_mm',value:'1000'})
  await workspace.editModel({kind:'surfaceStructure',...target,action:'insertAfter'})
  const surfaces=JSON.parse(store.snapshot().text).optical_models[2].model.surfaces;expect(surfaces).toHaveLength(4)
  await workspace.editModel({kind:'surfaceStructure',...target,surfaceId:surfaces[1].surface_id,action:'delete'})
  for(const entity of ['source','observation']) {
    const id=entity==='source'?'SRC':'sensor',newId=entity==='source'?'ZZSRC':'zzsensor'
    await workspace.editModel({kind:'lifecycle',entity,id,newId,action:'duplicate'})
    await workspace.editModel({kind:'lifecycle',entity,id:newId,newId,action:'remove'})
  }
  const before=await readFile(path),doc=JSON.parse(before.toString());doc.unknown_extension={precise:'1.00000000000000000001'};await writeFile(path,JSON.stringify(doc));await store.load(path)
  const unknown=await readFile(path);await expect(workspace.editModel({kind:'asphere',...target,coefficients:['0']})).rejects.toThrow();expect(await readFile(path)).toEqual(unknown)
},240000)
