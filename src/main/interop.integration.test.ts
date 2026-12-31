import { it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { Engine } from './engine'
import { Interop } from './interop'
import { validateInterop } from '../shared/interop'
import { readNotices, sha256 } from './resource-notices'
import { ProjectStore } from './project-store'
import { exportPortable, validatePortable } from './portable-project'
it('refuses renderer paths, commands, unknown keys and invalid IDs',()=>{
 for(const v of [
  {kind:'import',path:'x'},
  {kind:'case',id:'../evil'},
  {kind:'export',format:'cmd',configuration:null},
  {kind:'search',filters:['--index evil'],where:[]},
  {kind:'search',filters:[],where:[],evil:true},
  {kind:'search',filters:[],where:[],ranges:[{fact:'evil.fact',min:1}]},
  {kind:'search',filters:[],where:[],ranges:[{fact:'first_order.effective_focal_length_mm',min:50,max:10}]},
  {kind:'copy',token:'x'},
  {kind:'saveNative',token:'x'},
  {kind:'discover',command:'evil'}
 ])expect(()=>validateInterop(v)).toThrow()
})
const runtimeCwd=existsSync(resolve('.runtime/venv/Scripts/python.exe'))?process.cwd():existsSync(resolve('../../.runtime/venv/Scripts/python.exe'))?resolve('../..'):process.cwd()
const available=existsSync(join(runtimeCwd,'.runtime/venv/Scripts/python.exe'))
it.skipIf(!available)('installed wheel index, keyword/range/shorthand search, exact handoff, case copy, notices SaveAs/portable and audited ZMX roundtrip/refusal',async()=>{
 const engine=new Engine(process.execPath,process.cwd(),true,runtimeCwd),interop=new Interop(engine)
 const root=resolve('.thinkrail/context/_interop-validation',String(Date.now()));await mkdir(root,{recursive:true})
 await engine.doctor()
 const discovery=await interop.discover();expect(discovery.info.ok).toBe(true);expect(discovery.cases.cases.length).toBeGreaterThan(0)
 const search=await interop.search({kind:'search',filters:['design_type=camera_lens'],where:['first_order.effective_focal_length_mm gte 10']})
 expect(search.ok).toBe(true);expect(search.result.candidates.length).toBeGreaterThan(0)
 // Natural keyword search + numeric range + target focal length + shorthand <= operator + default UNCONFIRMED exclusion
 const keywordSearch=await interop.search({
  kind:'search',
  filters:[],
  where:['f_number <= 3.5'],
  query:'Sonnar',
  ranges:[{fact:'first_order.effective_focal_length_mm',min:50,max:110}],
  targetEfl:{value:85,tolerance:15},
  sort:'efl_asc',
  includeUnconfirmed:false
 })
 expect(keywordSearch.ok).toBe(true)
 expect(keywordSearch.result.candidates.length).toBeGreaterThan(0)
 expect(keywordSearch.result.candidates.every((c:any)=>c.outcome==='MATCH'&&/sonnar/i.test(c.title))).toBe(true)
 // Bilingual Chinese keyword search (鱼眼 -> fisheye)
 const zhSearch=await interop.search({kind:'search',filters:[],where:[],query:'鱼眼'})
 expect(zhSearch.ok).toBe(true);expect(zhSearch.result.candidates.some((c:any)=>/fisheye/i.test(c.title))).toBe(true)
 // Sparse field without includeUnconfirmed returns only real MATCHes, never false-positive UNCONFIRMED lenses
 const sparseStrict=await interop.search({kind:'search',filters:['design_type=camera_lens'],where:['field.half_field_deg >= 30'],includeUnconfirmed:false})
 expect(sparseStrict.ok).toBe(true)
 expect(sparseStrict.result.candidates.every((c:any)=>c.outcome==='MATCH')).toBe(true)
 const candidate=search.result.candidates[0],preview=await interop.lens(candidate.record_id,candidate.configuration_id)
 expect(preview.kind).toBe('lens');expect(sha256(Buffer.from(preview.native))).toBe(preview.sha256)
 const target=join(root,'lens.json')
 const conflict=join(root,'preexisting.json'),sidecar=`${conflict}.notices.json`,projectBytes=Buffer.from('keep-project'),sidecarBytes=Buffer.from('keep-sidecar')
 await writeFile(conflict,projectBytes)
 await expect(interop.saveNative(preview.token,conflict)).rejects.toThrow('new destinations')
 expect(await readFile(conflict)).toEqual(projectBytes);await expect(readFile(sidecar)).rejects.toMatchObject({code:'ENOENT'})
 const noticesConflict=join(root,'preexisting-notices.json'),noticesPath=`${noticesConflict}.notices.json`,noticesBytes=Buffer.from('keep-sidecar')
 await writeFile(noticesPath,noticesBytes)
 await expect(interop.saveNative(preview.token,noticesConflict)).rejects.toThrow('new destinations')
 await expect(readFile(noticesConflict)).rejects.toMatchObject({code:'ENOENT'});expect(await readFile(noticesPath)).toEqual(noticesBytes)
 await interop.publish(preview.token,target)
 expect(sha256(await readFile(target))).toBe(preview.sha256)
 const notices=await readNotices(target);expect(notices?.toString()).toContain('attribution')
 await expect(interop.publish(preview.token,target)).rejects.toThrow()
 const store=new ProjectStore();await store.load(target);const copy=join(root,'copy.json');await store.save(copy)
 expect(await readNotices(copy)).toEqual(notices)
 const savedCopy=join(root,'saved-copy.json');await interop.saveNative(preview.token,savedCopy)
 expect(sha256(await readFile(savedCopy))).toBe(preview.sha256)
 const savedNotices=await readNotices(savedCopy)
 expect(savedNotices).toBeTruthy()
 expect(JSON.parse(savedNotices!.toString()).payload.originProjectSha256).toBe(preview.sha256)
 const portable=join(root,'portable');await exportPortable(root,store.bytes(),portable,'copy.json');const portableProject=await validatePortable(portable)
 expect(await readNotices(portableProject)).toEqual(notices)
 const casePreview=await interop.case('achromatic-imaging');expect(casePreview.kind).toBe('case');expect(JSON.stringify(casePreview.notices)).toContain('license')
 expect(casePreview.native).toContain('optical_models')
 // Small explicit Z-axis prescription: no invented scientific result, actual reader/writer.
 const source=join(root,'simple.zmx')
 await writeFile(source,'VERS 190513 80 123457 L123457\nNAME Simple model glass\nUNIT MM\nENPD 10\nFTYP 0 0 1 1 0 0 0 0\nXFLN 0\nYFLN 0\nWAVM 1 0.58756 1\nSURF 0\n TYPE STANDARD\n CURV 0\n DISZ INFINITY\nSURF 1\n STOP\n TYPE STANDARD\n CURV 0.02\n DISZ 4\n DIAM 5\n GLAS N-BK7 0 0 1.5168 64.17\nSURF 2\n TYPE STANDARD\n CURV -0.02\n DISZ 50\n DIAM 5\nSURF 3\n TYPE STANDARD\n CURV 0\n DISZ 0\n DIAM 10\n')
 const imported=await interop.importPrescription(source)
 expect(imported.kind).toBe('import');expect((imported.details as any).audit.reader).toBeTruthy()
 const importedPath=join(root,'imported.json');await interop.publish(imported.token,importedPath)
 const exported=await interop.exportProject(importedPath,await readFile(importedPath),join(root,'zmx'),'zmx',null)
 expect(exported.loss.written).toBe(true);expect(exported.files).toContain('loss-log.json');expect(exported.files).toContain('surface-table.json');expect(exported.files).toContain('origin.notices.json')
 const roundtrip=await interop.importPrescription(join(root,'zmx/system.zmx'));expect((roundtrip.details as any).audit.reader).toBeTruthy()
 await writeFile(join(root,'unknown.zmx'),(await readFile(source,'utf8')).replace('N-BK7 0 0 1.5168 64.17','THIS_GLASS_DOES_NOT_EXIST 0 0'))
 await expect(interop.importPrescription(join(root,'unknown.zmx'))).rejects.toThrow()
 const casePath=join(root,'case.json');await interop.publish(casePreview.token,casePath)
 const refused=await interop.exportProject(casePath,await readFile(casePath),join(root,'refused'),'zmx',null)
 expect(refused.loss.status).toBe('REFUSED');expect(refused.files).not.toContain('system.zmx')
 await writeFile(join(root,'evidence.json'),JSON.stringify({search,importAudit:imported.details,roundtripAudit:roundtrip.details,exported,refused},null,2))
},180000)
