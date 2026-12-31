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
import { outlinePoints, elementOutlines, hasUnitEnvelope, projectPoint, resolveSelection, OpticalLayout, RayPlot } from './science-view'
import { SensorResult } from './sensor-view'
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
 for(const data of [{positions:{}},{positions:[{sensor_shift_mm:0,fields:{}}]},{positions:[{sensor_shift_mm:0,fields:[{field_id:'a',mtf:{}}]}]},{focal_length:{value:{}}}])
 expect(renderLocalized(createElement(SensorResult,{data}))).toContain('Malformed scientific sensor fields')
 for(const data of [{rows:{}},{rows:[null]},{rays:{}}]) expect(renderLocalized(createElement(RayPlot,{data,wave:'rays' in data}))).toContain('Malformed scientific ray fields')
 for(const badScene of [
  {schema:'opensci.optical_simulation_scene',schema_version:'3.0',beam_paths:{}},
  {schema:'opensci.optical_simulation_scene',schema_version:'3.0',elements:[{element_id:'LENS',pose:{position_mm:[0,0,0],quaternion_wxyz:[1,0,0,0]},geometry:{kind:'OPTICAL_UNIT',members:{}}}]},
  {schema:'opensci.optical_simulation_scene',schema_version:'3.0',elements:[{element_id:'LENS',pose:{position_mm:[0,0,0],quaternion_wxyz:[1,0,0,0]},geometry:{kind:'OPTICAL_UNIT',members:[null]}}]}
 ]) expect(renderLocalized(createElement(OpticalLayout,{report:{science:{'optical_scene.json':badScene}},onSelect:()=>{}}))).toContain('No supported native optical scene')
})

function renderLocalized(children: ReactNode) { return renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'en', children })) }
