import { it,expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { planModelEdit,assertPlannedResult } from './model-editor'
const original=readFileSync('resources/examples/sensor-imaging.json','utf8')
it('strict stable-id allowlist, explicit shared choice and config protection',()=>{
  const v={kind:'surface',instanceId:'DOUBLET',modelId:'doublet-L1',surfaceId:'S1',field:'radius_mm',value:'9.90000000000000000001',scope:'all'}
  const plan=planModelEdit(original,v)
  expect(plan.ops[0].address).toBe('optical_models/doublet-L1/model/surfaces/S1/radius_mm')
  expect(plan.ops[0].value).toBe(v.value)
  expect(()=>planModelEdit(original,{...v,address:'components/SRC'})).toThrow('intent fields')
  expect(()=>planModelEdit(original,{...v,field:'__proto__'})).toThrow('Unsupported')
  expect(()=>planModelEdit(original,{...v,modelId:'polymer-L1'})).toThrow('not used')
  expect(()=>planModelEdit(JSON.stringify({...JSON.parse(original),configurations:[{}]}),v)).toThrow('Configurations')
  expect(()=>assertPlannedResult(plan,original)).toThrow('unrelated')
})
it('float-backed settings refuse non-roundtripping decimal input',()=>{
  expect(()=>planModelEdit(original,{kind:'source',instanceId:'SRC',field:'power_w',value:'0.00100000000000000001'})).toThrow('precision')
})
