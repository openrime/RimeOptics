import { expect, it } from 'vitest'
import { validateSensor, sensorSettings } from './science'
import { defaultSensor } from '../renderer/sensor-view'
import { mtfPaths, quantityText } from '../shared/sensor'
import { analysisSvg } from './science-export'
it('validates multi-field spectrum, frequency grid and explicit convergence budgets',()=>{
 expect(()=>validateSensor(defaultSensor)).not.toThrow()
 for(const change of [
  {frequencies_cyc_per_mm:[20,10]}, {pupil_samples:[65,65]}, {pupil_samples:[1025]},
  {fields:[defaultSensor.fields[0],defaultSensor.fields[0]]}, {spectrum:[{wavelength_nm:NaN,weight:1}]},
  {convergence:{mtf_absolute:0,relative_illumination_absolute:.01}}, {pupil_samples:[65]}, {arbitrary_path:'C:/data'}
 ]) expect(()=>validateSensor({...defaultSensor,...change})).toThrow()
 const settings=sensorSettings({taskId:'id',kind:'sensor-imaging',monitor:'sensor',sensor:defaultSensor})
 expect(settings.spectrum).toHaveLength(3);expect(settings.fields).toHaveLength(3)
})
it('never plots raw density readings as certified MTF or joins across missing values; escapes SVG metadata',()=>{
 const data={positions:[{sensor_shift_mm:0,fields:[{field_id:'<script>&',mtf:[
  {frequency_cyc_per_mm:10,meridional:{value:.7,numerical:{converged:true}},sagittal:{status:'UNAVAILABLE',cause:'NUMERICAL',reason:'CONVERGENCE_NOT_CHECKED',numerical:{values:[.8]}}},
  {frequency_cyc_per_mm:20,meridional:{value:null},sagittal:{value:null}},
  {frequency_cyc_per_mm:30,meridional:{value:.3},sagittal:{value:.4}}
 ]}]}]}
 const series=mtfPaths(data)
 expect(series[0].path[1]).toBeNull();expect(series[1].path[0]).toBeNull()
 expect(quantityText(data.positions[0].fields[0].mtf[0].sagittal)).toContain('not checked')
 const svg=analysisSvg({request:{kind:'sensor-imaging'},data})
 expect(svg).toContain('&lt;script&gt;&amp;');expect(svg).not.toContain('<script>')
 expect(svg).not.toMatch(/M50[^<]* L/)
})
it('SVG marks every single-frequency or isolated available sample without bridging gaps',()=>{
 const render=(mtf:any[])=>analysisSvg({request:{kind:'sensor-imaging'},data:{positions:[{sensor_shift_mm:0,fields:[{field_id:'axis',mtf}]}]}})
 const sample=(frequency_cyc_per_mm:number,value:number|null)=>({frequency_cyc_per_mm,meridional:{value},sagittal:{value}})
 expect(render([sample(20,.7)]).match(/<circle /g)).toHaveLength(2)
 const isolated=render([sample(10,.9),sample(20,null),sample(30,.4)])
 expect(isolated.match(/<circle /g)).toHaveLength(4)
 expect(isolated).not.toMatch(/ L/)
 expect(render([sample(10,.9),sample(20,.7)]).match(/ L/g)).toHaveLength(2)
})
