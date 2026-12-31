import { expect, it } from 'vitest'
import { scientificJson, validateAnalysis } from './science'
const taskId = '12345678-1234-1234-1234-123456789abc'
it('preserves null and independent validity axes', () => {
 expect(scientificJson('{"value":null,"physical":"BOUNDED","model":"OUT_OF_SCOPE","numerical":"UNCHECKED"}')).toEqual({value:null,physical:'BOUNDED',model:'OUT_OF_SCOPE',numerical:'UNCHECKED'})
 expect(()=>scientificJson('{"value":1e999}')).toThrow('Non-finite')
 expect(()=>scientificJson('['.repeat(50)+'0'+']'.repeat(50))).toThrow('structural')
})
it('accepts only registered bounded analysis options, never renderer paths', () => {
 expect(validateAnalysis({taskId,kind:'wavefront',monitor:'output',path:'SRC#0'}).path).toBe('SRC#0')
 for(const r of [{taskId,kind:'rays',run_dir:'C:/other'},{taskId,kind:'power-budget',samples:20},{taskId,kind:'sensor-imaging',monitor:'output',samples:1000},{taskId,kind:'wavefront'},{taskId,kind:'rays',crossing:NaN}]) expect(()=>validateAnalysis(r)).toThrow()
})
