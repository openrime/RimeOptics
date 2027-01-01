import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildMultiConfigStack,
  buildPrototypeLayout,
  evalSurfaceSagMm,
  evalSurfaceSlopeDr,
  hasPrototypeGeometry,
  layoutCalloutPositions,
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
})
