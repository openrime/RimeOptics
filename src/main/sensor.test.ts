import { expect, it } from 'vitest'
import { validateSensor, sensorSettings } from './science'
import { buildGrid3x3Fields, defaultSensor } from '../renderer/sensor-view'
import { chromaticSeries, distortionSeries, gridDistortionMesh, mtfPaths, quantityText, relativeIlluminationSeries } from '../shared/sensor'
import { analysisSvg } from './science-export'
it('validates multi-field spectrum, frequency grid and explicit convergence budgets',()=>{
 expect(()=>validateSensor(defaultSensor)).not.toThrow()
 expect(()=>validateSensor({...defaultSensor,fields:buildGrid3x3Fields(5)})).not.toThrow()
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
it('projects distortion curves, 2D grid meshes and relative illumination without coercing missing or ON_AXIS values to zero',()=>{
 const gridCoords=[-2,0,2]
 const fieldsSpec:any[]=[], posFields:any[]=[]
 for(const [ri,v] of gridCoords.entries()) {
  for(const [ci,u] of gridCoords.entries()) {
   const id=u===0&&v===0?'axis':`g_${ri}_${ci}`
   const r=Math.hypot(u,v)
   fieldsSpec.push({field_id:id,angle_deg:r*2,azimuth_deg:r===0?0:Math.atan2(v,u)*180/Math.PI})
   posFields.push({
    field_id:id,
    chief_ray:{status:'MODELED',value:[u*0.98,v*0.98]},
    distortion:{measured_focal_length:r===0
     ? {status:'UNAVAILABLE',reason:'ON_AXIS',cause:'MODEL'}
     : {status:'MODELED',value:-0.02,ideal_mm:[u,v],displacement_mm:[u*0.98,v*0.98]}},
    relative_illumination:r===0
     ? {status:'CERTIFIED',value:1,numerical:{converged:true}}
     : ci===1
      ? {status:'UNAVAILABLE',reason:'CONVERGENCE_NOT_CHECKED',cause:'NUMERICAL',numerical:{values:[0.91]}}
      : {status:'CERTIFIED',value:0.88,numerical:{converged:true}}
   })
  }
 }
 const doc={fields:fieldsSpec,positions:[{sensor_shift_mm:0,fields:posFields}]}
 const dist=distortionSeries(doc)
 expect(dist.length).toBeGreaterThan(1)
 const axisSample=dist[0].points.find(p=>p.fieldId==='axis')!
 expect(axisSample.onAxis).toBe(true)
 expect(axisSample.pct).toBeNull()
 const mesh=gridDistortionMesh(doc,0)
 expect(mesh.samples).toHaveLength(9)
 // 3 columns + 3 rows = 6 connected mesh lines
 expect(mesh.idealLines).toHaveLength(6)
 expect(mesh.actualLines).toHaveLength(6)
 expect(mesh.maxAbsPct).toBeCloseTo(2,6)
 const ri=relativeIlluminationSeries(doc)
 const uncheckedPts=ri.flatMap(s=>s.points).filter(p=>p.quantity?.reason==='CONVERGENCE_NOT_CHECKED')
 expect(uncheckedPts.length).toBeGreaterThan(0)
 expect(uncheckedPts.every(p=>p.pct===null)).toBe(true)
})
it('projects and exports chromatic aberration SVG while preserving unavailable gaps and escaping metadata',()=>{
 const caData={
  schema:'rimeoptics.chromatic_aberration',
  schema_version:'1.0',
  observation_id:'sensor',
  reference_wavelength_nm:587.56,
  wavelengths_nm:[486.13,532,587.56,656.27],
  train_components:['DOUBLET','POLYMER'],
  longitudinal:{
   status:'MODELED',
   axial_span_mm:0.022,
   samples:[
    {wavelength_nm:486.13,status:'MODELED',focus_shift_mm:-0.008,bfl_mm:10.616,efl_mm:19.953,sensor_efl_mm:19.953},
    {wavelength_nm:532,status:'UNAVAILABLE',focus_shift_mm:null,bfl_mm:null,efl_mm:null,sensor_efl_mm:19.97,reason:'OUT_OF_BAND'},
    {wavelength_nm:587.56,status:'MODELED',focus_shift_mm:0,bfl_mm:10.624,efl_mm:19.992,sensor_efl_mm:19.992},
    {wavelength_nm:656.27,status:'MODELED',focus_shift_mm:0.014,bfl_mm:10.638,efl_mm:20.018,sensor_efl_mm:20.018},
   ]
  },
  lateral:{
   status:'MODELED',
   max_displacement_mm:0.0047,
   fields:[
    {field_id:'axis<xss>',angle_deg:0,azimuth_deg:0,reference_hit_mm:[0,0],reference_height_mm:0,samples:[
     {wavelength_nm:486.13,status:'MODELED',hit_mm:[0,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
     {wavelength_nm:532,status:'MODELED',hit_mm:[0,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
     {wavelength_nm:587.56,status:'MODELED',hit_mm:[0,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
     {wavelength_nm:656.27,status:'MODELED',hit_mm:[0,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
    ]},
    {field_id:'f10',angle_deg:10,azimuth_deg:0,reference_hit_mm:[3.54,0],reference_height_mm:3.54,samples:[
     {wavelength_nm:486.13,status:'MODELED',hit_mm:[3.5353,0],delta_uv_mm:[-0.0047,0],radial_shift_mm:-0.0047,lateral_magnitude_mm:0.0047},
     {wavelength_nm:532,status:'UNAVAILABLE',hit_mm:null,delta_uv_mm:null,radial_shift_mm:null,lateral_magnitude_mm:null,reason:'CLIPPED'},
     {wavelength_nm:587.56,status:'MODELED',hit_mm:[3.54,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
     {wavelength_nm:656.27,status:'MODELED',hit_mm:[3.5433,0],delta_uv_mm:[0.0033,0],radial_shift_mm:0.0033,lateral_magnitude_mm:0.0033},
    ]}
   ]
  }
 }
 const parsed=chromaticSeries(caData)
 expect(parsed.axialSpanUm).toBeCloseTo(22,6)
 expect(parsed.longitudinalPoints[1].shiftUm).toBeNull()
 const svg=analysisSvg({analysisId:'ca-id',inputSha256:'a'.repeat(64),request:{kind:'chromatic-aberration'},settings:{},environment:null,data:caData})
 expect(svg).toContain('Chromatic Aberration (CA)')
 expect(svg).toContain('axis&lt;xss&gt;')
 expect(svg).not.toContain('<xss>')
})
