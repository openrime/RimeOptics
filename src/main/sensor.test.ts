import { expect, it } from 'vitest'
import { validateSensor, sensorSettings } from './science'
import { buildGrid3x3Fields, defaultSensor } from '../renderer/sensor-view'
import { chromaticSeries, distortionSeries, gridDistortionMesh, mtfPaths, quantityText, relativeIlluminationSeries } from '../shared/sensor'
import { analysisSvg } from './science-export'
it('validates multi-field spectrum, frequency grid and explicit convergence budgets',()=>{
 expect(defaultSensor.bulk_loss).toBe(false)
 expect(()=>validateSensor(defaultSensor)).not.toThrow()
 expect(()=>validateSensor({...defaultSensor,bulk_loss:true})).not.toThrow()
 expect(()=>validateSensor({...defaultSensor,fields:buildGrid3x3Fields(5)})).not.toThrow()
 for(const change of [
  {frequencies_cyc_per_mm:[20,10]}, {pupil_samples:[65,65]}, {pupil_samples:[1025]},
  {fields:[defaultSensor.fields[0],defaultSensor.fields[0]]}, {spectrum:[{wavelength_nm:NaN,weight:1}]},
  {convergence:{mtf_absolute:0,relative_illumination_absolute:.01}}, {pupil_samples:[65]}, {bulk_loss:'no' as any}, {arbitrary_path:'C:/data'}
 ]) expect(()=>validateSensor({...defaultSensor,...change})).toThrow()
 const settings=sensorSettings({taskId:'id',kind:'sensor-imaging',monitor:'sensor',sensor:defaultSensor})
 expect(settings.spectrum).toHaveLength(3);expect(settings.fields).toHaveLength(3);expect(settings.bulk_loss).toBe(false)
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
it('splits 2D grid distortion mesh segments at occluded intermediate fields instead of bridging gaps',()=>{
 const makeGrid=(uCoords:number[],vCoords:number[],occludedId:string)=>{
  const fieldsSpec:any[]=[], posFields:any[]=[]
  for(const [ri,v] of vCoords.entries()){
   for(const [ci,u] of uCoords.entries()){
    const id=u===0&&v===0?'axis':`g_${ri}_${ci}`
    const tanX=u*0.05, tanY=v*0.05
    const angle_deg=Math.atan(Math.hypot(tanX,tanY))*180/Math.PI
    const azimuth_deg=angle_deg===0?0:Math.atan2(tanY,tanX)*180/Math.PI
    fieldsSpec.push({field_id:id,angle_deg,azimuth_deg})
    if(id===occludedId){
     posFields.push({
      field_id:id,
      chief_ray:{status:'UNAVAILABLE',reason:'CLIPPED',value:null},
      distortion:{measured_focal_length:{status:'UNAVAILABLE',reason:'CHIEF_RAY_OCCLUDED',cause:'PHYSICAL'}},
     })
    } else {
     posFields.push({
      field_id:id,
      chief_ray:{status:'MODELED',value:[u*0.97,v*0.97]},
      distortion:{measured_focal_length:u===0&&v===0
       ? {status:'UNAVAILABLE',reason:'ON_AXIS',cause:'MODEL'}
       : {status:'MODELED',value:-0.03,ideal_mm:[u,v],displacement_mm:[u*0.97,v*0.97]}},
     })
    }
   }
  }
  return {fields:fieldsSpec,positions:[{sensor_shift_mm:0,fields:posFields}]}
 }

 // 3x3 grid with non-center row's middle field g_0_1 (u=0, v=-2) occluded:
 // top row [-2,-2], [0,-2 (missing)], [2,-2] must emit 0 segments (never connect [-2,-2] directly to [2,-2]);
 // center column [0,-2 (missing)], [0,0], [0,2] must emit only the 2-point segment [[0,0],[0,2]].
 const mesh3x3=gridDistortionMesh(makeGrid([-2,0,2],[-2,0,2],'g_0_1'),0)
 expect(mesh3x3.samples).toHaveLength(8)
 expect(mesh3x3.idealLines).toHaveLength(5)
 expect(mesh3x3.actualLines).toHaveLength(5)
 for(const line of mesh3x3.idealLines){
  const spansTopGap=line.some(p=>p[1]===-2&&p[0]===-2)&&line.some(p=>p[1]===-2&&p[0]===2)
  expect(spansTopGap).toBe(false)
 }
 for(const line of mesh3x3.actualLines){
  const spansTopGap=line.some(p=>Math.abs(p[1]+1.94)<1e-6&&p[0]<-1)&&line.some(p=>Math.abs(p[1]+1.94)<1e-6&&p[0]>1)
  expect(spansTopGap).toBe(false)
 }
 expect(mesh3x3.idealLines).toContainEqual([[0,0],[0,2]])

 // 5x3 grid with g_0_2 (u=0, v=-2) occluded in 5-node top row [-2,-1,0,1,2]:
 // top row splits cleanly into 2 disjoint segments [[-2,-2],[-1,-2]] and [[1,-2],[2,-2]].
 const mesh5x3=gridDistortionMesh(makeGrid([-2,-1,0,1,2],[-2,0,2],'g_0_2'),0)
 expect(mesh5x3.samples).toHaveLength(14)
 expect(mesh5x3.idealLines).toContainEqual([[-2,-2],[-1,-2]])
 expect(mesh5x3.idealLines).toContainEqual([[1,-2],[2,-2]])
 expect(mesh5x3.idealLines.some(line=>line.some(p=>p[1]===-2&&p[0]<0)&&line.some(p=>p[1]===-2&&p[0]>0))).toBe(false)
})
it('splits multi-azimuth lateral CA into per-azimuth curves and records explicit coaxial tolerance qualification in SVG',()=>{
 const makeLatField=(field_id:string,angle_deg:number,azimuth_deg:number,scale:number)=>({
  field_id,
  angle_deg,
  azimuth_deg,
  reference_hit_mm:[angle_deg*0.35,0],
  reference_height_mm:angle_deg*0.35,
  samples:[
   {wavelength_nm:486.13,status:'MODELED',hit_mm:[angle_deg*0.35-0.002*scale,0],delta_uv_mm:[-0.002*scale,0],radial_shift_mm:-0.002*scale,lateral_magnitude_mm:0.002*Math.abs(scale)},
   {wavelength_nm:587.56,status:'MODELED',hit_mm:[angle_deg*0.35,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
   {wavelength_nm:656.27,status:'MODELED',hit_mm:[angle_deg*0.35+0.0015*scale,0],delta_uv_mm:[0.0015*scale,0],radial_shift_mm:0.0015*scale,lateral_magnitude_mm:0.0015*Math.abs(scale)},
  ]
 })
 const multiAzCa={
  schema:'rimeoptics.chromatic_aberration',
  schema_version:'1.0',
  observation_id:'sensor',
  reference_wavelength_nm:587.56,
  wavelengths_nm:[486.13,587.56,656.27],
  train_components:['DOUBLET','POLYMER'],
  longitudinal:{
   status:'APPROXIMATE_COAXIAL',
   basis:'os-optics paraxial_analysis with explicit relaxed coaxial_tolerance (lateral <= 0.1 mm, tilt <= 0.01 rad)',
   coaxial_tolerance:{lateral_mm:0.1,tilt_rad:0.01},
   axial_span_mm:0.018,
   samples:[
    {wavelength_nm:486.13,status:'APPROXIMATE_COAXIAL',focus_shift_mm:-0.007,bfl_mm:10.617,efl_mm:19.95,sensor_efl_mm:19.95},
    {wavelength_nm:587.56,status:'APPROXIMATE_COAXIAL',focus_shift_mm:0,bfl_mm:10.624,efl_mm:19.99,sensor_efl_mm:19.99},
    {wavelength_nm:656.27,status:'APPROXIMATE_COAXIAL',focus_shift_mm:0.011,bfl_mm:10.635,efl_mm:20.01,sensor_efl_mm:20.01},
   ]
  },
  lateral:{
   status:'MODELED',
   max_displacement_mm:0.006,
   fields:[
    makeLatField('axis',0,0,0),
    makeLatField('f5_0',5,0,1),
    makeLatField('f5_90',5,90,2.2),
    makeLatField('f10_0',10,0,2),
    makeLatField('f10_90',10,90,3.1),
   ]
  }
 }
 const parsed=chromaticSeries(multiAzCa)
 expect(parsed.signedFieldAxis).toBe(false)
 expect(parsed.coaxialTolerance).toEqual({lateral_mm:0.1,tilt_rad:0.01})
 // 3 wavelengths x 2 azimuth cross-sections = 6 curves
 expect(parsed.lateralCurves).toHaveLength(6)
 const blueAz0=parsed.lateralCurves.find(c=>c.wavelengthNm===486.13&&c.azimuthDeg===0)!
 const blueAz90=parsed.lateralCurves.find(c=>c.wavelengthNm===486.13&&c.azimuthDeg===90)!
 expect(blueAz0.points.map(p=>p.fieldId)).toEqual(['axis','f5_0','f10_0'])
 expect(blueAz90.points.map(p=>p.fieldId)).toEqual(['axis','f5_90','f10_90'])
 // Detail rows remain deduplicated (5 fields x 3 wavelengths = 15 rows)
 expect(parsed.lateralRows).toHaveLength(15)

 const svg=analysisSvg({analysisId:'ca-multi',inputSha256:'b'.repeat(64),request:{kind:'chromatic-aberration'},settings:{coaxial_tolerance:{lateral_mm:0.1,tilt_rad:0.01}},environment:null,data:multiAzCa})
 expect(svg).toContain('486.13 nm · az 0°')
 expect(svg).toContain('486.13 nm · az 90°')
 expect(svg).toContain('APPROXIMATE_COAXIAL (lateral &lt;= 0.1 mm, tilt &lt;= 0.01 rad)')
})
