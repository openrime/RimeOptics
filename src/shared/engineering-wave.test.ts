import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  buildDefaultGenericOptimizeConfig,
  buildDefaultSweepConfig,
  buildFirstPrinciplesLedger,
  compileGenericOptimizeSpec,
  compileKitSweepSpec,
  discoverProjectTunableParameters,
  integrateElementRevolutionVolumeMm3,
  renderParameterSweepSvg,
  validateGenericOptimizeConfig,
  validateSweepConfig,
  type SweepNormalizedReport,
} from './engineering-ledger'
import {
  parseDiffractionImaging,
  parseGhostPaths,
  parseRayFans,
  renderDiffractionImagingSvg,
  renderGhostPathsSvg,
  renderRayFansSvg,
} from './wave-aberration'
import { assertPlotShape } from './science-shapes'
import { I18nProvider } from '../renderer/i18n'
import { DiffractionImagingResult, GhostPathsResult, RayFansResult } from '../renderer/wave-aberration-view'
import { GenericSweepAndOptimizeWorkbench, SolidsAndDfxWorkbench } from '../renderer/dfx-sweep-view'
import { ScienceAnalysis } from '../renderer/science-view'

const sensorImagingText = readFileSync(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8')

describe('First-principles optical solids, wave/fan/ghost parsers, and 1D/2D sweep validators', () => {
  it('integrates exact surface-of-revolution volumes matching analytical cylinder and hemisphere formulas', () => {
    const flatCylinder = integrateElementRevolutionVolumeMm3(
      { vertexZMm: 0, clearRadiusMm: 10, radiusMm: null, conic: 0, aspheres: [] },
      { vertexZMm: 5, clearRadiusMm: 10, radiusMm: null, conic: 0, aspheres: [] },
      10,
    )
    expect(flatCylinder.bareVolumeMm3).toBeCloseTo(Math.PI * 100 * 5, 5)
    expect(flatCylinder.minThicknessMm).toBeCloseTo(5, 6)
    expect(flatCylinder.edgeThicknessMm).toBeCloseTo(5, 6)

    // Hemisphere: convex front R = +10 mm at z = 0, planar back at z = 10 mm, outer radius = 10 mm -> V = (2/3) * pi * R^3
    const hemisphere = integrateElementRevolutionVolumeMm3(
      { vertexZMm: 0, clearRadiusMm: 10, radiusMm: 10, conic: 0, aspheres: [] },
      { vertexZMm: 10, clearRadiusMm: 10, radiusMm: null, conic: 0, aspheres: [] },
      10,
    )
    const expectedHemisphere = (2 / 3) * Math.PI * 1000
    expect(Math.abs(hemisphere.bareVolumeMm3 - expectedHemisphere) / expectedHemisphere).toBeLessThan(2e-4)
  })

  it('builds first-principles element volume/mass/steepness ledger with honest density basis', () => {
    const ledger = buildFirstPrinciplesLedger(sensorImagingText)
    expect(ledger.available).toBe(true)
    expect(ledger.elementCount).toBeGreaterThanOrEqual(3)
    expect(ledger.totals.bareVolumeCm3).toBeGreaterThan(0)
    expect(ledger.totals.blankVolumeCm3).toBeGreaterThanOrEqual(ledger.totals.bareVolumeCm3)
    expect(ledger.totals.bareMassG).toBeGreaterThan(0)
    expect(ledger.totals.hasEstimatedDensity).toBe(true)
    for (const el of ledger.elements) {
      expect(el.bareVolumeMm3).toBeGreaterThan(0)
      expect(el.outerDiameterMm).toBeGreaterThanOrEqual(el.clearDiameterMm)
      expect(['DECLARED_DENSITY', 'CATEGORY_REFERENCE_ESTIMATE']).toContain(el.massBasis)
    }

    // Explicit density_g_cm3 on model_materials upgrades massBasis to DECLARED_DENSITY
    const docWithDensity = JSON.parse(sensorImagingText)
    docWithDensity.model_materials = (docWithDensity.model_materials ?? []).map((m: any) => ({ ...m, density_g_cm3: 2.51 }))
    const declaredLedger = buildFirstPrinciplesLedger(docWithDensity)
    expect(declaredLedger.elements.some(e => e.massBasis === 'DECLARED_DENSITY')).toBe(true)
  })

  it('discovers tunable parameters with <=64-char unique IDs and validates/renders 1D & 2D parameter sweeps', () => {
    const longDoc = JSON.parse(sensorImagingText)
    const longPrefix = 'VERY_LONG_COMPONENT_IDENTIFIER_PREFIX_FOR_SWEEP_UNIQUENESS_CHECK'
    longDoc.components[1].instance_id = `${longPrefix}_ALPHA`
    longDoc.components[2].instance_id = `${longPrefix}_BETA`
    const disc = discoverProjectTunableParameters(longDoc)
    expect(disc.candidates.length).toBeGreaterThan(4)
    for (const c of disc.candidates) {
      expect(c.name.length).toBeLessThanOrEqual(64)
      expect(/^[A-Za-z0-9_.-]{1,64}$/.test(c.name)).toBe(true)
    }
    expect(new Set(disc.candidates.map(c => c.name)).size).toBe(disc.candidates.length)

    const sweep1d = validateSweepConfig(buildDefaultSweepConfig(sensorImagingText))
    expect(sweep1d.axes).toHaveLength(1)
    expect(compileKitSweepSpec(sweep1d).value_use).toBe('reported')

    // Missing instanceId on component pose axis must be rejected
    expect(() =>
      validateSweepConfig({
        ...sweep1d,
        axes: [{ name: 'bad_dz', label: 'bad', unit: 'mm', kind: 'component_axial', start: -1, stop: 1, count: 5 }],
      }),
    ).toThrow(/instanceId/)

    const mock2dReport: SweepNormalizedReport = {
      taskId: '11111111-2222-4333-8444-555555555555',
      mode: 'sensor-mtf',
      dimensions: 2,
      inputSha256: 'a'.repeat(64),
      execution: 'completed',
      exitCode: 0,
      error: null,
      metricId: 'mtf_30',
      metricLabel: 'Worst-field MTF @ 30 lp/mm',
      unit: 'MTF',
      sense: 'maximize',
      bounds: { minimum: 0.4, maximum: 1.0 },
      requestedSamples: 4,
      evaluatedSamples: 3,
      counts: { pass: 2, fail: 1, outOfModel: 1, error: 0 },
      axes: [
        { name: 'x', label: 'Radius R1', unit: 'mm', values: [20, 22] },
        { name: 'y', label: 'Air gap dz', unit: 'mm', values: [-0.1, 0.1] },
      ],
      samples: [
        { sampleIndex: 1, x: 20, y: -0.1, value: 0.52, outcome: 'PASS', feasible: true },
        { sampleIndex: 2, x: 22, y: -0.1, value: 0.61, outcome: 'PASS', feasible: true },
        { sampleIndex: 3, x: 20, y: 0.1, value: 0.31, outcome: 'FAIL', feasible: false },
        { sampleIndex: 4, x: 22, y: 0.1, value: null, outcome: 'OUT_OF_MODEL', feasible: false },
      ],
      bestSample: { sampleIndex: 2, x: 22, y: -0.1, value: 0.61, outcome: 'PASS', feasible: true },
      config: sweep1d,
    }
    const svg2d = renderParameterSweepSvg(mock2dReport, { theme: 'light' })
    expect(svg2d).toContain('2D Parameter Sweep (plotted 3 of 4 grid points)')
    expect(svg2d).toContain('>OUT_OF_MODEL<')
    expect(svg2d).toContain('Best = 0.61 at (22, -0.1)')

    // Generic optimize spec compiler
    const targetDoc = JSON.parse(sensorImagingText)
    targetDoc.targets = [{ target_id: 'T1', minimum: 0.5 }]
    const optCfg = validateGenericOptimizeConfig(buildDefaultGenericOptimizeConfig(targetDoc))
    const compiledOpt = compileGenericOptimizeSpec(optCfg, targetDoc) as any
    expect(compiledOpt.schema).toBe('os-optics-kit.optimize-spec')
    expect(compiledOpt.objectives[0].source.target).toBe('T1')
  })

  it('strictly omits non-KNOWN diffraction imaging quantities and renders imaging, ray-fans, and ghosts SVGs & React views', () => {
    const imagingData = {
      schema: 'opensci.analysis_result',
      analysis: 'IMAGING',
      quantities: [
        { quantity_id: 'SRC#0.image_space_na', state: 'KNOWN', value: 0.18, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.strehl_ratio', state: 'KNOWN', value: 0.912, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.opd_rms_waves', state: 'KNOWN', value: 0.048, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.opd_pv_waves', state: 'KNOWN', value: 0.19, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.encircled_radius_50', state: 'KNOWN', value: 1.4, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.encircled_radius_80', state: 'KNOWN', value: 2.6, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.diffraction_limited_encircled_radius_80', state: 'KNOWN', value: 2.3, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.mtf_tangential', state: 'KNOWN', values_ref: 'SRC#0.mtf_tangential' },
        { quantity_id: 'SRC#0.mtf_sagittal', state: 'KNOWN', values_ref: 'SRC#0.mtf_sagittal' },
        { quantity_id: 'SRC#0.diffraction_limited_mtf_tangential', state: 'KNOWN', values_ref: 'SRC#0.diffraction_limited_mtf_tangential' },
        {
          quantity_id: 'SRC#0.geometric_mtf_tangential',
          state: 'OUT_OF_MODEL_SCOPE',
          reason: 'NEAR_DIFFRACTION_LIMIT',
          values_ref: 'SRC#0.geometric_mtf_tangential',
        },
      ],
      arrays: {
        'SRC#0.frequencies_cyc_per_mm': [0, 25, 50, 100],
        'SRC#0.mtf_tangential': [1, 0.86, 0.71, 0.42],
        'SRC#0.mtf_sagittal': [1, 0.87, 0.73, 0.44],
        'SRC#0.diffraction_limited_mtf_tangential': [1, 0.89, 0.77, 0.51],
        // Present in arrays, MUST NOT be plotted because quantity state is OUT_OF_MODEL_SCOPE
        'SRC#0.geometric_mtf_tangential': [1, 0.99, 0.98, 0.97],
        'SRC#0.encircled_energy': {
          radius_um: [0, 1, 2, 4],
          fraction: [0, 0.36, 0.71, 0.94],
          diffraction_limited_fraction: [0, 0.41, 0.77, 0.96],
        },
        'SRC#0.psf': {
          half_width_um: 8.5,
          native_samples: 128,
          window_light_share: 0.982,
          kernel: [
            [0.01, 0.04, 0.04, 0.01],
            [0.04, 0.85, 0.85, 0.04],
            [0.04, 0.85, 0.85, 0.04],
            [0.01, 0.04, 0.04, 0.01],
          ],
        },
      },
    }

    expect(() => assertPlotShape('imaging', imagingData)).not.toThrow()
    const fields = parseDiffractionImaging(imagingData)
    expect(fields).toHaveLength(1)
    expect(fields[0]!.geomMtfTangential).toBeNull()
    expect(fields[0]!.omittedQualifications).toEqual([
      { id: 'geometric_mtf_tangential', state: 'OUT_OF_MODEL_SCOPE', reason: 'NEAR_DIFFRACTION_LIMIT' },
    ])
    expect(fields[0]!.psf?.nativeSamples).toBe(128)
    expect(renderDiffractionImagingSvg({ analysisId: 'a1', inputSha256: 'h1', data: imagingData })).toContain('Strehl')

    const fansData = {
      schema: 'os-optics-kit.ray-fans',
      schema_version: 2,
      paths: [
        {
          path_id: 'SRC#0',
          source_id: 'SRC',
          wavelength_nm: 550,
          pupil_rays_arrived: 36,
          vignetted_rays: 0,
          rho_max: 1,
          spot_rms_um: 3.2,
          opd_rms_waves: 0.05,
          fans: {
            tangential: [
              { rho: -1, sampled: true, transverse_um: -4.1, opd_waves: 0.08 },
              { rho: 0, sampled: true, transverse_um: 0, opd_waves: 0 },
              { rho: 1, sampled: false, transverse_um: 4.1, opd_waves: 0.08 },
            ],
            sagittal: [
              { rho: -1, sampled: true, transverse_um: -3.5, opd_waves: 0.06 },
              { rho: 1, sampled: true, transverse_um: 3.5, opd_waves: 0.06 },
            ],
          },
        },
      ],
    }
    expect(() => assertPlotShape('ray-fans', fansData)).not.toThrow()
    expect(parseRayFans(fansData)[0]!.tangential).toHaveLength(3)
    expect(renderRayFansSvg({ analysisId: 'a2', inputSha256: 'h2', data: fansData })).toContain('Transverse Ray Aberration Fans')

    const ghostData = {
      schema: 'opensci.analysis_result',
      analysis: 'GHOST_PATHS',
      execution: { outcome: 'COMPLETED' },
      completeness: { complete: true, not_followed: ['three_or_more_bounces'] },
      quantities: [
        { quantity_id: 'SRC#0.primary_power_relative_to_line', state: 'KNOWN', value: 0.964, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.primary_spot_rms_radius_um', state: 'KNOWN', value: 4.2, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.SRC#0.2.1.relative_power', state: 'KNOWN', value: 1.4e-4, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.SRC#0.2.1.focus_offset_mm', state: 'KNOWN', value: 2.1, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.SRC#0.2.1.spot_rms_radius_um', state: 'KNOWN', value: 85, scope: { wavelength_nm: 550 } },
        { quantity_id: 'SRC#0.SRC#0.2.1.irradiance_ratio', state: 'KNOWN', value: 2.8e-5, scope: { wavelength_nm: 550 } },
      ],
      arrays: {
        'SRC#0.ghosts': [
          {
            path_id: 'SRC#0.2.1',
            bounce_order: 2,
            bounce_surfaces: ['L2/S2', 'L2/S1'],
            reaches_image_plane: true,
          },
        ],
      },
    }
    expect(() => assertPlotShape('ghosts', ghostData)).not.toThrow()
    expect(parseGhostPaths(ghostData).ghosts[0]!.bounceSurfaces).toEqual(['L2/S2', 'L2/S1'])
    expect(renderGhostPathsSvg({ analysisId: 'a3', inputSha256: 'h3', data: ghostData })).toContain('Double-Reflection Ghost')

    for (const locale of ['zh-CN', 'en'] as const) {
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: locale,
          children: createElement('div', null, [
            createElement(DiffractionImagingResult, { key: 'im', data: imagingData }),
            createElement(RayFansResult, { key: 'rf', data: fansData }),
            createElement(GhostPathsResult, { key: 'gh', data: ghostData }),
            createElement(SolidsAndDfxWorkbench, { key: 'dfx', projectText: sensorImagingText, busy: false, onBusy: () => {}, onLog: () => {} }),
            createElement(GenericSweepAndOptimizeWorkbench, {
              key: 'swp',
              projectText: sensorImagingText,
              busy: false,
              onBusy: () => {},
              onProject: () => {},
              onLog: () => {},
            }),
            createElement(ScienceAnalysis, { key: 'sa', report: null, projectText: sensorImagingText, busy: false, onBusy: () => {}, onLog: () => {} }),
          ]),
        }),
      )
      expect(html).toContain('psf-heatmap-svg')
      expect(html).toContain('ray-fan-svg')
      expect(html).toContain('ghost-hazard-svg')
      expect(html).toContain('dfx-workbench')
      expect(html).toContain('sweep-optimize-workbench')
      expect(html).toContain('OUT_OF_MODEL_SCOPE')
    }
  })
})
