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
import { outlinePoints, projectPoint, resolveSelection, OpticalLayout, RayPlot } from './science-view'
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
 expect(renderLocalized(createElement(OpticalLayout,{report:{science:{'optical_scene.json':scene}},onSelect:()=>{}}))).toContain('placeholder (shape unavailable)')
})
it('malformed sensor, ray and scene plot documents display diagnostics instead of throwing',()=>{
 for(const data of [{positions:{}},{positions:[{sensor_shift_mm:0,fields:{}}]},{positions:[{sensor_shift_mm:0,fields:[{field_id:'a',mtf:{}}]}]},{focal_length:{value:{}}}])
 expect(renderLocalized(createElement(SensorResult,{data}))).toContain('Malformed scientific sensor fields')
 for(const data of [{rows:{}},{rows:[null]},{rays:{}}]) expect(renderLocalized(createElement(RayPlot,{data,wave:'rays' in data}))).toContain('Malformed scientific ray fields')
 expect(renderLocalized(createElement(OpticalLayout,{report:{science:{'optical_scene.json':{schema:'opensci.optical_simulation_scene',schema_version:'3.0',beam_paths:{}}}},onSelect:()=>{}}))).toContain('No supported native optical scene')
})

function renderLocalized(children: ReactNode) { return renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'en', children })) }
