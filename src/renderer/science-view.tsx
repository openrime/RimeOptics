import { useI18n } from './i18n'
import { record, validScene, validRayResult, vector } from '../shared/science-shapes'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { historyReader } from './science-history'
import { SensorEditor, SensorResult, defaultSensor } from './sensor-view'
import { ChromaticEditor, ChromaticResult, defaultChromatic } from './chromatic-view'
import { MultiConfigStackCanvas, PrototypeSectionCanvas } from './prototype-layout-view'
import { ToleranceWorkbench } from './tolerance-view'
import { ANALYSIS_QUICK_SHORTCUTS, OpticalAnalysisIcon, type SensorChartFocus } from './optical-icons'
import { JsonFold } from './json-fold'
import { buildMultiConfigStack, buildPrototypeLayout } from '../shared/prototype-layout'
import type { ProjectBridge } from '../shared/contracts'
import type { ToleranceNormalizedReport } from '../shared/tolerance'
import { DiffractionImagingResult, GhostPathsResult, RayFansResult } from './wave-aberration-view'
import { SolidsAndDfxWorkbench } from './dfx-sweep-view'
import type { DfxNormalizedReport } from '../shared/engineering-ledger'
import {
  BeamHandoffResult,
  FieldAberrationsResult,
  FocalFieldResult,
  ImageSimulateResult,
  ThroughFocusResult,
} from './p2-wave-field-view'
import { GlbSolidViewer } from './glb-solid-viewer'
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
export type LayoutDragMode = 'orbit' | 'pan'
export interface CameraBasis {
  right: [number, number, number]
  up: [number, number, number]
  forward: [number, number, number]
}
const DEFAULT_ORBIT: [number, number] = [0.5, 0.4]
const MIN_LAYOUT_ZOOM = 0.1
const DRAG_CAPTURE_THRESHOLD_PX = 3

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function dragPanDelta(dx:number,dy:number,width:number,height:number):[number,number] {
 const w=Number.isFinite(width)&&width>0?width:1,h=Number.isFinite(height)&&height>0?height:1
 return [Number.isFinite(dx)?dx*800/w:0,Number.isFinite(dy)?dy*300/h:0]
}
export function viewBoxDragDelta(dx: number, dy: number, width: number, height: number): [number, number] {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return [0, 0]
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    const meetScale = Math.min(width / 800, height / 300)
    if (meetScale > 0) return [dx / meetScale, dy / meetScale]
  }
  return dragPanDelta(dx, dy, width, height)
}
export function clientToViewBoxPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): [number, number] {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || !(rect.width > 0) || !(rect.height > 0)) return [400, 150]
  const scale = Math.min(rect.width / 800, rect.height / 300)
  if (!(scale > 0)) return [400, 150]
  const offsetX = (rect.width - 800 * scale) / 2
  const offsetY = (rect.height - 300 * scale) / 2
  const vx = (clientX - rect.left - offsetX) / scale
  const vy = (clientY - rect.top - offsetY) / scale
  return [Math.max(0, Math.min(800, vx)), Math.max(0, Math.min(300, vy))]
}
export function projectPoint(p:number[],plane:string,orbit=[.5,.4]):number[] {
 return plane!=='3D'?p:[Math.cos(orbit[0])*p[0]-Math.sin(orbit[0])*p[2],Math.sin(orbit[1])*(Math.sin(orbit[0])*p[0]+Math.cos(orbit[0])*p[2])+Math.cos(orbit[1])*p[1],0]
}
export function cameraBasis(plane: string, orbit: readonly number[] = DEFAULT_ORBIT): CameraBasis {
  if (plane === 'XY') return { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1] }
  if (plane === 'XZ') return { right: [1, 0, 0], up: [0, 0, 1], forward: [0, -1, 0] }
  const c0 = Math.cos(orbit[0]), s0 = Math.sin(orbit[0]), c1 = Math.cos(orbit[1]), s1 = Math.sin(orbit[1])
  return {
    right: [c0, 0, -s0],
    up: [s1 * s0, c1, s1 * c0],
    forward: [c1 * s0, -s1, c1 * c0],
  }
}
export function maxZoomForBaseScale(baseScale: number): number {
  const s = Number.isFinite(baseScale) && baseScale > 0 ? baseScale : 1
  return Math.max(64, Math.min(1e6, Math.ceil(200 / Math.max(s, 1e-6))))
}
export function defaultSceneFraming(worldPoints: number[][], plane: string): { defaultTarget: [number, number, number]; baseScale: number } {
  if (!worldPoints.length) return { defaultTarget: [0, 0, 0], baseScale: 1 }
  if (plane !== '3D') {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const p of worldPoints) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0]
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2]
    }
    const spanU = maxX - minX, spanV = plane === 'XZ' ? maxZ - minZ : maxY - minY
    return {
      defaultTarget: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
      baseScale: Math.min(700 / Math.max(spanU, 1), 220 / Math.max(spanV, 25)),
    }
  }
  const refBasis = cameraBasis('3D', DEFAULT_ORBIT)
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity, minW = Infinity, maxW = -Infinity
  for (const p of worldPoints) {
    const u = dot3(refBasis.right, p), v = dot3(refBasis.up, p), w = dot3(refBasis.forward, p)
    if (u < minU) minU = u; if (u > maxU) maxU = u
    if (v < minV) minV = v; if (v > maxV) maxV = v
    if (w < minW) minW = w; if (w > maxW) maxW = w
  }
  const midU = (minU + maxU) / 2, midV = (minV + maxV) / 2, midW = (minW + maxW) / 2
  return {
    defaultTarget: [
      midU * refBasis.right[0] + midV * refBasis.up[0] + midW * refBasis.forward[0],
      midU * refBasis.right[1] + midV * refBasis.up[1] + midW * refBasis.forward[1],
      midU * refBasis.right[2] + midV * refBasis.up[2] + midW * refBasis.forward[2],
    ],
    baseScale: Math.min(700 / Math.max(maxU - minU, 1), 220 / Math.max(maxV - minV, 25)),
  }
}
export function projectWorldToViewBox(p: readonly number[], target: readonly number[], basis: CameraBasis, effectiveScale: number): [number, number] {
  const dx = p[0] - target[0], dy = p[1] - target[1], dz = p[2] - target[2]
  const u = basis.right[0] * dx + basis.right[1] * dy + basis.right[2] * dz
  const v = basis.up[0] * dx + basis.up[1] * dy + basis.up[2] * dz
  return [400 + u * effectiveScale, 150 - v * effectiveScale]
}
export function panCameraTarget(
  target: readonly number[],
  basis: CameraBasis,
  effectiveScale: number,
  deltaVb: readonly [number, number],
): [number, number, number] {
  if (!(effectiveScale > 0) || !Number.isFinite(deltaVb[0]) || !Number.isFinite(deltaVb[1])) return [target[0], target[1], target[2]]
  const du = -deltaVb[0] / effectiveScale, dv = deltaVb[1] / effectiveScale
  return [
    target[0] + basis.right[0] * du + basis.up[0] * dv,
    target[1] + basis.right[1] * du + basis.up[1] * dv,
    target[2] + basis.right[2] * du + basis.up[2] * dv,
  ]
}
export function zoomCameraTarget(
  target: readonly number[],
  zoom: number,
  nextZoomRaw: number,
  baseScale: number,
  basis: CameraBasis,
  anchorVb: readonly [number, number] = [400, 150],
): { target: [number, number, number]; zoom: number } {
  const maxZoom = maxZoomForBaseScale(baseScale)
  const clampedZoom = Math.max(MIN_LAYOUT_ZOOM, Math.min(maxZoom, nextZoomRaw))
  const effectiveScale = baseScale * zoom
  const k = clampedZoom / zoom
  if (!(effectiveScale > 0) || !Number.isFinite(k) || Math.abs(k - 1) <= 1e-12) {
    return { target: [target[0], target[1], target[2]], zoom: clampedZoom }
  }
  const factor = 1 - 1 / k
  const du = factor * (anchorVb[0] - 400) / effectiveScale
  const dv = -factor * (anchorVb[1] - 150) / effectiveScale
  return {
    zoom: clampedZoom,
    target: [
      target[0] + basis.right[0] * du + basis.up[0] * dv,
      target[1] + basis.right[1] * du + basis.up[1] * dv,
      target[2] + basis.right[2] * du + basis.up[2] * dv,
    ],
  }
}
export function framePointsView(
  points3D: number[][],
  plane: string,
  orbit: readonly number[],
  baseScale: number,
  minVerticalSpanMm = 25,
): { target: [number, number, number]; zoom: number } {
  if (!points3D.length) return { target: [0, 0, 0], zoom: 1 }
  const basis = cameraBasis(plane, orbit)
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity, minW = Infinity, maxW = -Infinity
  for (const p of points3D) {
    const u = dot3(basis.right, p), v = dot3(basis.up, p), w = dot3(basis.forward, p)
    if (u < minU) minU = u; if (u > maxU) maxU = u
    if (v < minV) minV = v; if (v > maxV) maxV = v
    if (w < minW) minW = w; if (w > maxW) maxW = w
  }
  const midU = (minU + maxU) / 2, midV = (minV + maxV) / 2, midW = (minW + maxW) / 2
  const desiredScale = Math.min(700 / Math.max(maxU - minU, 1), 220 / Math.max(maxV - minV, minVerticalSpanMm))
  const maxZoom = maxZoomForBaseScale(baseScale)
  return {
    target: [
      midU * basis.right[0] + midV * basis.up[0] + midW * basis.forward[0],
      midU * basis.right[1] + midV * basis.up[1] + midW * basis.forward[1],
      midU * basis.right[2] + midV * basis.up[2] + midW * basis.forward[2],
    ],
    zoom: Math.max(MIN_LAYOUT_ZOOM, Math.min(maxZoom, desiredScale / Math.max(baseScale, 1e-9))),
  }
}
export function isSourceElement(e: Data): boolean {
  if (!record(e) || e.observation_id !== undefined) return false
  if (String(e.optical_role ?? '').toLowerCase() === 'source') return true
  if (String(e.geometry?.model_kind ?? '').toUpperCase() === 'SOURCE') return true
  return Number.isFinite(e.geometry?.emitter_radius_mm) && e.geometry.emitter_radius_mm > 0
}
export function opticsFocusPoints(elementShapes: { e: Data; parts: ElementShapePart[] }[]): number[][] {
  const valid = elementShapes.filter(({ e }) => vector(e?.pose?.position_mm, 3))
  const nonSource = valid.filter(({ e }) => !isSourceElement(e))
  const chosen = nonSource.length > 0 ? nonSource : valid
  return chosen.flatMap(({ e, parts }) => parts.length ? parts.flatMap(part => part.points) : [e.pose.position_mm])
}
export function elementPivotPoints(elementShapes: { e: Data; parts: ElementShapePart[] }[]): number[][] {
  const out: number[][] = []
  for (const { e, parts } of elementShapes) {
    if (vector(e?.pose?.position_mm, 3)) out.push(e.pose.position_mm)
    for (const part of parts) {
      if (!part.points.length) continue
      let sx = 0, sy = 0, sz = 0, n = 0
      const limit = part.points.length > 2 &&
        Math.hypot(
          part.points[0][0] - part.points[part.points.length - 1][0],
          part.points[0][1] - part.points[part.points.length - 1][1],
          part.points[0][2] - part.points[part.points.length - 1][2],
        ) <= 1e-6
        ? part.points.length - 1
        : part.points.length
      for (let i = 0; i < limit; i++) {
        const pt = part.points[i]
        sx += pt[0]; sy += pt[1]; sz += pt[2]; n++
      }
      if (n > 0) out.push([sx / n, sy / n, sz / n])
      for (const pt of part.points) out.push(pt)
    }
  }
  return out
}
export function alignOrbitTargetDepth(
  target: readonly number[],
  basis: CameraBasis,
  effectiveScale: number,
  elementPoints3D: number[][],
  rayPolylines3D: number[][][],
): [number, number, number] {
  if (!(effectiveScale > 0)) return [target[0], target[1], target[2]]
  const inViewport = (sx: number, sy: number) => sx >= -20 && sx <= 820 && sy >= -20 && sy <= 320
  const candidates: { d: number; depth: number }[] = []
  for (const p of elementPoints3D) {
    const [sx, sy] = projectWorldToViewBox(p, target, basis, effectiveScale)
    if (!inViewport(sx, sy)) continue
    candidates.push({ d: Math.hypot(sx - 400, sy - 150), depth: dot3(basis.forward, p) })
  }
  if (candidates.length > 0) {
    let dMin = Infinity
    for (const c of candidates) if (c.d < dMin) dMin = c.d
    const cutoff = dMin + 45
    let sumW = 0, sumDepth = 0
    for (const c of candidates) {
      if (c.d <= cutoff) {
        const w = 1 / (c.d * c.d + 9)
        sumW += w
        sumDepth += w * c.depth
      }
    }
    if (sumW > 0) {
      const alpha = sumDepth / sumW - dot3(basis.forward, target)
      return [
        target[0] + basis.forward[0] * alpha,
        target[1] + basis.forward[1] * alpha,
        target[2] + basis.forward[2] * alpha,
      ]
    }
  }
  const rayCandidates: { d: number; depth: number }[] = []
  for (const pts of rayPolylines3D) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1]
      const [ax, ay] = projectWorldToViewBox(a, target, basis, effectiveScale)
      const [bx, by] = projectWorldToViewBox(b, target, basis, effectiveScale)
      const abx = bx - ax, aby = by - ay, len2 = abx * abx + aby * aby
      const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((400 - ax) * abx + (150 - ay) * aby) / len2)) : 0
      const px = ax + t * abx, py = ay + t * aby
      if (!inViewport(px, py)) continue
      const q = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]
      rayCandidates.push({ d: Math.hypot(px - 400, py - 150), depth: dot3(basis.forward, q) })
    }
  }
  if (rayCandidates.length > 0) {
    let dMin = Infinity
    for (const c of rayCandidates) if (c.d < dMin) dMin = c.d
    const cutoff = dMin + 60
    let sumW = 0, sumDepth = 0
    for (const c of rayCandidates) {
      if (c.d <= cutoff) {
        const w = 1 / (c.d * c.d + 256)
        sumW += w
        sumDepth += w * c.depth
      }
    }
    if (sumW > 0) {
      const alpha = sumDepth / sumW - dot3(basis.forward, target)
      return [
        target[0] + basis.forward[0] * alpha,
        target[1] + basis.forward[1] * alpha,
        target[2] + basis.forward[2] * alpha,
      ]
    }
  }
  return [target[0], target[1], target[2]]
}
export function resolveLayoutDragAction(
  plane: string,
  dragMode: LayoutDragMode,
  button: number,
  shiftKey: boolean,
): LayoutDragMode | null {
  if (button === 1 || button === 2) return 'pan'
  if (button !== 0) return null
  if (plane !== '3D') return 'pan'
  return shiftKey ? 'pan' : dragMode
}
export function resolveSelection(scene:Data|undefined,monitor:string,path:string,crossing:number) {
 if(!validScene(scene))scene=undefined
 const monitors=Array.isArray(scene?.observation_planes)?scene.observation_planes:[], paths=Array.isArray(scene?.beam_paths)?scene.beam_paths:[]
 return {monitors,paths,selectedMonitor:monitors.find((m:Data)=>m.observation_id===monitor)?.observation_id??monitors[0]?.observation_id,
 selectedPath:paths.find((p:Data)=>p.path_id===path)?.path_id??paths[0]?.path_id,
 validCrossing:Number.isInteger(crossing)&&crossing>=0&&crossing<=100}
}
export function OpticalLayout({
  report,
  projectText,
  selectedId,
  bridge,
  theme = 'dark',
  onSelect,
  onLog,
  defaultShowEnvelope = false,
}: {
  report: Data | null
  projectText?: string
  selectedId?: string
  bridge?: ProjectBridge
  theme?: 'light' | 'dark'
  onSelect: (id: string) => void
  onLog?: (msg: string) => void
  defaultShowEnvelope?: boolean
}) {
  const { t } = useI18n()
  const docConfigs: string[] = useMemo(() => {
    if (!projectText) return []
    try {
      const parsed = JSON.parse(projectText)
      return Array.isArray(parsed?.configurations)
        ? parsed.configurations.map((c: any) => String(c?.configuration_id ?? '')).filter(Boolean)
        : []
    } catch {
      return []
    }
  }, [projectText])

  const runConfigs: string[] = Array.isArray(report?.runConfigurations) ? report.runConfigurations : []
  const configOptions = runConfigs.length > 0 ? runConfigs : docConfigs
  const [runConfig, setRunConfig] = useState('')
  const selectedRunConfig = configOptions.includes(runConfig)
    ? runConfig
    : (report?.activeConfiguration ?? configOptions[0] ?? '')
  const activeScience = (selectedRunConfig && report?.configurationScience?.[selectedRunConfig]) || report?.science
  const scene = activeScience?.['optical_scene.json']
  const hasValidScene = Boolean(scene && scene.schema === 'opensci.optical_simulation_scene' && scene.schema_version === '3.0' && validScene(scene))

  const prototypeModel = useMemo(
    () =>
      projectText
        ? buildPrototypeLayout(projectText, {
            configurationId: selectedRunConfig || null,
            engineSection: activeScience?.['prototype_section.json'],
            scene: hasValidScene ? scene : undefined,
          })
        : null,
    [projectText, selectedRunConfig, activeScience, hasValidScene, scene],
  )

  const multiConfigStack = useMemo(
    () =>
      projectText && configOptions.length > 1
        ? buildMultiConfigStack(projectText, { configurationScience: report?.configurationScience })
        : null,
    [projectText, configOptions.length, report?.configurationScience],
  )

  const hasPrototype = Boolean(prototypeModel?.available)
  const hasMultiConfig = Boolean(multiConfigStack?.available && multiConfigStack.configurations.length > 1)

  const [plane, setPlane] = useState<string>(() => (hasPrototype ? 'prototype' : 'XY'))
  const [glbCache, setGlbCache] = useState<{ key: string; base64: string | null; loading: boolean; error: string | null }>({
    key: '',
    base64: null,
    loading: false,
    error: null,
  })
  const [protoZoom, setProtoZoom] = useState(1)
  const [protoPan, setProtoPan] = useState<[number, number]>([0, 0])
  const [showDimensions, setShowDimensions] = useState(true)
  const [showCallouts, setShowCallouts] = useState(true)
  const [showRays, setShowRays] = useState(true)

  const [view, setView] = useState<{ zoom: number; target: [number, number, number] | null }>({ zoom: 1, target: null })
  const [orbit, setOrbit] = useState<[number, number]>(DEFAULT_ORBIT)
  const [dragMode, setDragMode] = useState<LayoutDragMode>('orbit')
  const [showEnvelope, setShowEnvelope] = useState(defaultShowEnvelope)
  const { zoom, target } = view

  const svgRef = useRef<SVGSVGElement | null>(null)
  const dragRef = useRef<{
    pointerId: number
    action: LayoutDragMode
    startX: number
    startY: number
    lastX: number
    lastY: number
    captured: boolean
    depthAligned: boolean
    removeWindowListeners?: () => void
  } | null>(null)
  const suppressClickRef = useRef(false)
  const suppressResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wheelHandlerRef = useRef<(ev: WheelEvent) => void>(() => {})
  const pointerMoveHandlerRef = useRef<(ev: PointerEvent) => void>(() => {})

  const clearSuppressTimer = () => {
    if (suppressResetTimerRef.current !== null) {
      clearTimeout(suppressResetTimerRef.current)
      suppressResetTimerRef.current = null
    }
  }

  const cleanupDrag = (svg?: SVGSVGElement | null) => {
    const active = dragRef.current
    if (active) {
      active.removeWindowListeners?.()
      if (svg && active.captured) {
        try {
          if (svg.hasPointerCapture(active.pointerId)) svg.releasePointerCapture(active.pointerId)
        } catch {}
      }
      dragRef.current = null
      if (suppressClickRef.current) {
        clearSuppressTimer()
        suppressResetTimerRef.current = setTimeout(() => {
          suppressClickRef.current = false
          suppressResetTimerRef.current = null
        }, 0)
      }
    }
    if (svg) delete svg.dataset.dragging
  }

  useEffect(() => () => {
    clearSuppressTimer()
    cleanupDrag(svgRef.current)
  }, [])

  useEffect(() => {
    if (!report) {
      setView({ zoom: 1, target: null })
      setOrbit(DEFAULT_ORBIT)
    }
  }, [report])

  const prevHasPrototype = useRef(hasPrototype)
  useEffect(() => {
    if (hasPrototype && !prevHasPrototype.current) {
      setPlane('prototype')
      setProtoZoom(1)
      setProtoPan([0, 0])
    } else if (!hasPrototype && (plane === 'prototype' || plane === 'multiconfig')) {
      setPlane('XY')
    }
    prevHasPrototype.current = hasPrototype
  }, [hasPrototype, plane])

  const effectivePlane =
    plane === 'multiconfig' && !hasMultiConfig
      ? (hasPrototype ? 'prototype' : 'XY')
      : plane === 'prototype' && !hasPrototype
        ? 'XY'
        : plane === 'glb' && !report?.taskId
          ? (hasPrototype ? 'prototype' : 'XY')
          : plane
  const isSceneMode = effectivePlane !== 'prototype' && effectivePlane !== 'multiconfig' && effectivePlane !== 'glb'
  const scenePlane = effectivePlane === 'XZ' || effectivePlane === '3D' ? effectivePlane : 'XY'

  const glbRequestKey = report?.taskId ? `${report.taskId}::${selectedRunConfig || 'default'}` : ''
  const glbCacheRef = useRef(glbCache)
  glbCacheRef.current = glbCache
  useEffect(() => {
    if (effectivePlane !== 'glb' || !bridge || !report?.taskId || !glbRequestKey) return
    const cached = glbCacheRef.current
    if (cached.key === glbRequestKey && (cached.base64 || cached.error)) return
    let active = true
    setGlbCache({ key: glbRequestKey, base64: null, loading: true, error: null })
    const loadGlb = async () => {
      const req: any = {
        taskId: report.taskId,
        kind: 'glb-scene',
        ...(runConfigs.length && selectedRunConfig ? { configuration: selectedRunConfig } : {}),
      }
      let res = await bridge.analyze(req)
      for (let attempt = 0; res.status === 'error' && res.code === 'BUSY' && attempt < 12; attempt++) {
        await new Promise(r => setTimeout(r, 90))
        if (!active) return
        res = await bridge.analyze(req)
      }
      if (!active) return
      if (res.status === 'ok') {
        const val = res.value as any
        const b64 = typeof val?.data?.glbBase64 === 'string' ? val.data.glbBase64 : null
        setGlbCache({
          key: glbRequestKey,
          base64: b64,
          loading: false,
          error: b64 ? null : String(val?.error ?? 'optical_scene.glb unavailable.'),
        })
      } else {
        setGlbCache({ key: glbRequestKey, base64: null, loading: false, error: res.message })
      }
    }
    void loadGlb()
    return () => { active = false }
  }, [effectivePlane, bridge, report?.taskId, glbRequestKey, runConfigs.length, selectedRunConfig])

  const nativeLines = hasValidScene ? sceneLines(scene) : []
  const elements = hasValidScene ? [...(scene.elements ?? []), ...(scene.observation_planes ?? [])].slice(0, 512) : []
  const envelopeAvailable = hasValidScene && elements.some(e => hasUnitEnvelope(e, scenePlane, orbit))
  const activeEnvelope = showEnvelope && envelopeAvailable
  const labels = { observation: t('layout.observation'), envelope: t('layout.unitEnvelope') }
  const elementShapes = hasValidScene ? elements.map(e => ({ e, parts: elementOutlines(e, scenePlane, orbit, activeEnvelope, labels) })) : []
  const elementWorldPoints = elementShapes.flatMap(({ e, parts }) => parts.length ? parts.flatMap(part => part.points) : (vector(e?.pose?.position_mm, 3) ? [e.pose.position_mm] : []))
  const pivotCandidates = hasValidScene ? elementPivotPoints(elementShapes) : []
  const rawRayPoints = nativeLines.flatMap(l => l.points)
  let framingRayPoints = rawRayPoints
  if (elementWorldPoints.length > 0 && rawRayPoints.length > 0) {
    let eMinX = Infinity, eMaxX = -Infinity, eMinY = Infinity, eMaxY = -Infinity, eMinZ = Infinity, eMaxZ = -Infinity
    for (const p of elementWorldPoints) {
      if (p[0] < eMinX) eMinX = p[0]; if (p[0] > eMaxX) eMaxX = p[0]
      if (p[1] < eMinY) eMinY = p[1]; if (p[1] > eMaxY) eMaxY = p[1]
      if (p[2] < eMinZ) eMinZ = p[2]; if (p[2] > eMaxZ) eMaxZ = p[2]
    }
    const eSpan = Math.max(10, eMaxX - eMinX, eMaxY - eMinY, eMaxZ - eMinZ)
    const pad = eSpan * 2.0
    framingRayPoints = rawRayPoints.filter(
      p => p[0] >= eMinX - pad && p[0] <= eMaxX + pad && p[1] >= eMinY - pad && p[1] <= eMaxY + pad && p[2] >= eMinZ - pad && p[2] <= eMaxZ + pad,
    )
  }
  const worldPoints = framingRayPoints.concat(elementWorldPoints)
  const hasSvg = hasValidScene && worldPoints.length > 0

  const { defaultTarget, baseScale } = hasSvg ? defaultSceneFraming(worldPoints, scenePlane) : { defaultTarget: [0, 0, 0] as [number, number, number], baseScale: 1 }
  const maxZoom = maxZoomForBaseScale(baseScale)
  const basis = cameraBasis(scenePlane, orbit)
  const activeTarget = target ?? defaultTarget
  const effectiveScale = baseScale * zoom

  wheelHandlerRef.current = (ev: WheelEvent) => {
    const svg = svgRef.current
    if (!svg || !hasSvg || !isSceneMode) return
    ev.preventDefault()
    const rect = svg.getBoundingClientRect()
    const anchor = clientToViewBoxPoint(ev.clientX, ev.clientY, rect)
    const step = ev.deltaMode === 1 ? ev.deltaY * 24 : ev.deltaMode === 2 ? ev.deltaY * 240 : ev.deltaY
    const clampedStep = Math.max(-240, Math.min(240, step))
    const factor = Math.exp(-clampedStep * 0.0025)
    if (!Number.isFinite(factor) || Math.abs(factor - 1) <= 1e-6) return
    setView(prev => {
      const curTarget = prev.target ?? defaultTarget
      const next = zoomCameraTarget(curTarget, prev.zoom, prev.zoom * factor, baseScale, basis, anchor)
      return { zoom: next.zoom, target: next.target }
    })
  }

  pointerMoveHandlerRef.current = (ev: PointerEvent) => {
    const drag = dragRef.current
    const svg = svgRef.current
    if (!drag || !svg || drag.pointerId !== ev.pointerId) return
    if (ev.pointerType === 'mouse' && ev.buttons === 0) {
      cleanupDrag(svg)
      return
    }
    if (!drag.captured) {
      if (Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) < DRAG_CAPTURE_THRESHOLD_PX) return
      try {
        svg.setPointerCapture(ev.pointerId)
      } catch {}
      drag.captured = true
      suppressClickRef.current = true
      svg.dataset.dragging = 'true'
      try { window.getSelection?.()?.removeAllRanges() } catch {}
    }
    ev.preventDefault()
    const dx = ev.clientX - drag.lastX, dy = ev.clientY - drag.lastY
    drag.lastX = ev.clientX
    drag.lastY = ev.clientY
    const liveAction: LayoutDragMode = scenePlane === '3D' && drag.action === 'orbit' && ev.shiftKey ? 'pan' : drag.action
    if (liveAction === 'orbit' && scenePlane === '3D') {
      if (!drag.depthAligned && target !== null) {
        drag.depthAligned = true
        setView(prev => {
          const curTarget = prev.target ?? defaultTarget
          const curScale = baseScale * prev.zoom
          return {
            zoom: prev.zoom,
            target: alignOrbitTargetDepth(curTarget, basis, curScale, pivotCandidates, nativeLines.map(l => l.points)),
          }
        })
      }
      setOrbit(o => [o[0] + dx * 0.01, Math.max(-Math.PI / 2, Math.min(Math.PI / 2, o[1] + dy * 0.01))])
    } else {
      const delta = viewBoxDragDelta(dx, dy, svg.clientWidth, svg.clientHeight)
      setView(prev => ({
        zoom: prev.zoom,
        target: panCameraTarget(prev.target ?? defaultTarget, basis, baseScale * prev.zoom, delta),
      }))
    }
  }

  useEffect(() => {
    const svg = svgRef.current
    if (!svg || !hasSvg || !isSceneMode) return
    const onWheel = (ev: WheelEvent) => wheelHandlerRef.current(ev)
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [hasSvg, isSceneMode])

  const handlePlaneChange = (nextPlane: string) => {
    if (nextPlane === effectivePlane) return
    cleanupDrag(svgRef.current)
    if (isSceneMode && (nextPlane === 'XY' || nextPlane === 'XZ' || nextPlane === '3D') && hasSvg && target !== null) {
      const aligned = alignOrbitTargetDepth(activeTarget, basis, effectiveScale, pivotCandidates, nativeLines.map(l => l.points))
      const nextFraming = defaultSceneFraming(worldPoints, nextPlane)
      const nextMax = maxZoomForBaseScale(nextFraming.baseScale)
      const preservedZoom = Math.max(MIN_LAYOUT_ZOOM, Math.min(nextMax, effectiveScale / Math.max(nextFraming.baseScale, 1e-9)))
      setView({ target: aligned, zoom: preservedZoom })
    }
    setPlane(nextPlane)
  }

  const exportLayoutSvg = async (multi: boolean) => {
    if (!bridge) return
    const res = await bridge.exportAnalysis({
      kind: 'layoutSvg',
      ...(selectedRunConfig ? { configuration: selectedRunConfig } : {}),
      multiConfig: multi,
      theme: theme === 'dark' ? 'dark' : 'light',
      showDimensions,
      showCallouts,
      showRays,
    })
    if (res.status === 'error') onLog?.(res.message)
    else onLog?.(t('science.exportComplete'))
  }

  if (effectivePlane === 'prototype' && prototypeModel) {
    const protoSpanZ = Math.max(1e-3, prototypeModel.bounds.zMax - prototypeModel.bounds.zMin)
    const protoSpanT = Math.max(1e-3, prototypeModel.bounds.tMax - prototypeModel.bounds.tMin)
    const protoBaseScale = Math.min(764 / protoSpanZ, 220 / protoSpanT)
    const protoMaxZoom = Math.max(128, Math.min(100_000, Math.ceil(4000 / Math.max(1e-6, protoBaseScale))))
    const handleProtoWheelZoom = (factor: number, anchor: [number, number], size: [number, number]) => {
      const nextZoom = Math.max(0.1, Math.min(protoMaxZoom, protoZoom * factor))
      const ratio = nextZoom / Math.max(1e-9, protoZoom)
      if (Math.abs(ratio - 1) <= 1e-6) return
      const [ax, ay] = anchor
      const [w, h] = size
      setProtoZoom(nextZoom)
      setProtoPan(prev => [
        ax - w / 2 - (ax - w / 2 - prev[0]) * ratio,
        ay - h / 2 - (ay - h / 2 - prev[1]) * ratio,
      ])
    }
    return (
      <>
        <div className="plot-controls">
          {configOptions.length > 0 && (
            <label>
              {t('science.runConfiguration')}{' '}
              <select aria-label={t('science.runConfiguration')} value={selectedRunConfig} onChange={e => setRunConfig(e.target.value)}>
                {configOptions.map(id => <option key={id} value={id}>{id}</option>)}
              </select>
            </label>
          )}
          <select aria-label={t('layout.projection')} value={effectivePlane} onChange={e => handlePlaneChange(e.target.value)}>
            <option value="prototype">{t('layout.modePrototype')}</option>
            {hasMultiConfig && <option value="multiconfig">{t('layout.modeMultiConfig')}</option>}
            <option value="XY">XY</option>
            <option value="XZ">XZ</option>
            <option value="3D">3D</option>
            {report?.taskId && <option value="glb">{t('p3.modeGlb')}</option>}
          </select>
          <button type="button" onClick={() => setProtoZoom(z => Math.min(protoMaxZoom, z * 1.5))}>{t('layout.zoomIn')} </button>
          <button type="button" onClick={() => setProtoZoom(z => Math.max(0.1, z / 1.5))}>{t('layout.zoomOut')} </button>
          <button type="button" onClick={() => { setProtoZoom(1); setProtoPan([0, 0]) }}>{t('layout.fit')} </button>
          <label className="plot-toggle">
            <input type="checkbox" checked={showDimensions} onChange={e => setShowDimensions(e.target.checked)} />
            {t('layout.showDimensions')}
          </label>
          <label className="plot-toggle">
            <input type="checkbox" checked={showCallouts} onChange={e => setShowCallouts(e.target.checked)} />
            {t('layout.showCallouts')}
          </label>
          <label className="plot-toggle">
            <input type="checkbox" checked={showRays} onChange={e => setShowRays(e.target.checked)} />
            {t('layout.showRays')}
          </label>
          {bridge && (
            <button type="button" onClick={() => void exportLayoutSvg(false)}>{t('layout.exportSvg')}</button>
          )}
        </div>
        <PrototypeSectionCanvas
          model={prototypeModel}
          selectedId={selectedId}
          onSelect={onSelect}
          zoom={protoZoom}
          pan={protoPan}
          onPanChange={setProtoPan}
          onWheelZoom={handleProtoWheelZoom}
          showDimensions={showDimensions}
          showCallouts={showCallouts}
          showRays={showRays}
        />
        <p className="source-note">{t('layout.prototypeNote')}</p>
      </>
    )
  }

  if (effectivePlane === 'multiconfig' && multiConfigStack) {
    return (
      <>
        <div className="plot-controls">
          <select aria-label={t('layout.projection')} value={effectivePlane} onChange={e => handlePlaneChange(e.target.value)}>
            <option value="prototype">{t('layout.modePrototype')}</option>
            <option value="multiconfig">{t('layout.modeMultiConfig')}</option>
            <option value="XY">XY</option>
            <option value="XZ">XZ</option>
            <option value="3D">3D</option>
            {report?.taskId && <option value="glb">{t('p3.modeGlb')}</option>}
          </select>
          {bridge && (
            <button type="button" onClick={() => void exportLayoutSvg(true)}>{t('layout.exportSvg')}</button>
          )}
        </div>
        <MultiConfigStackCanvas
          stack={multiConfigStack}
          onSelectConfig={cfgId => { setRunConfig(cfgId); setPlane('prototype') }}
          onSelectElement={onSelect}
        />
        <p className="source-note">{t('layout.prototypeNote')}</p>
      </>
    )
  }

  if (effectivePlane === 'glb' && report?.taskId) {
    return (
      <>
        <div className="plot-controls">
          {runConfigs.length > 0 && (
            <label>
              {t('science.runConfiguration')}{' '}
              <select aria-label={t('science.runConfiguration')} value={selectedRunConfig} onChange={e => setRunConfig(e.target.value)}>
                {runConfigs.map(id => <option key={id} value={id}>{id}</option>)}
              </select>
            </label>
          )}
          <select aria-label={t('layout.projection')} value={effectivePlane} onChange={e => handlePlaneChange(e.target.value)}>
            {hasPrototype && <option value="prototype">{t('layout.modePrototype')}</option>}
            {hasMultiConfig && <option value="multiconfig">{t('layout.modeMultiConfig')}</option>}
            <option value="XY">XY</option>
            <option value="XZ">XZ</option>
            <option value="3D">3D</option>
            <option value="glb">{t('p3.modeGlb')}</option>
          </select>
        </div>
        <GlbSolidViewer
          glbBase64={glbCache.key === glbRequestKey ? glbCache.base64 : null}
          loading={glbCache.key !== glbRequestKey || glbCache.loading}
          error={glbCache.key === glbRequestKey ? glbCache.error : null}
          beamLines={nativeLines}
          selectedId={selectedId}
          theme={theme}
          onSelect={onSelect}
        />
        <p className="source-note">{t('p3.glbNote')}</p>
      </>
    )
  }

  if (!hasValidScene) {
    return (
      <>
        {hasPrototype && (
          <div className="plot-controls">
            <select aria-label={t('layout.projection')} value={effectivePlane} onChange={e => handlePlaneChange(e.target.value)}>
              <option value="prototype">{t('layout.modePrototype')}</option>
              {hasMultiConfig && <option value="multiconfig">{t('layout.modeMultiConfig')}</option>}
              <option value="XY">XY</option>
              <option value="XZ">XZ</option>
              <option value="3D">3D</option>
            </select>
          </div>
        )}
        <p className="source-note">{t('layout.noScene')} {report?.scienceErrors?.join(' ')}</p>
      </>
    )
  }
  if (!worldPoints.length) return <p>{t('layout.noGeometry')} </p>

  const screen = (p: readonly number[]) => projectWorldToViewBox(p, activeTarget, basis, effectiveScale)
  const focusPoints = opticsFocusPoints(elementShapes)

  const applyButtonZoom = (factor: number) => {
    setView(prev => {
      const curTarget = prev.target ?? defaultTarget
      const next = zoomCameraTarget(curTarget, prev.zoom, prev.zoom * factor, baseScale, basis, [400, 150])
      return {
        zoom: next.zoom,
        target: prev.target === null && Math.abs(next.zoom - 1) <= 1e-9 ? null : next.target,
      }
    })
  }

  const fitAll = () => {
    if (scenePlane !== '3D' || (Math.abs(orbit[0] - DEFAULT_ORBIT[0]) <= 1e-9 && Math.abs(orbit[1] - DEFAULT_ORBIT[1]) <= 1e-9)) {
      setView({ zoom: 1, target: null })
      return
    }
    const framed = framePointsView(worldPoints, scenePlane, orbit, baseScale, 25)
    setView({ target: framed.target, zoom: framed.zoom })
  }

  const focusOptics = () => {
    const pts = focusPoints.length > 0 ? focusPoints : worldPoints
    const framed = framePointsView(pts, scenePlane, orbit, baseScale, 4)
    setView({ target: framed.target, zoom: framed.zoom })
  }

  return (
    <>
      <div className="plot-controls">
        {runConfigs.length > 0 && (
          <label>{t('science.runConfiguration')}{' '}
            <select aria-label={t('science.runConfiguration')} value={selectedRunConfig} onChange={e => setRunConfig(e.target.value)}>
              {runConfigs.map(id => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
        )}
        <select aria-label={t('layout.projection')} value={scenePlane} onChange={e => handlePlaneChange(e.target.value)}>
          {hasPrototype && <option value="prototype">{t('layout.modePrototype')}</option>}
          {hasMultiConfig && <option value="multiconfig">{t('layout.modeMultiConfig')}</option>}
          <option value="XY">XY</option>
          <option value="XZ">XZ</option>
          <option value="3D">3D</option>
          {report?.taskId && <option value="glb">{t('p3.modeGlb')}</option>}
        </select>
        {scenePlane === '3D' && (
          <div className="plot-mode-group" role="group" aria-label={t('layout.dragMode')}>
            <button type="button" aria-pressed={dragMode === 'orbit'} onClick={() => setDragMode('orbit')}>{t('layout.modeOrbit')}</button>
            <button type="button" aria-pressed={dragMode === 'pan'} onClick={() => setDragMode('pan')}>{t('layout.modePan')}</button>
          </div>
        )}
        <button type="button" disabled={zoom >= maxZoom} onClick={() => applyButtonZoom(1.5)}>{t('layout.zoomIn')} </button>
        <button type="button" disabled={zoom <= MIN_LAYOUT_ZOOM} onClick={() => applyButtonZoom(1 / 1.5)}>{t('layout.zoomOut')} </button>
        <button type="button" onClick={fitAll}>{t('layout.fit')} </button>
        {focusPoints.length > 0 && (
          <button type="button" title={t('layout.focusOpticsTitle')} onClick={focusOptics}>{t('layout.focusOptics')}</button>
        )}
        <label className="plot-toggle">
          <input type="checkbox" checked={activeEnvelope} disabled={!envelopeAvailable} onChange={e => setShowEnvelope(e.target.checked)} />
          {t('layout.showEnvelope')}
        </label>
      </div>
      <svg
        ref={svgRef}
        className="optics-svg"
        viewBox="0 0 800 300"
        aria-label={t('layout.label', { plane: scenePlane })}
        onContextMenu={e => e.preventDefault()}
        onDragStart={e => e.preventDefault()}
        onClickCapture={e => {
          if (suppressClickRef.current) {
            clearSuppressTimer()
            suppressClickRef.current = false
            e.stopPropagation()
            e.preventDefault()
          }
        }}
        onPointerDown={e => {
          const action = resolveLayoutDragAction(scenePlane, dragMode, e.button, e.shiftKey)
          if (!action) return
          e.preventDefault()
          const svg = e.currentTarget
          const pointerId = e.pointerId
          cleanupDrag(svg)
          clearSuppressTimer()
          suppressClickRef.current = false
          const preventSelect = (ev: Event) => ev.preventDefault()
          const onWindowPointerMove = (ev: PointerEvent) => pointerMoveHandlerRef.current(ev)
          const onWindowPointerEnd = (ev: PointerEvent) => {
            if (ev.pointerId === pointerId) cleanupDrag(svg)
          }
          const onWindowBlur = () => cleanupDrag(svg)
          const onVisibilityChange = () => {
            if (document.hidden) cleanupDrag(svg)
          }
          window.addEventListener('selectstart', preventSelect)
          window.addEventListener('pointermove', onWindowPointerMove)
          window.addEventListener('pointerup', onWindowPointerEnd, true)
          window.addEventListener('pointercancel', onWindowPointerEnd, true)
          window.addEventListener('blur', onWindowBlur)
          document.addEventListener('visibilitychange', onVisibilityChange)
          let captured = false
          if (e.button !== 0) {
            try {
              svg.setPointerCapture(pointerId)
              captured = true
              svg.dataset.dragging = 'true'
            } catch {}
          }
          dragRef.current = {
            pointerId,
            action,
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            captured,
            depthAligned: false,
            removeWindowListeners: () => {
              window.removeEventListener('selectstart', preventSelect)
              window.removeEventListener('pointermove', onWindowPointerMove)
              window.removeEventListener('pointerup', onWindowPointerEnd, true)
              window.removeEventListener('pointercancel', onWindowPointerEnd, true)
              window.removeEventListener('blur', onWindowBlur)
              document.removeEventListener('visibilitychange', onVisibilityChange)
            },
          }
        }}
        onPointerUp={e => cleanupDrag(e.currentTarget)}
        onPointerCancel={e => cleanupDrag(e.currentTarget)}
        onLostPointerCapture={e => cleanupDrag(e.currentTarget)}
      >
        <g>
          {nativeLines.map(l => (
            <polyline key={l.id} className={`ray-${l.kind}`} points={l.points.map(p => screen(p).join(',')).join(' ')} fill="none" vectorEffect="non-scaling-stroke">
              <title>{t('layout.points', { id: l.id })}</title>
            </polyline>
          ))}
          {elementShapes.map(({ e, parts }, i) => {
            const p = e.pose?.position_mm, q = e.pose?.quaternion_wxyz
            if (!p || !q) return null
            const [x, y] = screen(p)
            return (
              <g key={i} onClick={() => onSelect(e.element_id ?? e.observation_id)} className="layout-element">
                <title>{`${e.label ?? e.element_id ?? e.observation_id ?? ''} · ${e.geometry?.basis ?? t('layout.observation')}`}</title>
                {parts.length ? parts.map(part => (
                  <polyline key={part.id} className={part.kind === 'envelope' ? 'optic-envelope' : 'optic-outline'} points={part.points.map(v => screen(v).join(',')).join(' ')} fill="none" vectorEffect="non-scaling-stroke">
                    <title>{part.title}</title>
                  </polyline>
                )) : <circle cx={x} cy={y} r={3} />}
                <text x={x + 4} y={y - 18} fontSize={12}>{e.element_id ?? e.observation_id}{!parts.length ? t('layout.placeholder') : ''}</text>
              </g>
            )
          })}
        </g>
        <text className="optics-hud-text" x="10" y="288">
          {t(scenePlane === '3D' ? (dragMode === 'pan' ? 'layout.orbitPanModeHelp' : 'layout.orbitHelp') : 'layout.panHelp', { plane: scenePlane })}
        </text>
      </svg>
      <p className="source-note">{t('layout.note')} </p>
    </>
  )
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

export interface AnalysisQueryBuildInput {
  taskId: string
  kind: string
  configuration?: string
  monitor?: string
  path?: string
  crossing?: number
  sensor?: Data
  chromatic?: Data
  stop?: string
  focalNa: number
  focalEflMm: number
  focalWlNm: number
  focalMode: 'uniform' | 'handoff'
  focalPol: 'UNPOLARIZED' | 'LINEAR_X' | 'CIRCULAR_RIGHT'
  chartKind: 'siemens_star' | 'usaf_bars' | 'point_grid'
  handoffElement?: string
}

export function buildAnalysisQueryRequest(input: AnalysisQueryBuildInput): Parameters<ProjectBridge['analyze']>[0] {
  const { kind } = input
  const needsMonitor = [
    'rays',
    'wavefront',
    'readings',
    'sensor-imaging',
    'chromatic-aberration',
    'imaging',
    'ray-fans',
    'ghosts',
    'field-aberrations',
    'through-focus-imaging',
    'image-simulate',
    'handoff',
  ].includes(kind) || (kind === 'focal-field' && input.focalMode === 'handoff')

  const request: Data = {
    taskId: input.taskId,
    kind,
    ...(input.configuration ? { configuration: input.configuration } : {}),
  }
  if (needsMonitor && input.monitor) request.monitor = input.monitor
  if (['rays', 'wavefront'].includes(kind)) {
    if (input.path) request.path = input.path
    if (input.crossing !== undefined) request.crossing = input.crossing
  }
  if (kind === 'sensor-imaging') {
    Object.assign(request, { sensor: input.sensor, ...(input.stop ? { stop: input.stop } : {}) })
  }
  if (kind === 'chromatic-aberration') {
    Object.assign(request, { chromatic: input.chromatic, ...(input.stop ? { stop: input.stop } : {}) })
  }
  if (kind === 'focal-field') {
    request.focalField = {
      mode: input.focalMode,
      wavelength_nm: input.focalWlNm,
      numerical_aperture: input.focalNa,
      focal_length_mm: input.focalEflMm,
      ...(input.focalMode === 'uniform' ? { power_w: 1.0, polarization: input.focalPol } : {}),
    }
  }
  if (kind === 'image-simulate') {
    request.imageSim = {
      preset: input.chartKind,
      field_width_deg: 12,
      field_height_deg: 12,
      resolution_px: 72,
      pixel_pitch_mm: 0.05,
      launch_grid: 24,
      exposure: 1.0,
    }
  }
  if (kind === 'handoff' && input.handoffElement?.trim()) {
    request.element = input.handoffElement.trim()
  }
  return request as Parameters<ProjectBridge['analyze']>[0]
}

export function ScienceAnalysis({
  projectKey,
  projectText,
  hasProject = false,
  report,
  externalAnalysis,
  externalTolerance,
  externalDfx,
  bridge,
  theme = 'dark',
  busy,
  onBusy,
  onLog,
  onEnsureReport,
}: {
  projectKey?: string
  projectText?: string
  hasProject?: boolean
  report: Data | null
  externalAnalysis?: Data | null
  externalTolerance?: ToleranceNormalizedReport | null
  externalDfx?: DfxNormalizedReport | null
  bridge?: ProjectBridge
  theme?: 'light' | 'dark'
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
  const [view, setView] = useState(() => (externalDfx?.taskId ? 'dfx' : externalTolerance?.taskId ? 'tolerance' : 'overview'))
  const [sensor, setSensor] = useState(defaultSensor)
  const [chromatic, setChromatic] = useState(defaultChromatic)
  const [sensorFocus, setSensorFocus] = useState<SensorChartFocus>('all')
  const [stop, setStop] = useState('')
  const [runConfig, setRunConfig] = useState('')
  const [paramsOpen, setParamsOpen] = useState(false)
  const [runningChart, setRunningChart] = useState(false)
  const [focalNa, setFocalNa] = useState(0.75)
  const [focalEflMm, setFocalEflMm] = useState(3.0)
  const [focalWlNm, setFocalWlNm] = useState(532)
  const [focalMode, setFocalMode] = useState<'uniform' | 'handoff'>('uniform')
  const [focalPol, setFocalPol] = useState<'UNPOLARIZED' | 'LINEAR_X' | 'CIRCULAR_RIGHT'>('LINEAR_X')
  const [chartKind, setChartKind] = useState<'siemens_star' | 'usaf_bars' | 'point_grid'>('siemens_star')
  const [handoffElement, setHandoffElement] = useState('')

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

  useEffect(() => {
    if (!externalTolerance || !externalTolerance.taskId) return
    setView('tolerance')
  }, [externalTolerance])

  useEffect(() => {
    if (!externalDfx || !externalDfx.taskId) return
    setView('dfx')
  }, [externalDfx])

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

  const needsMonitor = [
    'rays',
    'wavefront',
    'readings',
    'sensor-imaging',
    'chromatic-aberration',
    'imaging',
    'ray-fans',
    'ghosts',
    'field-aberrations',
    'through-focus-imaging',
    'image-simulate',
    'handoff',
  ].includes(kind)
  const optionalFocalMonitor = kind === 'focal-field' && focalMode === 'handoff'
  const scene = activeScience?.['optical_scene.json']
  const { monitors, paths, selectedMonitor, selectedPath, validCrossing } = resolveSelection(scene, monitor, path, crossing)
  const selectionValid = ((!needsMonitor && !optionalFocalMonitor) || !!selectedMonitor) && (!['rays', 'wavefront'].includes(kind) || (!!selectedPath && validCrossing))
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
      const tNeedsMonitor = [
        'rays',
        'wavefront',
        'readings',
        'sensor-imaging',
        'chromatic-aberration',
        'imaging',
        'ray-fans',
        'ghosts',
        'field-aberrations',
        'through-focus-imaging',
        'image-simulate',
        'handoff',
      ].includes(targetKind) || (targetKind === 'focal-field' && focalMode === 'handoff')
      const tValid = (!tNeedsMonitor || !!resolved.selectedMonitor) && (!['rays', 'wavefront'].includes(targetKind) || (!!resolved.selectedPath && resolved.validCrossing))
      if (!tValid) return

      const effectiveStop = stopOverride !== undefined ? stopOverride : stop
      const request = buildAnalysisQueryRequest({
        taskId: targetReport.taskId,
        kind: targetKind,
        ...(tRunConfigs.length && tConfig ? { configuration: tConfig } : {}),
        monitor: resolved.selectedMonitor,
        path: resolved.selectedPath,
        crossing,
        sensor,
        chromatic,
        stop: effectiveStop,
        focalNa,
        focalEflMm,
        focalWlNm,
        focalMode,
        focalPol,
        chartKind,
        handoffElement,
      })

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
    if (nextKind === 'tolerance') {
      setView('tolerance')
      return
    }
    if (nextKind === 'dfx') {
      setView('dfx')
      return
    }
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

  const analysisOptions = [
    'describe',
    'power-budget',
    'targets',
    'readings',
    'rays',
    'wavefront',
    'sensor-imaging',
    'chromatic-aberration',
    'imaging',
    'through-focus-imaging',
    'field-aberrations',
    'focal-field',
    'image-simulate',
    'ray-fans',
    'ghosts',
    'handoff',
  ] as const
  const kindLabelKeys = {
    describe: 'science.describe',
    'power-budget': 'science.powerBudget',
    targets: 'science.targets',
    readings: 'science.readings',
    rays: 'science.rays',
    wavefront: 'science.wavefront',
    'sensor-imaging': 'science.sensorImaging',
    'chromatic-aberration': 'science.chromaticAberration',
    imaging: 'science.imaging',
    'through-focus-imaging': 'science.throughFocus',
    'field-aberrations': 'science.fieldAberrations',
    'focal-field': 'science.focalField',
    'image-simulate': 'science.imageSimulate',
    'ray-fans': 'science.rayFans',
    ghosts: 'science.ghosts',
    handoff: 'science.handoff',
  } as const
  const hasVisualPlot = current && [
    'sensor-imaging',
    'chromatic-aberration',
    'rays',
    'wavefront',
    'imaging',
    'through-focus-imaging',
    'field-aberrations',
    'focal-field',
    'image-simulate',
    'ray-fans',
    'ghosts',
    'handoff',
  ].includes(current.request.kind)
  const svgExportSupported = current && [
    'sensor-imaging',
    'chromatic-aberration',
    'imaging',
    'through-focus-imaging',
    'field-aberrations',
    'focal-field',
    'ray-fans',
    'ghosts',
  ].includes(current.request.kind)
  const stopCandidates = stopCandidatesFromScene(scene)
  const showStopSuggestions = !!current?.error && ['sensor-imaging', 'chromatic-aberration'].includes(current.request.kind) && !stop && stopCandidates.length > 0 && /stop/i.test(String(current.error))

  return (
    <>
      <div className="tabs" role="tablist">
        {(['overview', 'query', 'tolerance', 'dfx', 'compare', 'results'] as const).map(v => (
          <button type="button" role="tab" key={v} onClick={() => setView(v)} aria-selected={view === v}>
            {t(({ overview: 'science.overview', query: 'science.query', tolerance: 'science.quickTolerance', dfx: 'science.quickDfx', compare: 'science.compareTab', results: 'science.results' } as const)[v])}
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
            const active = item.kind === 'tolerance'
              ? view === 'tolerance'
              : item.kind === 'dfx'
                ? view === 'dfx'
                : view !== 'tolerance' && view !== 'dfx' && (item.kind === 'sensor-imaging'
                    ? (kind === 'sensor-imaging' && (sensorFocus === item.sensorFocus || (sensorFocus === 'all' && item.id === 'mtf')))
                    : kind === item.kind)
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
          {(needsMonitor || optionalFocalMonitor) && (
            <label>{t('science.monitor')}
              <select aria-label={t('science.monitor')} value={selectedMonitor ?? ''} onChange={e => setMonitor(e.target.value)}>
                {monitors.map((m: Data) => <option key={m.observation_id}>{m.observation_id}</option>)}
              </select>
            </label>
          )}
          {kind === 'focal-field' && (
            <>
              <label>
                NA
                <input type="number" step="0.05" min="0.05" max="0.98" value={focalNa} onChange={e => setFocalNa(Math.max(0.05, Math.min(0.98, Number(e.target.value) || 0.75)))} />
              </label>
              <label>
                EFL (mm)
                <input type="number" step="0.5" min="0.2" max="500" value={focalEflMm} onChange={e => setFocalEflMm(Math.max(0.2, Number(e.target.value) || 3))} />
              </label>
              <label>
                λ (nm)
                <input type="number" step="10" min="200" max="15000" value={focalWlNm} onChange={e => setFocalWlNm(Math.max(200, Number(e.target.value) || 532))} />
              </label>
              <label>
                {t('p2.focalIllumination')}
                <select value={focalMode} onChange={e => setFocalMode(e.target.value as 'uniform' | 'handoff')}>
                  <option value="uniform">UNIFORM</option>
                  <option value="handoff">HANDOFF_BEAMS</option>
                </select>
              </label>
              {focalMode === 'uniform' && (
                <label>
                  {t('p2.focalPolarization')}
                  <select value={focalPol} onChange={e => setFocalPol(e.target.value as 'UNPOLARIZED' | 'LINEAR_X' | 'CIRCULAR_RIGHT')}>
                    <option value="LINEAR_X">LINEAR_X</option>
                    <option value="CIRCULAR_RIGHT">CIRCULAR_RIGHT</option>
                    <option value="UNPOLARIZED">UNPOLARIZED</option>
                  </select>
                </label>
              )}
            </>
          )}
          {kind === 'image-simulate' && (
            <label>
              {t('p2.chartKind')}
              <select value={chartKind} onChange={e => setChartKind(e.target.value as 'siemens_star' | 'usaf_bars' | 'point_grid')}>
                <option value="siemens_star">Siemens Star</option>
                <option value="usaf_bars">USAF Bars</option>
                <option value="point_grid">Point Grid</option>
              </select>
            </label>
          )}
          {kind === 'handoff' && (
            <label>
              {t('p2.handoffElement')}
              <input value={handoffElement} placeholder="optional element_id" onChange={e => setHandoffElement(e.target.value)} />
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
          <div className="query-form-actions">
            <button type="button" className="primary" disabled={busy || !report || !selectionValid} onClick={() => void executeQuery()}>{t('science.run')}</button>
            <button type="button" disabled={!current || busy} onClick={() => void pin()}>{t('science.pin')}</button>
            {!report && hasProject && onEnsureReport && (
              <button type="button" className="primary" disabled={busy} onClick={() => void executeQuery(kind, undefined, true)}>{t('science.autoRunCta')}</button>
            )}
          </div>
          {kind === 'sensor-imaging' && (
            <details className="analysis-params-drawer" open={paramsOpen} onToggle={e => setParamsOpen((e.currentTarget as HTMLDetailsElement).open)}>
              <summary>{t('science.paramsSummarySensor', { colours: sensor.spectrum.length, fields: sensor.fields.length, freqs: sensor.frequencies_cyc_per_mm.length })}</summary>
              <SensorEditor value={sensor} onChange={setSensor} />
              <label className="params-drawer-stop">{t('science.stop')} <input value={stop} onChange={e => setStop(e.target.value)} /></label>
            </details>
          )}
          {kind === 'chromatic-aberration' && (
            <details className="analysis-params-drawer" open={paramsOpen} onToggle={e => setParamsOpen((e.currentTarget as HTMLDetailsElement).open)}>
              <summary>{t('science.paramsSummaryCa', { colours: chromatic.wavelengths_nm.length, ref: chromatic.reference_wavelength_nm, fields: chromatic.fields.length })}</summary>
              <ChromaticEditor value={chromatic} onChange={setChromatic} />
              <label className="params-drawer-stop">{t('science.stop')} <input value={stop} onChange={e => setStop(e.target.value)} /></label>
            </details>
          )}
        </div>

        {runningChart && (
          <div className="analysis-loading-card" role="status">{t('science.runningChart')}</div>
        )}

        {view === 'tolerance' ? (
          <ToleranceWorkbench
            key={projectKey ?? 'no-project'}
            projectKey={projectKey}
            projectText={projectText}
            externalReport={externalTolerance}
            bridge={bridge}
            theme={theme}
            busy={busy}
            onBusy={onBusy}
            onLog={onLog}
          />
        ) : view === 'dfx' ? (
          <SolidsAndDfxWorkbench
            key={projectKey ?? 'no-project'}
            projectKey={projectKey}
            projectText={projectText}
            externalDfx={externalDfx}
            bridge={bridge}
            busy={busy}
            onBusy={onBusy}
            onLog={onLog}
          />
        ) : view === 'results' ? (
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
                  <button disabled={!svgExportSupported} onClick={() => void exportResult('svg')}>
                    {t(
                      current.request.kind === 'chromatic-aberration'
                        ? 'science.exportCaSvg'
                        : current.request.kind === 'sensor-imaging'
                          ? 'science.exportSvg'
                          : 'science.exportPlotSvg',
                    )}{' '}
                  </button>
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
              {current.data && current.request.kind === 'imaging' && <DiffractionImagingResult data={current.data} />}
              {current.data && current.request.kind === 'through-focus-imaging' && <ThroughFocusResult data={current.data} />}
              {current.data && current.request.kind === 'field-aberrations' && <FieldAberrationsResult data={current.data} />}
              {current.data && current.request.kind === 'focal-field' && <FocalFieldResult data={current.data} />}
              {current.data && current.request.kind === 'image-simulate' && <ImageSimulateResult data={current.data} />}
              {current.data && current.request.kind === 'ray-fans' && <RayFansResult data={current.data} />}
              {current.data && current.request.kind === 'ghosts' && <GhostPathsResult data={current.data} />}
              {current.data && current.request.kind === 'handoff' && <BeamHandoffResult data={current.data} />}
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
