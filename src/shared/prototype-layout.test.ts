import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PROTOTYPE_CHORD_TOLERANCE_MM,
  buildMultiConfigStack,
  buildPrototypeLayout,
  clipPolylineToBox2D,
  evalSurfaceSagMm,
  evalSurfaceSlopeDr,
  hasPrototypeGeometry,
  layoutCalloutPositions,
  pickScaleBarForPixelsPerMm,
  pointToSegmentDistanceMm,
  renderMultiConfigStackSvg,
  renderPrototypeLayoutSvg,
} from './prototype-layout'

const sensorImagingText = readFileSync(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8')

describe('Prototype 2D optical layout geometry & multi-config engine', () => {
  it('evaluates exact spherical, conic, and even-asphere sag and analytical radial slope', () => {
    // Sphere R = 10 mm at r = 6 mm -> sag = 10 - sqrt(100 - 36) = 2.0 mm, dz/dr = 6 / 8 = 0.75
    expect(evalSurfaceSagMm(6, 10, 0, [])).toBeCloseTo(2.0, 9)
    expect(evalSurfaceSlopeDr(6, 10, 0, [])).toBeCloseTo(0.75, 9)

    // Paraboloid (conic = -1) R = 20 mm at r = 4 mm -> sag = r^2 / (2R) = 16 / 40 = 0.4 mm, dz/dr = r / R = 0.2
    expect(evalSurfaceSagMm(4, 20, -1, [])).toBeCloseTo(0.4, 9)
    expect(evalSurfaceSlopeDr(4, 20, -1, [])).toBeCloseTo(0.2, 9)

    // Even asphere A4 = 1e-4, A6 = -2e-6 on flat base at r = 2 mm -> 1e-4 * 16 - 2e-6 * 64
    expect(evalSurfaceSagMm(2, null, 0, [1e-4, -2e-6])).toBeCloseTo(16e-4 - 128e-6, 10)
    expect(evalSurfaceSlopeDr(2, null, 0, [1e-4, -2e-6])).toBeCloseTo(4 * 1e-4 * 8 - 6 * 2e-6 * 32, 10)
  })

  it('extracts cemented crown/flint doublet, polymer asphere, stop T-jaws, off-axis notice, TTL/BFL, and preview rays from sensor-imaging.json', () => {
    expect(hasPrototypeGeometry(sensorImagingText)).toBe(true)
    const model = buildPrototypeLayout(sensorImagingText)
    expect(model.available).toBe(true)

    // 3 solid lens elements: CROWN + FLINT cemented doublet + POLYMER singlet
    expect(model.polygons).toHaveLength(3)
    const categories = model.polygons.map(p => p.category)
    expect(categories).toEqual(['crown', 'flint', 'polymer'])
    expect(model.polygons[0]!.cementedWithNext).toBe(true)
    expect(model.polygons[1]!.cementedWithPrev).toBe(true)
    expect(model.polygons[2]!.aspheric).toBe(true)

    // Aperture stop at z = 0 with opening radius 3.5 mm and outer radius 3.9 mm
    expect(model.stops).toHaveLength(1)
    expect(model.stops[0]!.openingRadiusMm).toBeCloseTo(3.5, 6)
    expect(model.stops[0]!.outerRadiusMm).toBeCloseTo(3.9, 6)

    // Observation sensor at z = 35.81984 mm with half-height 6 mm
    expect(model.observations).toHaveLength(1)
    expect(model.sensorZMm).toBeCloseTo(35.81984, 5)
    // First lens surface S1 is at z = 11.0 mm, last surface POLYMER/S2 is near z = 25.26284 mm
    expect(model.firstVertexZMm).toBeCloseTo(11.0, 3)
    expect(model.ttlMm).toBeCloseTo(35.81984 - 11.0, 3)
    expect(model.bflMm).toBeCloseTo(35.81984 - 25.2628, 2)

    // POLYMER has 0.03 mm lateral decentre and 0.002618 rad (~0.15 deg) tilt -> honestly recorded in offAxisElements, never dropped!
    expect(model.offAxisElements.some(e => e.id.includes('POLYMER'))).toBe(true)

    // Multi-field meridional Snell preview rays traced cleanly before Engine run
    expect(model.rayBasis).toBe('snell-preview')
    expect(model.rays.length).toBeGreaterThan(3)
    expect(model.fieldLegend.length).toBeGreaterThanOrEqual(2)

    for (const theme of ['light', 'dark'] as const) {
      const svg = renderPrototypeLayoutSvg(model, { theme, title: 'sensor-imaging.json', inputSha256: 'a'.repeat(64) })
      expect(svg).toContain('<svg')
      expect(svg).toContain('TTL ')
      expect(svg).toContain('BFL ')
      expect(svg).toContain('Equal scale on both axes')
    }
  })

  it('prevents top callout label overlaps across dense multi-element assemblies', () => {
    const denseCallouts = Array.from({ length: 12 }, (_, i) => ({
      id: `c${i}`,
      componentId: `L${i + 1}`,
      shortLabel: `L${i + 1}`,
      fullLabel: `Element L${i + 1}`,
      anchorZMm: 10 + i * 0.4,
      anchorTMm: 8,
    }))
    const positioned = layoutCalloutPositions(denseCallouts, z => 100 + z * 12, 30, 830)
    expect(positioned).toHaveLength(12)
    for (const row of [0, 1]) {
      const inRow = positioned.filter(p => p.row === row)
      for (let i = 1; i < inRow.length; i++) {
        expect(inRow[i]!.labelX - inRow[i - 1]!.labelX).toBeGreaterThanOrEqual(24)
      }
    }
  })

  it('aligns multi-configuration zoom/focus stacks on shared sensor Z=0 and highlights moving groups', () => {
    const baseDoc = JSON.parse(sensorImagingText)
    baseDoc.configurations = [
      {
        configuration_id: 'Wide_28mm',
        component_poses: [{ instance_id: 'POLYMER', nominal_pose: { position_mm: [0, 0, 20.0], quaternion_wxyz: [1, 0, 0, 0] } }],
        observation_poses: [{ observation_id: 'sensor', pose: { position_mm: [0, 0, 35.0], quaternion_wxyz: [1, 0, 0, 0] } }],
      },
      {
        configuration_id: 'Tele_70mm',
        component_poses: [{ instance_id: 'POLYMER', nominal_pose: { position_mm: [0, 0, 27.0], quaternion_wxyz: [1, 0, 0, 0] } }],
        observation_poses: [{ observation_id: 'sensor', pose: { position_mm: [0, 0, 42.0], quaternion_wxyz: [1, 0, 0, 0] } }],
      },
    ]
    const stack = buildMultiConfigStack(baseDoc)
    expect(stack.available).toBe(true)
    expect(stack.alignedToSensor).toBe(true)
    expect(stack.configurations).toHaveLength(2)
    // Sensor sits at Z = 0 in both configurations
    expect(stack.configurations[0]!.layout.sensorZMm).toBeCloseTo(0, 6)
    expect(stack.configurations[1]!.layout.sensorZMm).toBeCloseTo(0, 6)
    // DOUBLET distance to sensor changed (35 -> 42), while POLYMER stayed 15 mm from sensor -> DOUBLET flagged as moving!
    expect(stack.movingComponentIds).toContain('DOUBLET')
    expect(stack.configurations[0]!.layout.polygons[0]!.category).toBe('moving')

    const svg = renderMultiConfigStackSvg(stack, { theme: 'dark', title: 'Zoom comparison' })
    expect(svg).toContain('Wide_28mm')
    expect(svg).toContain('Tele_70mm')
    expect(svg).toContain('Aligned on shared sensor Z = 0 datum')
  })

  it('intersects and refracts Snell preview rays in rotated local 3D coordinates on tilted elements (e.g. POLYMER & 4-deg tilted singlet)', () => {
    // 1. Built-in sensor-imaging.json POLYMER has position_mm=[0.03, 0, 22.26284], quaternion_wxyz=[0.9999965730559848, 0, 0.0026179908874179934, 0]
    const doc = JSON.parse(sensorImagingText)
    const model = buildPrototypeLayout(doc)
    expect(model.rayBasis).toBe('snell-preview')
    expect(model.rays.length).toBeGreaterThan(0)

    // Transform POLYMER hit vertices (indices 5 and 6 of each ray: Launch=0, STOP=1, DOUBLET S1=2, S2=3, S3=4, POLYMER S1=5, POLYMER S2=6, Sensor=7)
    // back into POLYMER/L1's exact rotated local frame and verify |z_local - (vertex_z + sag(r_local))| < 1e-6 mm!
    const polyComp = doc.components.find((c: any) => c.instance_id === 'POLYMER')!
    const polyCompound = doc.optical_models.find((m: any) => m.model_id === 'polymer')!.model
    const polyMember = polyCompound.members[0]
    const polySeq = doc.optical_models.find((m: any) => m.model_id === polyMember.model_id)!.model
    const theta = 2 * Math.asin(polyComp.nominal_pose.quaternion_wxyz[2]) // rotation around +Y in XZ plane
    const originX = polyComp.nominal_pose.position_mm[0] + (polyMember.pose?.position_mm?.[0] ?? 0)
    const originZ = polyComp.nominal_pose.position_mm[2] + (polyMember.pose?.position_mm?.[2] ?? 0)

    for (const ray of model.rays) {
      expect(ray.points.length).toBe(8)
      for (const [sIdx, ptIdx] of [[0, 5], [1, 6]] as const) {
        const [zWorld, xWorld] = ray.points[ptIdx]!
        const dx = xWorld - originX
        const dz = zWorld - originZ
        // Inverse rotation by -theta around +Y: x_loc = cos(theta)*dx - sin(theta)*dz, z_loc = sin(theta)*dx + cos(theta)*dz
        const xLoc = Math.cos(theta) * dx - Math.sin(theta) * dz
        const zLoc = Math.sin(theta) * dx + Math.cos(theta) * dz
        const surf = polySeq.surfaces[sIdx]!
        const expectedZ =
          Number(surf.vertex_z_mm) +
          evalSurfaceSagMm(
            Math.abs(xLoc),
            surf.radius_mm ?? null,
            surf.conic ?? 0,
            surf.aspheric_coefficients ?? [],
          )
        expect(Math.abs(zLoc - expectedZ)).toBeLessThan(1e-6)
      }
    }

    // 2. Stronger 4-degree tilt test on POLYMER to ensure noticeable surface rotation is matched identically by ray vertices
    const tiltedDoc = structuredClone(doc)
    const deg4 = (4 * Math.PI) / 180
    const pComp = tiltedDoc.components.find((c: any) => c.instance_id === 'POLYMER')!
    pComp.nominal_pose.quaternion_wxyz = [Math.cos(deg4 / 2), 0, Math.sin(deg4 / 2), 0]
    const tiltedModel = buildPrototypeLayout(tiltedDoc)
    expect(tiltedModel.rayBasis).toBe('snell-preview')
    expect(tiltedModel.rays.length).toBeGreaterThan(0)
    for (const ray of tiltedModel.rays) {
      const [zWorld, xWorld] = ray.points[5]!
      const dx = xWorld - pComp.nominal_pose.position_mm[0]
      const dz = zWorld - pComp.nominal_pose.position_mm[2]
      const xLoc = Math.cos(deg4) * dx - Math.sin(deg4) * dz
      const zLoc = Math.sin(deg4) * dx + Math.cos(deg4) * dz
      const surf0 = polySeq.surfaces[0]!
      const expectedZ =
        Number(surf0.vertex_z_mm) +
        evalSurfaceSagMm(Math.abs(xLoc), surf0.radius_mm ?? null, surf0.conic ?? 0, surf0.aspheric_coefficients ?? [])
      expect(Math.abs(zLoc - expectedZ)).toBeLessThan(1e-6)
    }
  })

  it('guarantees <= 0.002 mm chord error on steep near-hemispherical surfaces and consumes Engine opensci.optical_section CLEAR_APERTURE/RIM points', () => {
    // 1. Large steep near-hemisphere R = 100 mm, clear_radius_mm = 99.8 mm (where 160 uniform steps would exceed 0.08 mm chord error!)
    const steepDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        {
          instance_id: 'HEMI',
          optical_role: 'lens',
          nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] },
          optical_model_id: 'hemi_lens',
        },
      ],
      optical_models: [
        {
          model_id: 'hemi_lens',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            edge_radius_mm: 100.0,
            media: ['bk7', 'air'],
            surfaces: [
              { surface_id: 'S1', vertex_z_mm: 0, radius_mm: 100.0, clear_radius_mm: 99.8 },
              { surface_id: 'S2', vertex_z_mm: 110.0, radius_mm: null, clear_radius_mm: 99.8 },
            ],
          },
        },
      ],
      model_materials: [{ material_id: 'bk7', dispersion: { kind: 'CONSTANT', n: 1.5168 } }],
      observations: [],
    }
    const steepLayout = buildPrototypeLayout(steepDoc)
    const s1Pts = steepLayout.surfaces[0]!.clearPoints
    // Verify adaptive subdivision added dense points near the steep edge (> 160 points) and every segment's true curve midpoint is <= 0.002 mm from chord
    expect(s1Pts.length).toBeGreaterThan(160)
    for (let i = 0; i < s1Pts.length - 1; i++) {
      const a = s1Pts[i]!
      const b = s1Pts[i + 1]!
      const tMid = 0.5 * (a[1] + b[1])
      const exactMid: [number, number] = [evalSurfaceSagMm(Math.abs(tMid), 100.0, 0, []), tMid]
      expect(pointToSegmentDistanceMm(exactMid, a, b)).toBeLessThanOrEqual(PROTOTYPE_CHORD_TOLERANCE_MM + 1e-6)
    }

    // 2. Engine opensci.optical_section 1.0 CLEAR_APERTURE & RIM consumption
    const customEngineSection = {
      section: {
        schema: 'opensci.optical_section',
        schema_version: '1.0',
        basis: { origin_mm: [0, 0, 0], z_axis: [0, 0, 1], t_axis: [1, 0, 0] },
        elements: [
          {
            element_id: 'HEMI',
            surfaces: [
              {
                surface_id: 'S1',
                segments: [
                  { zone: 'RIM', points: [[-10.0, 9.1234], [-9.95, 9.0012]] },
                  { zone: 'CLEAR_APERTURE', points: [[-9.95, 9.0012], [0.0, 0.0], [9.95, 9.0012]] },
                  { zone: 'RIM', points: [[9.95, 9.0012], [10.0, 9.1234]] },
                ],
              },
              {
                surface_id: 'S2',
                segments: [
                  { zone: 'CLEAR_APERTURE', points: [[-10.0, 12.0], [10.0, 12.0]] },
                ],
              },
            ],
          },
        ],
      },
    }
    const engLayout = buildPrototypeLayout(steepDoc, { engineSection: customEngineSection })
    expect(engLayout.surfaces[0]!.clearPoints).toEqual([
      [9.0012, -9.95],
      [0.0, 0.0],
      [9.0012, 9.95],
    ])
    expect(engLayout.polygons[0]!.points).toContainEqual([9.1234, -10.0])
    expect(engLayout.polygons[0]!.points).toContainEqual([9.1234, 10.0])
  })

  it('keeps scale bar pixel length strictly equal to scaleMm * pxPerMm without independent clamping even for tall thin stops', () => {
    const tallStopDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        {
          instance_id: 'BIG_STOP',
          optical_role: 'stop',
          nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] },
          optical_model_id: 'big_stop',
        },
      ],
      optical_models: [
        {
          model_id: 'big_stop',
          model: {
            model_kind: 'APERTURE_STOP',
            plane_z_mm: 0,
            opening_radius_mm: 50,
            edge_radius_mm: 60,
          },
        },
      ],
      observations: [],
    }
    const layout = buildPrototypeLayout(tallStopDoc)
    expect(layout.available).toBe(true)
    // Verify pure helper across 6 orders of magnitude of px/mm
    for (const pxPerMm of [0.05, 0.5, 2.2, 14.5, 120, 950]) {
      const { scaleMm, barPx } = pickScaleBarForPixelsPerMm(pxPerMm)
      expect(barPx).toBeCloseTo(scaleMm * pxPerMm, 9)
      expect(barPx).toBeGreaterThanOrEqual(32 - 1e-6)
      expect(barPx).toBeLessThanOrEqual(180 + 1e-6)
    }

    // Verify exported SVG scale bar line length matches its printed "<N> mm" label * actual geometry scale!
    const svg = renderPrototypeLayoutSvg(layout, { showCallouts: true, showDimensions: true })
    const scaleMatch = svg.match(/<line x1="([0-9.]+)" y1="382" x2="([0-9.]+)" y2="382"/)
    const labelMatch = svg.match(/>([0-9.]+) mm<\/text>/)
    const stopMatch = svg.match(/stroke-width="2" stroke-linecap="round"><line x1="[0-9.]+" y1="([0-9.]+)" x2="[0-9.]+" y2="([0-9.]+)"/)
    expect(scaleMatch).not.toBeNull()
    expect(labelMatch).not.toBeNull()
    expect(stopMatch).not.toBeNull()
    const drawnBarPx = Number(scaleMatch![2]) - Number(scaleMatch![1])
    const labelMm = Number(labelMatch![1])
    // Stop top blade goes from outerRadius (60 mm) + 4px margin to openingRadius (50 mm), so (yTopIn - (yTopOut + 4)) / 10 mm = actual px/mm
    const yTopOut = Number(stopMatch![1])
    const yTopIn = Number(stopMatch![2])
    const geomPxPerMm = (yTopIn - (yTopOut + 4)) / (60 - 50)
    expect(drawnBarPx / labelMm).toBeCloseTo(geomPxPerMm, 2)
  })

  it('splits clipped rays that exit, propagate outside, and re-enter the clip box into independent contiguous segments without bridging chords', () => {
    // Direct unit check on [-1, 1] x [-1, 1]
    const segs = clipPolylineToBox2D(
      [[0, 0], [3, 0], [0, 3], [0, 0]],
      -1,
      1,
      -1,
      1,
    )
    expect(segs).toHaveLength(2)
    expect(segs[0]).toEqual([[0, 0], [1, 0]])
    expect(segs[1]).toEqual([[0, 1], [0, 0]])

    // End-to-end buildPrototypeLayout + renderPrototypeLayoutSvg check:
    // Ray starts inside, exits far out to (z=5000, t=0), travels outside to (z=0, t=5000), and re-enters back to (z=0, t=0)
    const sceneWithReenteringRay = {
      schema: 'opensci.optical_simulation_scene',
      schema_version: '3.0',
      beam_paths: [
        {
          path_id: 'REENTER',
          wavelength_nm: 587.56,
          chief_ray: {
            points_mm: [
              [0, 0, 5],
              [0, 0, 5000],
              [5000, 0, 5],
              [0, 0, 5],
            ],
          },
          pupil_rays: [],
        },
      ],
    }
    const model = buildPrototypeLayout(sensorImagingText, { scene: sceneWithReenteringRay })
    expect(model.rays).toHaveLength(2)
    expect(model.rays[0]!.points).toHaveLength(2)
    expect(model.rays[1]!.points).toHaveLength(2)
    // Verify exported SVG emits 2 distinct <polyline> elements rather than 1 bridged polyline
    const svg = renderPrototypeLayoutSvg(model, { showRays: true, showCallouts: false, showDimensions: false })
    expect((svg.match(/<polyline\b/g) ?? []).length).toBe(2)
  })
})
