import { I18nProvider } from './i18n'
import type { ReactNode } from 'react'
import { expect, it } from 'vitest'
import { dragPanDelta, worldPoint, sceneLines, flattenData } from './science-view'
it('scales drag deltas into finite viewBox coordinates and handles zero-size targets',()=>{
 expect(dragPanDelta(50,25,400,150)).toEqual([100,50])
 expect(dragPanDelta(50,25,0,0)).toEqual([40000,7500])
 expect(dragPanDelta(Number.NaN,Infinity,400,150)).toEqual([0,0])
})
it('transforms native local geometry by wxyz pose',()=> {
 expect(worldPoint([10,20,30],[.5,.5,.5,.5],[0,0,2])).toEqual([12,20,30])
})
it('uses native points without fabricated ray extension; rejects invalid numbers',()=> {
 const points=[[-200,0,0],[2.6,1,0],[252.84,-2,0]]
 const lines=sceneLines({beam_paths:[{path_id:'SRC#0',chief_ray:{points_mm:points},pupil_rays:[{points_mm:[[NaN,0,0]]}]}]})
 expect(lines).toEqual([{id:'SRC#0/0',points,kind:'chief'}])
})
it('unknown quantity is not zero and scientific tables are bounded',()=> {
 expect(flattenData({value:null,unit:'W',state:'UNAVAILABLE'})).toContainEqual(['value','Unknown / null'])
 expect(flattenData(Array.from({length:5000},()=>1))).toHaveLength(2500)
})
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import {
  outlinePoints,
  elementOutlines,
  hasUnitEnvelope,
  projectPoint,
  resolveSelection,
  OpticalLayout,
  RayPlot,
  ScienceAnalysis,
  cameraBasis,
  defaultSceneFraming,
  projectWorldToViewBox,
  panCameraTarget,
  zoomCameraTarget,
  framePointsView,
  opticsFocusPoints,
  elementPivotPoints,
  alignOrbitTargetDepth,
  resolveLayoutDragAction,
  maxZoomForBaseScale,
  clientToViewBoxPoint,
  viewBoxDragDelta,
} from './science-view'
import { SensorResult } from './sensor-view'
import { ChromaticResult } from './chromatic-view'
it('resolves retained monitor/path against new report IDs (beam output → sensor)',()=>{
 const pose={position_mm:[0,0,0],quaternion_wxyz:[1,0,0,0]}
 const beam={observation_planes:[{observation_id:'output',pose}],beam_paths:[{path_id:'SRC#0'}]}
 const sensor={observation_planes:[{observation_id:'sensor',pose}],beam_paths:[{path_id:'OBJECT#0'},{path_id:'OTHER#0'}]}
 expect(resolveSelection(beam,'output','SRC#0',0).selectedMonitor).toBe('output')
 const resolved=resolveSelection(sensor,'output','SRC#0',0)
 expect(resolved.selectedMonitor).toBe('sensor');expect(resolved.selectedPath).toBe('OBJECT#0')
 expect(resolveSelection(sensor,'sensor','OTHER#0',0).selectedPath).toBe('OTHER#0')
 for(const crossing of [NaN,Infinity,-1,101,.5])expect(resolveSelection(sensor,'','',crossing).validCrossing).toBe(false)
 expect(resolveSelection(undefined,'output','SRC#0',0).selectedMonitor).toBeUndefined()
})
it('uses rectangular sensor native corners, offset and pose in XY/XZ and 3D projections',()=>{
 const e={observation_id:'sensor',display_half_extent_mm:999,pose:{position_mm:[10,20,30],quaternion_wxyz:[.5,.5,.5,.5]},aperture:{shape:'rectangle',half_width_mm:6,half_height_mm:4,center_offset_mm:[2,1]}}
 const corners=outlinePoints(e)!
 expect(corners).toEqual([[10,16,27],[10,28,27],[10,28,35],[10,16,35],[10,16,27]])
 for(const plane of ['XY','XZ','3D'])expect(corners.map(p=>projectPoint(p,plane)).flat().every(Number.isFinite)).toBe(true)
 expect(projectPoint(corners[0],'3D',[0,0])).toEqual([10,16,0])
 const circle=outlinePoints({...e,aperture:{shape:'CIRCLE',radius_mm:3,center_offset_mm:[2,1]}})!
 expect(circle[0]).toEqual([10,25,31]);expect(circle).toHaveLength(65)
 expect(outlinePoints({...e,aperture:undefined})).toBeNull()
 const scene={schema:'opensci.optical_simulation_scene',schema_version:'3.0',observation_planes:[{...e,aperture:undefined}]}
 const html=renderLocalized(createElement(OpticalLayout,{report:{science:{'optical_scene.json':scene}},onSelect:()=>{}}))
 expect(html).toContain('placeholder (shape unavailable)')
 expect(html).toMatch(/<input type="checkbox"[^>]*disabled=""/)
})
it('projects OPTICAL_UNIT members by default and overlays dashed outer envelope when enabled',()=>{
 const lensUnit={
  element_id:'LENS',
  label:'LENS',
  optical_role:'lens',
  pose:{position_mm:[10,0,0],quaternion_wxyz:[.5,.5,.5,.5]},
  geometry:{
   kind:'OPTICAL_UNIT',
   basis:'PROJECT_DECLARED_MODEL',
   status:'NOMINAL',
   shape:'CYLINDER',
   diameter_mm:60,
   z_min_mm:0,
   z_max_mm:40,
   members:[
    {
     member_id:'L1',
     label:'LENS-L1',
     pose:{position_mm:[0,0,5],quaternion_wxyz:[1,0,0,0]},
     body:{kind:'OPTIC_BODY',basis:'PROJECT_DECLARED_MODEL',status:'NOMINAL',model_kind:'SURFACE_SEQUENCE',shape:'CYLINDER',diameter_mm:32,edge_radius_mm:16,z_min_mm:0,z_max_mm:4,surfaces:[{surface_id:'S1',vertex_z_mm:0,clear_radius_mm:15},{surface_id:'S2',vertex_z_mm:4,clear_radius_mm:15}]}
    },
    {
     member_id:'STOP',
     label:'LENS-STOP',
     pose:{position_mm:[0,0,15],quaternion_wxyz:[1,0,0,0]},
     body:{kind:'OPTIC_BODY',basis:'PROJECT_DECLARED_MODEL',status:'NOMINAL',model_kind:'APERTURE_STOP',shape:'CYLINDER',diameter_mm:24,edge_radius_mm:12,z_min_mm:0,z_max_mm:0,surfaces:[{surface_id:'stop',role:'APERTURE_STOP',vertex_z_mm:0,clear_radius_mm:8}]}
    }
   ]
  }
 }
 expect(hasUnitEnvelope(lensUnit,'XY')).toBe(true)
 expect(outlinePoints(lensUnit)).not.toBeNull()
 const defaultParts=elementOutlines(lensUnit,'XY',[.5,.4],false)
 expect(defaultParts.every(p=>p.kind==='outline')).toBe(true)
 // Unit pose maps local +Z -> global +X, so L1 z=[0,4] at member z=5 lies at global X=[15,19].
 const l1Xs=defaultParts.filter(p=>p.id.startsWith('LENS/L1/')).flatMap(p=>p.points.map(v=>v[0]))
 expect(Math.min(...l1Xs)).toBeCloseTo(15,6)
 expect(Math.max(...l1Xs)).toBeCloseTo(19,6)
 const withEnvelope=elementOutlines(lensUnit,'XY',[.5,.4],true)
 expect(withEnvelope.some(p=>p.kind==='envelope')).toBe(true)
 expect(withEnvelope[0].kind).toBe('envelope')

 const scene={schema:'opensci.optical_simulation_scene',schema_version:'3.0',elements:[lensUnit]}
 const defaultMarkup=renderLocalized(createElement(OpticalLayout,{report:{science:{'optical_scene.json':scene}},onSelect:()=>{}}))
 expect(defaultMarkup).not.toContain('placeholder (shape unavailable)')
 expect(defaultMarkup).toContain('class="optic-outline"')
 expect(defaultMarkup).not.toContain('class="optic-envelope"')
 expect(defaultMarkup).toContain('>LENS</text>')
 expect(defaultMarkup).toContain('LENS / L1 (LENS-L1)')
 expect(defaultMarkup).toContain('Show unit envelope')
 expect(defaultMarkup).not.toMatch(/<input type="checkbox"[^>]*checked=""/)
 expect(defaultMarkup).not.toMatch(/<input type="checkbox"[^>]*disabled=""/)

 const envelopeMarkup=renderLocalized(createElement(OpticalLayout,{report:{science:{'optical_scene.json':scene}},onSelect:()=>{},defaultShowEnvelope:true}))
 expect(envelopeMarkup).toContain('class="optic-envelope"')
 expect(envelopeMarkup).toContain('class="optic-outline"')
 expect(envelopeMarkup.indexOf('class="optic-envelope"')).toBeLessThan(envelopeMarkup.indexOf('class="optic-outline"'))
 expect(envelopeMarkup).toMatch(/<input type="checkbox"[^>]*checked=""/)

 const zhMarkup=renderToStaticMarkup(createElement(I18nProvider,{initialLocale:'zh-CN',children:createElement(OpticalLayout,{report:{science:{'optical_scene.json':scene}},onSelect:()=>{}})}))
 expect(zhMarkup).not.toContain('占位符（形状不可用）')
 expect(zhMarkup).toContain('显示组件外包络')
})
it('projects rectangular OPTIC_BODY, solid polyhedron and keeps ELEMENT_MARKER as placeholder',()=>{
 const pose={position_mm:[0,0,0],quaternion_wxyz:[1,0,0,0]}
 const modulator={element_id:'SLM',pose,geometry:{kind:'OPTIC_BODY',status:'NOMINAL',basis:'PROJECT_DECLARED_MODEL',model_kind:'MODULATOR',shape:'BOX',center_mm:[0,0,0],half_extents_mm:[8,5,0],edge_half_widths_mm:[8,5]}}
 const prism={element_id:'PRISM',pose,geometry:{kind:'OPTIC_BODY',status:'NOMINAL',basis:'PROJECT_DECLARED_MODEL',model_kind:'FACET_SOLID',shape:'CONVEX_POLYHEDRON',vertices_mm:[[-5,-5,0],[5,-5,0],[0,5,0],[0,0,10]]}}
 const marker={element_id:'CUSTOM',pose,geometry:{kind:'ELEMENT_MARKER',status:'PLACEHOLDER',basis:'VIEW_PLACEHOLDER',radius_mm:5,thickness_mm:1}}
 expect(elementOutlines(modulator)).toHaveLength(1)
 expect(elementOutlines(modulator)[0].points).toHaveLength(5)
 expect(elementOutlines(prism,'XY')).toHaveLength(1)
 expect(elementOutlines(prism,'XY')[0].points).toHaveLength(4)
 expect(outlinePoints(marker)).toBeNull()
})
it('malformed sensor, ray and scene plot documents display diagnostics instead of throwing',()=>{
 for(const data of [{ok:false,error:{code:'STOP_REQUIRED'}},{error:'refused'},{positions:{}},{positions:[{sensor_shift_mm:0,fields:{}}]},{positions:[{sensor_shift_mm:0,fields:[{field_id:'a',mtf:{}}]}]},{focal_length:{value:{}}}])
 expect(renderLocalized(createElement(SensorResult,{data}))).toContain('Malformed scientific sensor fields')
 for(const data of [{rows:{}},{rows:[null]},{rays:{}}]) expect(renderLocalized(createElement(RayPlot,{data,wave:'rays' in data}))).toContain('Malformed scientific ray fields')
 for(const badScene of [
  {schema:'opensci.optical_simulation_scene',schema_version:'3.0',beam_paths:{}},
  {schema:'opensci.optical_simulation_scene',schema_version:'3.0',elements:[{element_id:'LENS',pose:{position_mm:[0,0,0],quaternion_wxyz:[1,0,0,0]},geometry:{kind:'OPTICAL_UNIT',members:{}}}]},
  {schema:'opensci.optical_simulation_scene',schema_version:'3.0',elements:[{element_id:'LENS',pose:{position_mm:[0,0,0],quaternion_wxyz:[1,0,0,0]},geometry:{kind:'OPTICAL_UNIT',members:[null]}}]}
 ]) expect(renderLocalized(createElement(OpticalLayout,{report:{science:{'optical_scene.json':badScene}},onSelect:()=>{}}))).toContain('No supported native optical scene')
 expect(renderLocalized(createElement(ChromaticResult,{data:{schema:'wrong'}}))).toContain('Malformed chromatic aberration fields')
})
it('renders optical analysis icon switcher, distortion/grid/illumination charts and chromatic aberration curves',()=>{
 const toolbarHtml=renderLocalized(createElement(ScienceAnalysis,{report:null,busy:false,onBusy:()=>{},onLog:()=>{}}))
 expect(toolbarHtml).toContain('class="analysis-icon-bar"')
 expect(toolbarHtml).toContain('CA (Color)')
 expect(toolbarHtml).toContain('Distortion')
 expect(toolbarHtml).toContain('value="chromatic-aberration"')

 const sensorDoc={
  fields:[{field_id:'left',angle_deg:5,azimuth_deg:180},{field_id:'axis',angle_deg:0,azimuth_deg:0},{field_id:'right',angle_deg:5,azimuth_deg:0}],
  focal_length:{status:'MODELED',value:20,unit:'mm'},
  f_number:{status:'MODELED',value:2.8,unit:'1'},
  positions:[{
   sensor_shift_mm:0,
   fields:[
    {field_id:'left',chief_ray:{status:'MODELED',value:[-1.748,0]},distortion:{measured_focal_length:{status:'MODELED',value:-0.0006,ideal_mm:[-1.749,0],displacement_mm:[-1.748,0]}},relative_illumination:{status:'CERTIFIED',value:0.97,numerical:{converged:true}},mtf:[{frequency_cyc_per_mm:20,meridional:{value:0.8,numerical:{converged:true}},sagittal:{value:0.82,numerical:{converged:true}}}]},
    {field_id:'axis',chief_ray:{status:'MODELED',value:[0,0]},distortion:{measured_focal_length:{status:'UNAVAILABLE',reason:'ON_AXIS',cause:'MODEL'}},relative_illumination:{status:'CERTIFIED',value:1,numerical:{converged:true}},mtf:[{frequency_cyc_per_mm:20,meridional:{value:0.9,numerical:{converged:true}},sagittal:{value:0.9,numerical:{converged:true}}}]},
    {field_id:'right',chief_ray:{status:'MODELED',value:[1.748,0]},distortion:{measured_focal_length:{status:'MODELED',value:-0.0005,ideal_mm:[1.749,0],displacement_mm:[1.748,0]}},relative_illumination:{status:'CERTIFIED',value:0.98,numerical:{converged:true}},mtf:[{frequency_cyc_per_mm:20,meridional:{value:0.81,numerical:{converged:true}},sagittal:{value:0.83,numerical:{converged:true}}}]},
   ]
  }]
 }
 const allSensorHtml=renderLocalized(createElement(SensorResult,{data:sensorDoc}))
 expect(allSensorHtml).toContain('class="mtf-plot"')
 expect(allSensorHtml).toContain('class="distortion-plot optics-chart-svg"')
 expect(allSensorHtml).toContain('class="grid-distortion-plot optics-chart-svg"')
 expect(allSensorHtml).toContain('class="illumination-plot optics-chart-svg"')

 const distOnlyHtml=renderLocalized(createElement(SensorResult,{data:sensorDoc,focus:'distortion'}))
 expect(distOnlyHtml).not.toContain('class="mtf-plot"')
 expect(distOnlyHtml).toContain('class="distortion-plot optics-chart-svg"')
 expect(distOnlyHtml).toContain('class="grid-distortion-plot optics-chart-svg"')

 const caDoc={
  schema:'rimeoptics.chromatic_aberration',
  schema_version:'1.0',
  observation_id:'sensor',
  reference_wavelength_nm:587.56,
  wavelengths_nm:[486.13,587.56,656.27],
  train_components:['DOUBLET','POLYMER'],
  longitudinal:{
   status:'MODELED',
   axial_span_mm:0.0226,
   samples:[
    {wavelength_nm:486.13,status:'MODELED',focus_shift_mm:-0.0081,bfl_mm:10.616,efl_mm:19.953,sensor_efl_mm:19.953},
    {wavelength_nm:587.56,status:'MODELED',focus_shift_mm:0,bfl_mm:10.624,efl_mm:19.992,sensor_efl_mm:19.992},
    {wavelength_nm:656.27,status:'MODELED',focus_shift_mm:0.0145,bfl_mm:10.638,efl_mm:20.018,sensor_efl_mm:20.018},
   ]
  },
  lateral:{
   status:'MODELED',
   max_displacement_mm:0.0047,
   fields:[
    {field_id:'axis',angle_deg:0,azimuth_deg:0,reference_hit_mm:[0,0],reference_height_mm:0,samples:[
     {wavelength_nm:486.13,status:'MODELED',hit_mm:[0,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
     {wavelength_nm:587.56,status:'MODELED',hit_mm:[0,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
     {wavelength_nm:656.27,status:'MODELED',hit_mm:[0,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
    ]},
    {field_id:'f10',angle_deg:10,azimuth_deg:0,reference_hit_mm:[3.54,0],reference_height_mm:3.54,samples:[
     {wavelength_nm:486.13,status:'MODELED',hit_mm:[3.5353,0],delta_uv_mm:[-0.0047,0],radial_shift_mm:-0.0047,lateral_magnitude_mm:0.0047},
     {wavelength_nm:587.56,status:'MODELED',hit_mm:[3.54,0],delta_uv_mm:[0,0],radial_shift_mm:0,lateral_magnitude_mm:0},
     {wavelength_nm:656.27,status:'MODELED',hit_mm:[3.5433,0],delta_uv_mm:[0.0033,0],radial_shift_mm:0.0033,lateral_magnitude_mm:0.0033},
    ]}
   ]
  }
 }
 const caHtml=renderLocalized(createElement(ChromaticResult,{data:caDoc}))
 expect(caHtml).toContain('class="ca-longitudinal-plot optics-chart-svg"')
 expect(caHtml).toContain('class="ca-lateral-plot optics-chart-svg"')
 expect(caHtml).toContain('DOUBLET → POLYMER')
 expect(caHtml).toContain('22.60 µm')

 // Strict non-coaxial refusal renders explicit unavailability diagnostic without fabricating a longitudinal curve
 const strictRefusedCa={
  ...caDoc,
  longitudinal:{
   status:'UNAVAILABLE',
   reason:'POLYMER lateral offset 0.03 mm exceeds coaxial tolerance',
   coaxial_tolerance:null,
   axial_span_mm:null,
   samples:caDoc.wavelengths_nm.map(w=>({wavelength_nm:w,status:'UNAVAILABLE',focus_shift_mm:null,bfl_mm:null,efl_mm:null,sensor_efl_mm:19.99,reason:'POLYMER lateral offset 0.03 mm exceeds coaxial tolerance'})),
  },
 }
 const refusedHtml=renderLocalized(createElement(ChromaticResult,{data:strictRefusedCa}))
 expect(refusedHtml).not.toContain('class="ca-longitudinal-plot optics-chart-svg"')
 expect(refusedHtml).toContain('Longitudinal CA curve unavailable: POLYMER lateral offset 0.03 mm exceeds coaxial tolerance')

 // Explicit relaxed tolerance + multi-azimuth fields render APPROXIMATE_COAXIAL warning and per-azimuth legend items
 const approxMultiAzCa={
  ...caDoc,
  longitudinal:{
   ...caDoc.longitudinal,
   status:'APPROXIMATE_COAXIAL',
   coaxial_tolerance:{lateral_mm:0.1,tilt_rad:0.01},
  },
  lateral:{
   status:'MODELED',
   max_displacement_mm:0.005,
   fields:[
    caDoc.lateral.fields[0],
    {...caDoc.lateral.fields[1],field_id:'f5_0',angle_deg:5,azimuth_deg:0},
    {...caDoc.lateral.fields[1],field_id:'f5_90',angle_deg:5,azimuth_deg:90},
    {...caDoc.lateral.fields[1],field_id:'f10_0',angle_deg:10,azimuth_deg:0},
    {...caDoc.lateral.fields[1],field_id:'f10_90',angle_deg:10,azimuth_deg:90},
   ],
  },
 }
 const approxHtml=renderLocalized(createElement(ChromaticResult,{data:approxMultiAzCa}))
 expect(approxHtml).toContain('APPROXIMATE_COAXIAL')
 expect(approxHtml).toContain('0.1 mm')
 expect(approxHtml).toContain('0.01 rad')
 expect(approxHtml).toContain('486.13 nm · az 0°')
 expect(approxHtml).toContain('486.13 nm · az 90°')

 // 3x3 grid with missing top-center node g_0_1 renders 10 polylines (5 ideal + 5 actual) instead of 12 bridging polylines
 const coords=[-2,0,2]
 const gridFields:any[]=[], gridPosFields:any[]=[]
 for(const [ri,v] of coords.entries()){
  for(const [ci,u] of coords.entries()){
   const id=u===0&&v===0?'axis':`g_${ri}_${ci}`
   const angle_deg=Math.atan(Math.hypot(u*0.05,v*0.05))*180/Math.PI
   const azimuth_deg=angle_deg===0?0:Math.atan2(v,u)*180/Math.PI
   gridFields.push({field_id:id,angle_deg,azimuth_deg})
   gridPosFields.push(id==='g_0_1'
    ? {field_id:id,chief_ray:{status:'UNAVAILABLE',value:null},distortion:{measured_focal_length:{status:'UNAVAILABLE',reason:'CLIPPED'}}}
    : {field_id:id,chief_ray:{status:'MODELED',value:[u*0.98,v*0.98]},distortion:{measured_focal_length:u===0&&v===0?{status:'UNAVAILABLE',reason:'ON_AXIS'}:{status:'MODELED',value:-0.02,ideal_mm:[u,v],displacement_mm:[u*0.98,v*0.98]}}})
  }
 }
 const brokenGridHtml=renderLocalized(createElement(SensorResult,{data:{fields:gridFields,positions:[{sensor_shift_mm:0,fields:gridPosFields}]},focus:'distortion'}))
 expect(brokenGridHtml.match(/<polyline /g)).toHaveLength(10)
})

it('supports 3D pan gestures, cursor-anchored wheel zoom, dynamic far-source zoom range, and pivot depth alignment',()=>{
 // Drag action matrix covers 3D orbit/pan modes, right/middle mouse pan, and Shift+left-drag pan
 expect(resolveLayoutDragAction('3D','orbit',0,false)).toBe('orbit')
 expect(resolveLayoutDragAction('3D','orbit',0,true)).toBe('pan')
 expect(resolveLayoutDragAction('3D','orbit',1,false)).toBe('pan')
 expect(resolveLayoutDragAction('3D','orbit',2,false)).toBe('pan')
 expect(resolveLayoutDragAction('3D','pan',0,false)).toBe('pan')
 expect(resolveLayoutDragAction('3D','orbit',3,false)).toBeNull()
 expect(resolveLayoutDragAction('XY','orbit',0,false)).toBe('pan')
 expect(resolveLayoutDragAction('XZ','orbit',2,false)).toBe('pan')

 // Letterboxed viewBox mapping preserves 1:1 uniform scale
 expect(viewBoxDragDelta(50,25,400,150)).toEqual([100,50])
 expect(clientToViewBoxPoint(300,175,{left:100,top:100,width:400,height:150})).toEqual([400,150])

 // Far collimated SRC at z = -10000 mm with compact lens assembly at z = 0..40 mm
 const farSrc={
  element_id:'SRC',
  optical_role:'source',
  pose:{position_mm:[0,0,-10000],quaternion_wxyz:[1,0,0,0]},
  geometry:{kind:'OPTIC_BODY',emitter_radius_mm:5}
 }
 const lens1={
  element_id:'L1',
  optical_role:'lens',
  pose:{position_mm:[0,0,0],quaternion_wxyz:[1,0,0,0]},
  geometry:{kind:'OPTIC_BODY',shape:'CYLINDER',diameter_mm:20,edge_radius_mm:10,z_min_mm:0,z_max_mm:4}
 }
 const lens2={
  element_id:'L2',
  optical_role:'lens',
  pose:{position_mm:[0,0,20],quaternion_wxyz:[1,0,0,0]},
  geometry:{kind:'OPTIC_BODY',shape:'CYLINDER',diameter_mm:20,edge_radius_mm:10,z_min_mm:0,z_max_mm:4}
 }
 const sensor={
  observation_id:'sensor',
  pose:{position_mm:[0,0,40],quaternion_wxyz:[1,0,0,0]},
  aperture:{shape:'rectangle',half_width_mm:6,half_height_mm:6}
 }
 const elements=[farSrc,lens1,lens2,sensor]
 const orbit:[number,number]=[0.5,0.4]
 const shapes=elements.map(e=>({e,parts:elementOutlines(e,'3D',orbit,false)}))
 const rays=[[[0,0,-10000],[0,0,0],[0,0,20],[0,0,40]]]
 const elementPts=shapes.flatMap(({e,parts})=>parts.length?parts.flatMap(p=>p.points):[e.pose.position_mm])
 const pivotPts=elementPivotPoints(shapes)
 const worldPts=[...rays.flat(),...elementPts]

 // Focus optics excludes far source and incoming 10,000 mm ray segment
 const focusPts=opticsFocusPoints(shapes)
 expect(focusPts.length).toBeGreaterThan(0)
 expect(Math.min(...focusPts.map(p=>p[2]))).toBeGreaterThanOrEqual(-1e-6)
 expect(Math.max(...focusPts.map(p=>p[2]))).toBeLessThanOrEqual(40+1e-6)

 const {defaultTarget,baseScale}=defaultSceneFraming(worldPts,'3D')
 expect(maxZoomForBaseScale(baseScale)).toBeGreaterThan(1000)

 // Pan shifts projected coordinates by exact viewBox delta in 2D and 3D
 for(const plane of ['XY','XZ','3D']){
  const b=cameraBasis(plane,orbit)
  const scale=baseScale*4
  const before=projectWorldToViewBox([0,0,20],defaultTarget,b,scale)
  const pannedTarget=panCameraTarget(defaultTarget,b,scale,[120,-45])
  const after=projectWorldToViewBox([0,0,20],pannedTarget,b,scale)
  expect(after[0]-before[0]).toBeCloseTo(120,6)
  expect(after[1]-before[1]).toBeCloseTo(-45,6)
 }

 // Cursor-anchored zoom keeps the world point under the cursor stationary
 const basis3D=cameraBasis('3D',orbit)
 const lensScreenAtFit=projectWorldToViewBox([0,0,20],defaultTarget,basis3D,baseScale)
 const zoomed=zoomCameraTarget(defaultTarget,1,50,baseScale,basis3D,lensScreenAtFit)
 const lensScreenAfterZoom=projectWorldToViewBox([0,0,20],zoomed.target,basis3D,baseScale*zoomed.zoom)
 expect(lensScreenAfterZoom[0]).toBeCloseTo(lensScreenAtFit[0],6)
 expect(lensScreenAfterZoom[1]).toBeCloseTo(lensScreenAtFit[1],6)

 // Panning L2 to screen center (400, 150) at high zoom and aligning depth keeps L2 centered across 3D orbit rotation
 const highZoom=250
 const highScale=baseScale*highZoom
 const l2BeforePan=projectWorldToViewBox([0,0,20],defaultTarget,basis3D,highScale)
 const pannedToL2=panCameraTarget(defaultTarget,basis3D,highScale,[400-l2BeforePan[0],150-l2BeforePan[1]])
 expect(projectWorldToViewBox([0,0,20],pannedToL2,basis3D,highScale)[0]).toBeCloseTo(400,6)
 expect(projectWorldToViewBox([0,0,20],pannedToL2,basis3D,highScale)[1]).toBeCloseTo(150,6)

 const aligned=alignOrbitTargetDepth(pannedToL2,basis3D,highScale,pivotPts,rays)
 // Zero visual jump on depth alignment at current orbit
 for(const sample of [[0,0,0],[0,0,20],[0,0,40],[-5,5,20]]){
  const sBefore=projectWorldToViewBox(sample,pannedToL2,basis3D,highScale)
  const sAfter=projectWorldToViewBox(sample,aligned,basis3D,highScale)
  expect(sAfter[0]).toBeCloseTo(sBefore[0],6)
  expect(sAfter[1]).toBeCloseTo(sBefore[1],6)
 }
 // Rotating 90+ degrees around aligned pivot keeps L2 centered inside viewport instead of flinging off-screen
 const rotatedBasis=cameraBasis('3D',[2.1,-0.35])
 const l2Rotated=projectWorldToViewBox([0,0,20],aligned,rotatedBasis,highScale)
 expect(Math.hypot(l2Rotated[0]-400,l2Rotated[1]-150)).toBeLessThan(35)

 // One-click Focus optics frames the compact lens assembly cleanly into the 800x300 viewBox
 const focused=framePointsView(focusPts,'3D',orbit,baseScale,4)
 expect(focused.zoom).toBeGreaterThan(50)
 const focusedL1=projectWorldToViewBox([0,0,0],focused.target,basis3D,baseScale*focused.zoom)
 const focusedSensor=projectWorldToViewBox([0,0,40],focused.target,basis3D,baseScale*focused.zoom)
 expect(focusedL1[0]).toBeGreaterThan(50);expect(focusedL1[0]).toBeLessThan(750)
 expect(focusedSensor[0]).toBeGreaterThan(50);expect(focusedSensor[0]).toBeLessThan(750)

 const farScene={
  schema:'opensci.optical_simulation_scene',
  schema_version:'3.0',
  elements:[farSrc,lens1,lens2],
  observation_planes:[sensor],
  beam_paths:[{path_id:'SRC#0',chief_ray:{points_mm:rays[0]},pupil_rays:[]}]
 }
 const enLayout=renderLocalized(createElement(OpticalLayout,{report:{science:{'optical_scene.json':farScene}},onSelect:()=>{}}))
 expect(enLayout).toContain('Focus optics')
 expect(enLayout).toContain('wheel zoom')
 const zhLayout=renderToStaticMarkup(createElement(I18nProvider,{initialLocale:'zh-CN',children:createElement(OpticalLayout,{report:{science:{'optical_scene.json':farScene}},onSelect:()=>{}})}))
 expect(zhLayout).toContain('聚焦光组')
 expect(zhLayout).toContain('滚轮缩放')
})

function renderLocalized(children: ReactNode) { return renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'en', children })) }
