import { useI18n } from './i18n'
import { record, validScene, validRayResult, vector } from '../shared/science-shapes'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { historyReader } from './science-history'
import { SensorEditor, SensorResult, defaultSensor } from './sensor-view'
import { ChromaticEditor, ChromaticResult, defaultChromatic } from './chromatic-view'
import { ANALYSIS_QUICK_SHORTCUTS, OpticalAnalysisIcon, type SensorChartFocus } from './optical-icons'
import { JsonFold } from './json-fold'
import type { ProjectBridge } from '../shared/contracts'
// Upstream fields are retained verbatim; absent quantities are never coerced to zero.
type Data = Record<string, any>
export interface ElementShapePart { id: string; title: string; kind: 'outline' | 'envelope'; points: number[][] }
export function worldPoint(p: number[], q: number[], v: number[]): number[] {
  const [w,x,y,z] = q, [a,b,c] = v
  return [p[0]+(1-2*y*y-2*z*z)*a+(2*x*y-2*z*w)*b+(2*x*z+2*y*w)*c,p[1]+(2*x*y+2*z*w)*a+(1-2*x*x-2*z*z)*b+(2*y*z-2*x*w)*c,p[2]+(2*x*z-2*y*w)*a+(2*y*z+2*x*w)*b+(1-2*x*x-2*y*y)*c]
}
export function sceneLines(scene: Data) {
  const lines: { id: string; points: number[][]; kind: string }[] = []
  for (const path of (scene.beam_paths ?? []).slice(0,128)) {
    for (const [i,ray] of [path.chief_ray,...(path.pupil_rays ?? [])].slice(0,129).entries()) if (ray?.points_mm) lines.push({ id: `${path.path_id}/${i}`, points: ray.points_mm.slice(0,2048), kind: i ? 'pupil' : 'chief' })
  }
  return lines.filter(l => l.points.every(p => p.length === 3 && p.every(Number.isFinite)))
}
function circleRing(r: number, z = 0, cx = 0, cy = 0): number[][] {
  return Array.from({ length: 65 }, (_, k) => [
    cx ? cx + r * Math.cos(k * Math.PI / 32) : r * Math.cos(k * Math.PI / 32),
    cy ? cy + r * Math.sin(k * Math.PI / 32) : r * Math.sin(k * Math.PI / 32),
    z
  ])
}
function rectRing(hx: number, hy: number, z = 0, cx = 0, cy = 0): number[][] {
  return [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy], [-hx, -hy]].map(([x, y]) => [cx ? cx + x : x, cy ? cy + y : y, z])
}
function projected2D(p: number[], plane: string, orbit = [.5, .4]): [number, number] {
  const q = projectPoint(p, plane, orbit)
  return [q[0], q[plane === 'XZ' ? 2 : 1]]
}
function cylinderWireframe(r: number, z0: number, z1: number, toWorld: (v: number[]) => number[], plane: string, orbit: number[]): number[][][] {
  if (!Number.isFinite(r) || r <= 0 || !Number.isFinite(z0) || !Number.isFinite(z1) || z1 < z0) return []
  const front = circleRing(r, z0).map(toWorld)
  if (z1 - z0 <= 1e-9) return [front]
  const back = circleRing(r, z1).map(toWorld)
  const o = projected2D(toWorld([0, 0, 0]), plane, orbit)
  const ux = projected2D(toWorld([1, 0, 0]), plane, orbit), uy = projected2D(toWorld([0, 1, 0]), plane, orbit), uz = projected2D(toWorld([0, 0, 1]), plane, orbit)
  const nx = -(uz[1] - o[1]), ny = uz[0] - o[0]
  const a = nx * (ux[0] - o[0]) + ny * (ux[1] - o[1]), b = nx * (uy[0] - o[0]) + ny * (uy[1] - o[1])
  const len = Math.hypot(a, b)
  if (Math.hypot(nx, ny) <= 1e-9 || len <= 1e-9) return [front, back]
  const rx = r * a / len, ry = r * b / len
  return [front, back, [toWorld([rx, ry, z0]), toWorld([rx, ry, z1])], [toWorld([-rx, -ry, z0]), toWorld([-rx, -ry, z1])]]
}
function boxWireframe(center: number[], half: number[], toWorld: (v: number[]) => number[]): number[][][] {
  if (!vector(center, 3) || !vector(half, 3) || half[0] <= 0 || half[1] <= 0 || half[2] < 0) return []
  const [cx, cy, cz] = center, [hx, hy, hz] = half, z0 = cz - hz, z1 = cz + hz
  const front = rectRing(hx, hy, z0, cx, cy).map(toWorld)
  if (hz <= 1e-9) return [front]
  const back = rectRing(hx, hy, z1, cx, cy).map(toWorld)
  const edges = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([dx, dy]) => [toWorld([cx + dx, cy + dy, z0]), toWorld([cx + dx, cy + dy, z1])])
  return [front, back, ...edges]
}
function polyhedronWireframe(vertices: unknown, toWorld: (v: number[]) => number[], plane: string, orbit: number[]): number[][][] {
  if (!Array.isArray(vertices) || vertices.length < 3 || vertices.length > 64 || !vertices.every(v => vector(v, 3))) return []
  const pts = (vertices as number[][]).map(v => { const world = toWorld(v); return { world, uv: projected2D(world, plane, orbit) } })
    .sort((a, b) => a.uv[0] - b.uv[0] || a.uv[1] - b.uv[1])
    .filter((pt, i, arr) => i === 0 || Math.hypot(pt.uv[0] - arr[i - 1].uv[0], pt.uv[1] - arr[i - 1].uv[1]) > 1e-9)
  if (pts.length < 2) return []
  if (pts.length === 2) return [[pts[0].world, pts[1].world]]
  const cross = (a: typeof pts[0], b: typeof pts[0], c: typeof pts[0]) => (b.uv[0] - a.uv[0]) * (c.uv[1] - a.uv[1]) - (b.uv[1] - a.uv[1]) * (c.uv[0] - a.uv[0])
  const lower: typeof pts = [], upper: typeof pts = []
  for (const pt of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop(); lower.push(pt) }
  for (let i = pts.length - 1; i >= 0; i--) { const pt = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop(); upper.push(pt) }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)].map(h => h.world)
  return hull.length >= 3 ? [[...hull, hull[0]]] : [[pts[0].world, pts[pts.length - 1].world]]
}
function shapeEnvelopeWireframe(g: Data, toWorld: (v: number[]) => number[], plane: string, orbit: number[]): number[][][] {
  if (!record(g)) return []
  const shape = String(g.shape ?? 'CYLINDER').toUpperCase()
  if (shape === 'CYLINDER' && Number.isFinite(g.diameter_mm) && g.diameter_mm > 0 && Number.isFinite(g.z_min_mm) && Number.isFinite(g.z_max_mm) && g.z_max_mm >= g.z_min_mm)
    return cylinderWireframe(g.diameter_mm / 2, g.z_min_mm, g.z_max_mm, toWorld, plane, orbit)
  if (shape === 'BOX') return boxWireframe(g.center_mm, g.half_extents_mm, toWorld)
  if (shape === 'CONVEX_POLYHEDRON') return polyhedronWireframe(g.vertices_mm, toWorld, plane, orbit)
  return []
}
function opticBodyPolylines(g: Data, toWorld: (v: number[]) => number[], plane: string, orbit: number[]): number[][][] {
  if (!record(g)) return []
  const shape = String(g.shape ?? '').toUpperCase()
  let z0 = 0, z1 = 0
  if (shape === 'CYLINDER' && Number.isFinite(g.z_min_mm) && Number.isFinite(g.z_max_mm) && g.z_max_mm >= g.z_min_mm) { z0 = g.z_min_mm; z1 = g.z_max_mm }
  else if (shape === 'BOX' && vector(g.center_mm, 3) && vector(g.half_extents_mm, 3) && g.half_extents_mm[2] >= 0) { z0 = g.center_mm[2] - g.half_extents_mm[2]; z1 = g.center_mm[2] + g.half_extents_mm[2] }
  else if (Number.isFinite(g.surfaces?.[0]?.vertex_z_mm)) { z0 = z1 = g.surfaces[0].vertex_z_mm }
  const s0 = g.surfaces?.[0], [ox, oy] = vector(s0?.aperture_center_mm, 2) ? s0.aperture_center_mm : [0, 0], sz = Number.isFinite(s0?.vertex_z_mm) ? s0.vertex_z_mm : z0
  if (Number.isFinite(g.edge_radius_mm) && g.edge_radius_mm > 0) {
    const lines = cylinderWireframe(g.edge_radius_mm, z0, z1, toWorld, plane, orbit)
    if (g.model_kind === 'APERTURE_STOP' && Number.isFinite(s0?.clear_radius_mm) && s0.clear_radius_mm > 0 && s0.clear_radius_mm < g.edge_radius_mm)
      lines.push(circleRing(s0.clear_radius_mm, sz, ox, oy).map(toWorld))
    return lines
  }
  if (vector(g.edge_half_widths_mm, 2) && g.edge_half_widths_mm[0] > 0 && g.edge_half_widths_mm[1] > 0) {
    const lines = boxWireframe([0, 0, (z0 + z1) / 2], [g.edge_half_widths_mm[0], g.edge_half_widths_mm[1], (z1 - z0) / 2], toWorld)
    if (g.model_kind === 'APERTURE_STOP') {
      if (Number.isFinite(s0?.clear_radius_mm) && s0.clear_radius_mm > 0) lines.push(circleRing(s0.clear_radius_mm, sz, ox, oy).map(toWorld))
      else if (vector(s0?.clear_half_widths_mm, 2) && s0.clear_half_widths_mm[0] > 0 && s0.clear_half_widths_mm[1] > 0) lines.push(rectRing(s0.clear_half_widths_mm[0], s0.clear_half_widths_mm[1], sz, ox, oy).map(toWorld))
    }
    return lines
  }
  if (Number.isFinite(g.emitter_radius_mm) && g.emitter_radius_mm > 0) return [circleRing(g.emitter_radius_mm, 0).map(toWorld)]
  if (g.kind === 'OPTIC_BODY' && g.status !== 'PLACEHOLDER') return shapeEnvelopeWireframe(g, toWorld, plane, orbit)
  return []
}
function observationOutline(e: Data): number[][] | null {
  const p = e?.pose?.position_mm, q = e?.pose?.quaternion_wxyz
  if (!vector(p, 3) || !vector(q, 4)) return null
  const a = e.aperture, offset = a?.center_offset_mm ?? [0, 0]
  if (!a || !vector(offset, 2)) return null
  const shape = String(a.shape).toLowerCase(), w = a.half_width_mm, h = a.half_height_mm, r = a.radius_mm
  let local: number[][]
  if (shape === 'rectangle' && Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)
    local = [[-w, -h], [w, -h], [w, h], [-w, h], [-w, -h]]
  else if (shape === 'circle' && Number.isFinite(r) && r > 0)
    local = Array.from({ length: 65 }, (_, k) => [r * Math.cos(k * Math.PI / 32), r * Math.sin(k * Math.PI / 32)])
  else return null
  return local.map(v => worldPoint(p, q, [v[0] + offset[0], v[1] + offset[1], 0]))
}
export function hasUnitEnvelope(e: Data, plane = 'XY', orbit = [.5, .4]): boolean {
  const p = e?.pose?.position_mm, q = e?.pose?.quaternion_wxyz
  return e?.geometry?.kind === 'OPTICAL_UNIT' && vector(p, 3) && vector(q, 4) &&
    shapeEnvelopeWireframe(e.geometry, v => worldPoint(p, q, v), plane, orbit).length > 0
}
export function elementOutlines(e: Data, plane = 'XY', orbit = [.5, .4], includeEnvelope = false, labels = { observation: 'observation plane', envelope: 'unit outer envelope' }): ElementShapePart[] {
  const p = e?.pose?.position_mm, q = e?.pose?.quaternion_wxyz
  if (!vector(p, 3) || !vector(q, 4)) return []
  if (e.observation_id !== undefined) {
    const pts = observationOutline(e)
    return pts ? [{ id: `${e.observation_id}/0`, title: `${e.label ?? e.observation_id} · ${labels.observation}`, kind: 'outline', points: pts }] : []
  }
  const toWorld = (v: number[]) => worldPoint(p, q, v)
  const id = String(e.element_id ?? ''), baseTitle = `${e.label ?? id}${e.geometry?.basis ? ` · ${e.geometry.basis}` : ''}`
  if (e.geometry?.kind === 'OPTICAL_UNIT') {
    const parts: ElementShapePart[] = []
    if (includeEnvelope) {
      shapeEnvelopeWireframe(e.geometry, toWorld, plane, orbit).forEach((points, k) => parts.push({ id: `${id}/env/${k}`, title: `${e.label ?? id} · ${labels.envelope}`, kind: 'envelope', points }))
    }
    for (const [mIdx, m] of (Array.isArray(e.geometry.members) ? e.geometry.members : []).slice(0, 64).entries()) {
      const mp = m?.pose?.position_mm, mq = m?.pose?.quaternion_wxyz
      if (!vector(mp, 3) || !vector(mq, 4)) continue
      const toMemberWorld = (v: number[]) => toWorld(worldPoint(mp, mq, v))
      const mName = String(m.member_id ?? mIdx + 1), mBasis = m.body?.basis ?? e.geometry?.basis ?? ''
      const mTitle = `${id} / ${mName}${m.label && m.label !== mName ? ` (${m.label})` : ''}${mBasis ? ` · ${mBasis}` : ''}`
      opticBodyPolylines(m.body, toMemberWorld, plane, orbit).forEach((points, k) => parts.push({ id: `${id}/${mName}/${k}`, title: mTitle, kind: 'outline', points }))
    }
    return parts
  }
  return opticBodyPolylines(e.geometry, toWorld, plane, orbit).map((points, k) => ({ id: `${id}/${k}`, title: baseTitle, kind: 'outline', points }))
}
export function outlinePoints(e: Data): number[][] | null {
  if (e?.observation_id !== undefined) return observationOutline(e)
  return elementOutlines(e)[0]?.points ?? null
}
export function dragPanDelta(dx:number,dy:number,width:number,height:number):[number,number] {
 const w=Number.isFinite(width)&&width>0?width:1,h=Number.isFinite(height)&&height>0?height:1
 return [Number.isFinite(dx)?dx*800/w:0,Number.isFinite(dy)?dy*300/h:0]
}
export function projectPoint(p:number[],plane:string,orbit=[.5,.4]):number[] {
 return plane!=='3D'?p:[Math.cos(orbit[0])*p[0]-Math.sin(orbit[0])*p[2],Math.sin(orbit[1])*(Math.sin(orbit[0])*p[0]+Math.cos(orbit[0])*p[2])+Math.cos(orbit[1])*p[1],0]
}
export function resolveSelection(scene:Data|undefined,monitor:string,path:string,crossing:number) {
 if(!validScene(scene))scene=undefined
 const monitors=Array.isArray(scene?.observation_planes)?scene.observation_planes:[], paths=Array.isArray(scene?.beam_paths)?scene.beam_paths:[]
 return {monitors,paths,selectedMonitor:monitors.find((m:Data)=>m.observation_id===monitor)?.observation_id??monitors[0]?.observation_id,
 selectedPath:paths.find((p:Data)=>p.path_id===path)?.path_id??paths[0]?.path_id,
 validCrossing:Number.isInteger(crossing)&&crossing>=0&&crossing<=100}
}
export function OpticalLayout({ report, onSelect, defaultShowEnvelope = false }: { report: Data | null; onSelect: (id: string) => void; defaultShowEnvelope?: boolean }) {
 const { t } = useI18n()

  const [plane,setPlane] = useState('XY'), [zoom,setZoom] = useState(1), [pan,setPan] = useState([0,0]), [orbit,setOrbit] = useState([.5,.4]), [runConfig,setRunConfig] = useState(''), [showEnvelope,setShowEnvelope] = useState(defaultShowEnvelope)
  const runConfigs: string[] = Array.isArray(report?.runConfigurations) ? report.runConfigurations : []
  const selectedRunConfig = runConfigs.includes(runConfig) ? runConfig : (report?.activeConfiguration ?? runConfigs[0] ?? '')
  const activeScience = (selectedRunConfig && report?.configurationScience?.[selectedRunConfig]) || report?.science
  const scene = activeScience?.['optical_scene.json']
  if (!scene || scene.schema !== 'opensci.optical_simulation_scene' || scene.schema_version !== '3.0' || !validScene(scene)) return <p className="source-note">{t('layout.noScene')} {report?.scienceErrors?.join(' ')}</p>
  const axis = plane === 'XZ' ? 2 : 1, nativeLines = sceneLines(scene)
  const project = (p:number[]) => projectPoint(p,plane,orbit)
  const lines = nativeLines.map(l=>({...l,points:l.points.map(project)}))
  const elements = [...(scene.elements ?? []),...(scene.observation_planes ?? [])].slice(0,512)
  const envelopeAvailable = elements.some(e => hasUnitEnvelope(e, plane, orbit))
  const activeEnvelope = showEnvelope && envelopeAvailable
  const labels = { observation: t('layout.observation'), envelope: t('layout.unitEnvelope') }
  const elementShapes = elements.map(e => ({ e, parts: elementOutlines(e, plane, orbit, activeEnvelope, labels) }))
  const points = lines.flatMap(l => l.points).concat(elementShapes.flatMap(({ e, parts }) => parts.length ? parts.flatMap(part => part.points) : [e.pose.position_mm]).map(project))
  if (!points.length) return <p>{t('layout.noGeometry')} </p>
  const xs = points.map(p=>p[0]), ys=points.map(p=>p[axis]), minX=Math.min(...xs), maxX=Math.max(...xs), minY=Math.min(...ys), maxY=Math.max(...ys)
  const scale = Math.min(700/Math.max(maxX-minX,1),220/Math.max(maxY-minY,25)), cx=(minX+maxX)/2, cy=(minY+maxY)/2
  const screenProjected = (p: number[]) => [400+(p[0]-cx)*scale,150-(p[axis]-cy)*scale]
  const screen = (p:number[]) => screenProjected(project(p))
  return <><div className="plot-controls">{runConfigs.length>0&&<label>{t('science.runConfiguration')} <select aria-label={t('science.runConfiguration')} value={selectedRunConfig} onChange={e=>setRunConfig(e.target.value)}>{runConfigs.map(id=><option key={id} value={id}>{id}</option>)}</select></label>}<select aria-label={t('layout.projection')} value={plane} onChange={e=>setPlane(e.target.value)}><option>XY</option><option>XZ</option><option>3D</option></select><button onClick={()=>setZoom(Math.min(32,zoom*1.5))}>{t('layout.zoomIn')} </button><button onClick={()=>setZoom(Math.max(.2,zoom/1.5))}>{t('layout.zoomOut')} </button><button onClick={()=>{setZoom(1);setPan([0,0])}}>{t('layout.fit')} </button><label className="plot-toggle"><input type="checkbox" checked={activeEnvelope} disabled={!envelopeAvailable} onChange={e=>setShowEnvelope(e.target.checked)}/>{t('layout.showEnvelope')}</label></div><svg className="optics-svg" viewBox="0 0 800 300" aria-label={t('layout.label', { plane })} onPointerDown={e=>{const svg=e.currentTarget;if(e.button!==0)return;try{svg.setPointerCapture(e.pointerId);svg.dataset.last=`${e.clientX},${e.clientY}`}catch{delete svg.dataset.last}}} onPointerMove={e=>{const svg=e.currentTarget;if(!svg.hasPointerCapture(e.pointerId))return;const last=(svg.dataset.last??`${e.clientX},${e.clientY}`).split(',').map(Number);const dx=e.clientX-last[0],dy=e.clientY-last[1];if(plane==='3D')setOrbit(o=>[o[0]+dx*.01,o[1]+dy*.01]);else{const delta=dragPanDelta(dx,dy,svg.clientWidth,svg.clientHeight);setPan(p=>[p[0]+delta[0],p[1]+delta[1]])}svg.dataset.last=`${e.clientX},${e.clientY}`}} onPointerUp={e=>{const svg=e.currentTarget;delete svg.dataset.last;try{if(svg.hasPointerCapture(e.pointerId))svg.releasePointerCapture(e.pointerId)}catch{}}} onPointerCancel={e=>{const svg=e.currentTarget;delete svg.dataset.last;try{if(svg.hasPointerCapture(e.pointerId))svg.releasePointerCapture(e.pointerId)}catch{}}} onLostPointerCapture={e=>{delete e.currentTarget.dataset.last}}>
    <g transform={`translate(${400+pan[0]} ${150+pan[1]}) scale(${zoom}) translate(-400 -150)`}>{lines.map(l=><polyline key={l.id} className={`ray-${l.kind}`} points={l.points.map(p=>screenProjected(p).join(',')).join(' ')} fill="none" vectorEffect="non-scaling-stroke"><title>{t('layout.points', { id: l.id })}</title></polyline>)}
    {elementShapes.map(({e,parts},i)=>{const p=e.pose?.position_mm,q=e.pose?.quaternion_wxyz;if(!p||!q)return null;const [x,y]=screen(p);return <g key={i} onClick={()=>onSelect(e.element_id ?? e.observation_id)} className="layout-element"><title>{`${e.label ?? e.element_id ?? e.observation_id ?? ''} · ${e.geometry?.basis ?? t('layout.observation')}`}</title>{parts.length ? parts.map(part=><polyline key={part.id} className={part.kind==='envelope'?'optic-envelope':'optic-outline'} points={part.points.map(v=>screen(v).join(',')).join(' ')} fill="none" vectorEffect="non-scaling-stroke"><title>{part.title}</title></polyline>) : <circle cx={x} cy={y} r={3}/>}<text x={x+4} y={y-18} fontSize={12/zoom}>{e.element_id ?? e.observation_id}{!parts.length?t('layout.placeholder'):''}</text></g>})}</g>
    <text x="10" y="288">{t(plane === '3D' ? 'layout.orbitHelp' : 'layout.panHelp', { plane })}</text></svg><p className="source-note">{t('layout.note')} </p></>
}
export function flattenData(value: unknown, prefix='', rows: [string,string][]=[], nullText='Unknown / null'): [string,string][] {
  if(rows.length>=2500)return rows
  if(value !== null && typeof value==='object') for(const [k,v] of Object.entries(value)) { if(rows.length>=2500)break; flattenData(v,prefix?`${prefix}.${k}`:k,rows,nullText) }
  else rows.push([prefix,value===null?nullText:String(value)])
  return rows
}
function DataTable({data}:{data:unknown}) {
 const { t } = useI18n()
return <><p className="source-note">{t('science.tableHelp')} </p><table className="science-table"><thead><tr><th>{t('science.quantity')} </th><th>{t('science.value')} </th></tr></thead><tbody>{flattenData(data, '', [], t('common.null')).map(([k,v])=><tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody></table></>}
export function RayPlot({data,wave=false}:{data:Data;wave?:boolean}) {
 const { t } = useI18n()

  if(!validRayResult(data,wave))return <p className="warning">{t('science.badRays')} </p>
  const rows=(wave?data.rays:data.rows) ?? [], xkey=wave?'pupil_x':'u_mm',ykey=wave?'pupil_y':'v_mm'
  const valid=rows.filter((r:Data)=>Number.isFinite(r[xkey])&&Number.isFinite(r[ykey])).slice(0,2000)
  if(!valid.length)return <p>{t('science.noRays')} {data.reason ?? data.status}</p>
  const extent=Math.max(...valid.flatMap((r:Data)=>[Math.abs(r[xkey]),Math.abs(r[ykey])]),1e-12), size=100/extent
  return <><svg className="ray-plot" viewBox="0 0 320 270" aria-label={wave?t('science.waveAria'):t('science.rayAria')}><path d="M30 130H290M160 20V240" stroke="currentColor" opacity=".3"/>{valid.map((r:Data,i:number)=><g key={i}><circle cx={160+r[xkey]*size} cy={130-r[ykey]*size} r={wave?4:2.5} fill={wave?(r.opd_waves>=0?'var(--plot-positive)':'var(--plot-negative)'):'var(--plot-positive)'}><title>{t('science.rayPoint', { xkey, x: r[xkey], ykey, y: r[ykey], opd: r.opd_waves ?? t('common.unavailable') })}</title></circle>{wave&&<text x={160+r[xkey]*size+4} y={130-r[ykey]*size} fontSize="7">{Number.isFinite(r.opd_waves)?r.opd_waves.toPrecision(2):'?'}</text>}</g>)}<text x="10" y="262">{wave?t('science.pupilLabel'):t('science.crossingsLabel')}</text></svg><p>{t('science.sampleCount', { shown: valid.length, total: data.total ?? data.ray_count ?? rows.length })} {wave?t('science.waveMetrics', { rms: data.rms_waves ?? t('common.unknown'), pv: data.pv_waves ?? t('common.unknown') }):''}</p></>
}
function stopCandidatesFromScene(scene: Data | undefined): string[] {
  if (!validScene(scene)) return []
  const out: string[] = []
  for (const el of scene?.elements ?? []) {
    const eid = typeof el?.element_id === 'string' ? el.element_id : ''
    if (!eid) continue
    if (el.geometry?.kind === 'OPTICAL_UNIT' && Array.isArray(el.geometry.members)) {
      for (const m of el.geometry.members) {
        const mid = typeof m?.member_id === 'string' ? m.member_id : ''
        const sid = m?.body?.surfaces?.[0]?.surface_id
        if (mid && typeof sid === 'string') out.push(`${eid}/${mid}-${sid}`)
      }
    } else {
      const sid = el.geometry?.surfaces?.[0]?.surface_id
      if (typeof sid === 'string') out.push(`${eid}/${sid}`)
      else if (el.optical_role === 'lens') out.push(`${eid}/S1`)
    }
    if (out.length >= 6) break
  }
  return [...new Set(out)].slice(0, 6)
}

export function ScienceAnalysis({
  projectKey,
  hasProject = false,
  report,
  externalAnalysis,
  bridge,
  busy,
  onBusy,
  onLog,
  onEnsureReport,
}: {
  projectKey?: string
  hasProject?: boolean
  report: Data | null
  externalAnalysis?: Data | null
  bridge?: ProjectBridge
  busy: boolean
  onBusy: (v: boolean) => void
  onLog: (v: string) => void
  onEnsureReport?: () => Promise<Data | null>
}) {
  const { t } = useI18n()

  const [kind, setKind] = useState('describe')
  const [monitor, setMonitor] = useState('')
  const [path, setPath] = useState('')
  const [crossing, setCrossing] = useState(0)
  const [analysis, setAnalysis] = useState<Data | null>(null)
  const [pinState, setPinState] = useState<{ key?: string; values: Data[] }>({ values: [] })
  const [view, setView] = useState('overview')
  const [sensor, setSensor] = useState(defaultSensor)
  const [chromatic, setChromatic] = useState(defaultChromatic)
  const [sensorFocus, setSensorFocus] = useState<SensorChartFocus>('all')
  const [stop, setStop] = useState('')
  const [runConfig, setRunConfig] = useState('')
  const [paramsOpen, setParamsOpen] = useState(false)
  const [runningChart, setRunningChart] = useState(false)

  useEffect(() => {
    if (!externalAnalysis || !externalAnalysis.analysisId) return
    const req = externalAnalysis.request
    if (typeof req?.kind === 'string') { setKind(req.kind); if (req.kind === 'sensor-imaging') setSensorFocus('all') }
    if (typeof req?.configuration === 'string') setRunConfig(req.configuration)
    if (typeof req?.monitor === 'string') setMonitor(req.monitor)
    if (typeof req?.path === 'string') setPath(req.path)
    if (typeof req?.crossing === 'number' && Number.isInteger(req.crossing)) setCrossing(req.crossing)
    if (req?.sensor && typeof req.sensor === 'object') setSensor(req.sensor)
    if (req?.chromatic && typeof req.chromatic === 'object') setChromatic(req.chromatic)
    setAnalysis(externalAnalysis)
    setParamsOpen(false)
    setView('query')
  }, [externalAnalysis])

  const runConfigs: string[] = Array.isArray(report?.runConfigurations) ? report.runConfigurations : []
  const selectedRunConfig = runConfigs.includes(runConfig) ? runConfig : (report?.activeConfiguration ?? runConfigs[0] ?? '')
  const activeScience = (selectedRunConfig && report?.configurationScience?.[selectedRunConfig]) || report?.science
  const pins = pinState.key === projectKey ? pinState.values : []
  // Component-local single-flight state survives StrictMode effect replay, not project lifetimes.
  const readHistory = useRef(historyReader()).current
  useLayoutEffect(() => {
    let active = true
    let retry: ReturnType<typeof setTimeout> | undefined
    setPinState({ key: projectKey, values: [] })
    const load = async () => {
      if (!active || !bridge || !projectKey) return
      try {
        const r = await readHistory(bridge, projectKey)
        if (!active) return
        if (r.status === 'ok') setPinState({ key: projectKey, values: r.value as Data[] })
        else if (r.code === 'BUSY') retry = setTimeout(() => void load(), 100)
        else onLog(r.message)
      } catch (e) { if (active) onLog(e instanceof Error ? e.message : t('science.historyFailed')) }
    }
    void load()
    return () => { active = false; clearTimeout(retry) }
  }, [bridge, projectKey, readHistory])

  const needsMonitor = ['rays', 'wavefront', 'readings', 'sensor-imaging', 'chromatic-aberration'].includes(kind)
  const scene = activeScience?.['optical_scene.json']
  const { monitors, paths, selectedMonitor, selectedPath, validCrossing } = resolveSelection(scene, monitor, path, crossing)
  const selectionValid = (!needsMonitor || !!selectedMonitor) && (!['rays', 'wavefront'].includes(kind) || (!!selectedPath && validCrossing))
  const current = analysis?.taskId === report?.taskId ? analysis : null

  async function executeQuery(targetKind = kind, stopOverride?: string, allowAutoCalculate = false) {
    if (!bridge || busy) return
    setAnalysis(null)
    setView('query')
    onBusy(true)
    setRunningChart(true)
    try {
      let targetReport = report
      if (!targetReport && allowAutoCalculate && onEnsureReport) {
        targetReport = await onEnsureReport()
      }
      if (!targetReport) return
      const tRunConfigs: string[] = Array.isArray(targetReport?.runConfigurations) ? targetReport.runConfigurations : []
      const tConfig = tRunConfigs.includes(runConfig) ? runConfig : (targetReport?.activeConfiguration ?? tRunConfigs[0] ?? '')
      const tScience = (tConfig && targetReport?.configurationScience?.[tConfig]) || targetReport?.science
      const tScene = tScience?.['optical_scene.json']
      const resolved = resolveSelection(tScene, monitor, path, crossing)
      const tNeedsMonitor = ['rays', 'wavefront', 'readings', 'sensor-imaging', 'chromatic-aberration'].includes(targetKind)
      const tValid = (!tNeedsMonitor || !!resolved.selectedMonitor) && (!['rays', 'wavefront'].includes(targetKind) || (!!resolved.selectedPath && resolved.validCrossing))
      if (!tValid) return

      const effectiveStop = stopOverride !== undefined ? stopOverride : stop
      const request: any = {
        taskId: targetReport.taskId,
        kind: targetKind,
        ...(tRunConfigs.length && tConfig ? { configuration: tConfig } : {}),
      }
      if (tNeedsMonitor) request.monitor = resolved.selectedMonitor
      if (['rays', 'wavefront'].includes(targetKind)) {
        request.path = resolved.selectedPath
        request.crossing = crossing
      }
      if (targetKind === 'sensor-imaging') Object.assign(request, { sensor, ...(effectiveStop ? { stop: effectiveStop } : {}) })
      if (targetKind === 'chromatic-aberration') Object.assign(request, { chromatic, ...(effectiveStop ? { stop: effectiveStop } : {}) })

      let r = await bridge.analyze(request)
      for (let attempt = 0; r.status === 'error' && r.code === 'BUSY' && attempt < 15; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 80))
        r = await bridge.analyze(request)
      }
      if (r.status === 'ok') {
        setAnalysis(r.value as Data)
        setParamsOpen(false)
        setView('query')
        onLog(t('science.returned', { taskId: targetReport.taskId }))
      } else {
        onLog(r.message)
      }
    } catch (e) {
      onLog(e instanceof Error ? e.message : t('science.queryFailed'))
    } finally {
      setRunningChart(false)
      onBusy(false)
    }
  }

  const pin = async () => {
    if (current && bridge) {
      const r = await bridge.pin(current.analysisId)
      if (r.status === 'ok') setPinState({ key: projectKey, values: r.value as Data[] })
      else onLog(r.message)
    }
  }

  const exportResult = async (format: 'json' | 'svg') => {
    if (current && bridge) {
      const r = await bridge.exportAnalysis({ id: current.analysisId, format })
      onLog(r.status === 'error' ? r.message : t('science.exportComplete'))
    }
  }

  const selectQuickShortcut = (nextKind: string, nextFocus?: SensorChartFocus) => {
    setView('query')
    if (nextKind === 'sensor-imaging' && current?.request?.kind === 'sensor-imaging' && !current.error) {
      setKind('sensor-imaging')
      setSensorFocus(prev => nextFocus && prev === nextFocus ? 'all' : (nextFocus ?? 'all'))
      return
    }
    if (nextKind !== kind) {
      setKind(nextKind)
      setAnalysis(null)
    }
    if (nextKind === 'sensor-imaging') {
      setSensorFocus(nextFocus ?? 'all')
    }
    if (!busy && bridge && (report || (hasProject && onEnsureReport))) {
      void executeQuery(nextKind, undefined, true)
    }
  }

  const analysisOptions = ['describe', 'power-budget', 'targets', 'readings', 'rays', 'wavefront', 'sensor-imaging', 'chromatic-aberration'] as const
  const kindLabelKeys = {
    describe: 'science.describe',
    'power-budget': 'science.powerBudget',
    targets: 'science.targets',
    readings: 'science.readings',
    rays: 'science.rays',
    wavefront: 'science.wavefront',
    'sensor-imaging': 'science.sensorImaging',
    'chromatic-aberration': 'science.chromaticAberration',
  } as const
  const hasVisualPlot = current && ['sensor-imaging', 'chromatic-aberration', 'rays', 'wavefront'].includes(current.request.kind)
  const svgExportSupported = current && ['sensor-imaging', 'chromatic-aberration'].includes(current.request.kind)
  const stopCandidates = stopCandidatesFromScene(scene)
  const showStopSuggestions = !!current?.error && ['sensor-imaging', 'chromatic-aberration'].includes(current.request.kind) && !stop && stopCandidates.length > 0 && /stop/i.test(String(current.error))

  return (
    <>
      <div className="tabs" role="tablist">
        {(['overview', 'query', 'compare', 'results'] as const).map(v => (
          <button type="button" role="tab" key={v} onClick={() => setView(v)} aria-selected={view === v}>
            {t(({ overview: 'science.overview', query: 'science.query', compare: 'science.compareTab', results: 'science.results' } as const)[v])}
          </button>
        ))}
      </div>
      <div className="analysis-content" id="analysis-panel">
        {report && (
          <p className="analysis-task-meta">
            <strong>{t('science.taskIdentity', { id: report.taskId })}</strong> · {t('science.execution', { exit: report.command?.exitCode ?? t('common.unknown') })}
            <br /><small>{t('science.inputHash', { hash: report.inputSha256 })}</small>
          </p>
        )}

        <div className="analysis-icon-bar" role="toolbar" aria-label={t('science.quickToolbar')}>
          {ANALYSIS_QUICK_SHORTCUTS.map(item => {
            const active = item.kind === 'sensor-imaging'
              ? (kind === 'sensor-imaging' && (sensorFocus === item.sensorFocus || (sensorFocus === 'all' && item.id === 'mtf')))
              : kind === item.kind
            return (
              <button key={item.id} type="button" className="analysis-icon-btn" disabled={busy} aria-pressed={active} onClick={() => selectQuickShortcut(item.kind, item.sensorFocus)}>
                <OpticalAnalysisIcon icon={item.id} />
                <span>{t(item.labelKey)}</span>
              </button>
            )
          })}
        </div>

        <div className="query-form">
          {runConfigs.length > 0 && (
            <label>{t('science.runConfiguration')}
              <select aria-label={t('science.runConfiguration')} value={selectedRunConfig} onChange={e => { setRunConfig(e.target.value); setAnalysis(null) }}>
                {runConfigs.map(id => <option key={id} value={id}>{id}</option>)}
              </select>
            </label>
          )}
          <label>{t('science.analysis')}
            <select aria-label={t('science.analysis')} value={kind} onChange={e => { setKind(e.target.value); if (e.target.value === 'sensor-imaging') setSensorFocus('all'); setAnalysis(null) }}>
              {analysisOptions.map(k => <option key={k} value={k}>{t(kindLabelKeys[k])}</option>)}
            </select>
          </label>
          {needsMonitor && (
            <label>{t('science.monitor')}
              <select aria-label={t('science.monitor')} value={selectedMonitor ?? ''} onChange={e => setMonitor(e.target.value)}>
                {monitors.map((m: Data) => <option key={m.observation_id}>{m.observation_id}</option>)}
              </select>
            </label>
          )}
          {['rays', 'wavefront'].includes(kind) && (
            <>
              <label>{t('science.path')}
                <select aria-label={t('science.path')} value={selectedPath ?? ''} onChange={e => setPath(e.target.value)}>
                  {paths.map((p: Data) => <option key={p.path_id}>{p.path_id}</option>)}
                </select>
              </label>
              <label>{t('science.crossing')}
                <input aria-label={t('science.crossing')} type="number" min="0" max="100" value={crossing} onChange={e => setCrossing(Number(e.target.value))} />
              </label>
            </>
          )}
          <button className="primary" disabled={busy || !report || !selectionValid} onClick={() => void executeQuery()}>{t('science.run')} </button>
          <button disabled={!current || busy} onClick={() => void pin()}>{t('science.pin')} </button>
          {!report && hasProject && onEnsureReport && (
            <button type="button" className="primary" disabled={busy} onClick={() => void executeQuery(kind, undefined, true)}>{t('science.autoRunCta')}</button>
          )}
          {kind === 'sensor-imaging' && (
            <details className="analysis-params-drawer" open={paramsOpen} onToggle={e => setParamsOpen((e.currentTarget as HTMLDetailsElement).open)}>
              <summary>{t('science.paramsSummarySensor', { colours: sensor.spectrum.length, fields: sensor.fields.length, freqs: sensor.frequencies_cyc_per_mm.length })}</summary>
              <SensorEditor value={sensor} onChange={setSensor} />
              <label>{t('science.stop')} <input value={stop} onChange={e => setStop(e.target.value)} /></label>
            </details>
          )}
          {kind === 'chromatic-aberration' && (
            <details className="analysis-params-drawer" open={paramsOpen} onToggle={e => setParamsOpen((e.currentTarget as HTMLDetailsElement).open)}>
              <summary>{t('science.paramsSummaryCa', { colours: chromatic.wavelengths_nm.length, ref: chromatic.reference_wavelength_nm, fields: chromatic.fields.length })}</summary>
              <ChromaticEditor value={chromatic} onChange={setChromatic} />
              <label>{t('science.stop')} <input value={stop} onChange={e => setStop(e.target.value)} /></label>
            </details>
          )}
        </div>

        {runningChart && (
          <div className="analysis-loading-card" role="status">{t('science.runningChart')}</div>
        )}

        {view === 'results' ? (
          report ? <JsonFold label={t('json.calculationReport')} value={report} resetKey={report.taskId} /> : <p>{t('science.noCalculation')} </p>
        ) : view === 'compare' ? (
          <>
            <h3>{t('science.compare')} </h3>
            <p>{t('science.compareHelp')} </p>
            {pins.length === 2 && JSON.stringify(pins[0].request) !== JSON.stringify(pins[1].request) && <strong className="warning">{t('science.different')} </strong>}
            <div className="comparison">
              {pins.map(p => (
                <section key={p.analysisId}>
                  <h3>{p.request.kind} · {p.analysisId}</h3>
                  {p.taskId !== report?.taskId && <strong className="warning">{t('science.historical')} </strong>}
                  <p>{t('science.taskIdentity', { id: p.taskId })}<br />{t('science.inputHash', { hash: p.inputSha256 })}</p>
                  <JsonFold label={t('json.pinnedSettings')} value={{ settings: p.settings, environment: p.environment }} resetKey={p.analysisId} />
                  <DataTable data={p.data ?? p.error} />
                </section>
              ))}
            </div>
          </>
        ) : view === 'query' ? (
          current ? (
            <>
              <div className="analysis-result-toolbar">
                <span>{t('science.analysisIdentity', { id: current.analysisId, exit: current.command.exitCode ?? t('common.unknown') })}</span>
                <div className="actions">
                  <button onClick={() => void exportResult('json')}>{t('science.exportJson')} </button>
                  <button disabled={!svgExportSupported} onClick={() => void exportResult('svg')}>{t(current.request.kind === 'chromatic-aberration' ? 'science.exportCaSvg' : 'science.exportSvg')} </button>
                </div>
              </div>
              {current.error && <p className="warning">{current.error}</p>}
              {showStopSuggestions && (
                <div className="stop-suggestion-box">
                  <p>{t('science.stopHint')}</p>
                  <div className="preset-bar">
                    {stopCandidates.map(cand => (
                      <button key={cand} type="button" className="chip" disabled={busy} onClick={() => { setStop(cand); void executeQuery(current.request.kind, cand, false) }}>
                        {cand}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {current.data && current.request.kind === 'sensor-imaging' && <SensorResult data={current.data} focus={sensorFocus} onFocusChange={setSensorFocus} />}
              {current.data && current.request.kind === 'chromatic-aberration' && <ChromaticResult data={current.data} />}
              {current.data && ['rays', 'wavefront'].includes(current.request.kind) && <RayPlot data={current.data} wave={current.request.kind === 'wavefront'} />}
              {hasVisualPlot ? (
                <details className="analysis-raw-drawer">
                  <summary>{t('science.rawSummary')}</summary>
                  <JsonFold label={t('json.querySettings')} value={current.settings} resetKey={current.analysisId} />
                  <DataTable data={current.data} />
                </details>
              ) : (
                <>
                  <JsonFold label={t('json.querySettings')} value={current.settings} resetKey={current.analysisId} />
                  <DataTable data={current.data} />
                </>
              )}
            </>
          ) : !runningChart ? (
            <div className="analysis-empty-prompt">
              <p>{t('science.clickIconHint')}</p>
              <p>{t('science.noQuery')} </p>
            </div>
          ) : null
        ) : (
          report ? (
            <>
              <p className="source-note">{t('science.clickIconHint')}</p>
              <DataTable data={{ summary: report.summary, simulation: activeScience?.['simulation_result.json'], displayErrors: report.scienceErrors }} />
            </>
          ) : (
            <p>{t('science.calculateHelp')} </p>
          )
        )}
      </div>
    </>
  )
}
