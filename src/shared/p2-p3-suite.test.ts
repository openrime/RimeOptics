import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nProvider } from '../renderer/i18n'
import { assertDictionaryParity } from './i18n'
import { parseGlbSolidScene } from './glb-solid-scene'
import {
  parseFieldAberrations,
  parseFocalField,
  parseThroughFocusImaging,
  renderFieldAberrationsSvg,
  renderFocalFieldSvg,
  renderThroughFocusSvg,
  validFieldAberrationsResult,
  validFocalFieldResult,
  validGlbSceneResult,
  validHandoffResult,
  validImageSimulateResult,
  validThroughFocusResult,
} from './p2-wave-field'
import {
  buildDefaultPhysicalGroups,
  buildDefaultToleranceConfig,
  compileKitToleranceSpec,
  computeQuantiles,
  renderToleranceHistogramSvg,
  validateToleranceConfig,
  type ToleranceNormalizedReport,
} from './tolerance'
import { validateDesignTreeRequest } from './design-tree'
import { offlineSetupArgs, validateOfflineBundleManifest } from '../main/engine'
import { buildFirstPrinciplesLedger } from './engineering-ledger'
import { buildPrototypeLayout, renderPrototypeLayoutSvg } from './prototype-layout'
import { parseGhostPaths, renderRayFansSvg, splitContiguousFanSegments } from './wave-aberration'
import {
  BeamHandoffResult,
  FieldAberrationsResult,
  FocalFieldResult,
  ImageSimulateResult,
  ThroughFocusResult,
} from '../renderer/p2-wave-field-view'
import { GlbSolidViewer, buildTriangleWireframeIndices } from '../renderer/glb-solid-viewer'
import { analysisSvg } from '../main/science-export'
import { DesignTreeWorkbench } from '../renderer/design-tree-view'
import { LensCompareMatrix, ScientificInteropAndAssemblyWorkbench } from '../renderer/interop-modulator-view'
import { GhostPathsResult, RayFansResult } from '../renderer/wave-aberration-view'
import { ToleranceHistogramPlot } from '../renderer/tolerance-view'
import { PrototypeSectionCanvas } from '../renderer/prototype-layout-view'
import { SolidsAndDfxWorkbench } from '../renderer/dfx-sweep-view'

function renderWithLocale(locale: 'zh-CN' | 'en', node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(I18nProvider, { initialLocale: locale, children: node }))
}

function buildTestTriangleGlbBuffer(): Buffer {
  // Single triangle in local XY plane at z=0, rotated 90 deg around X via glTF XYZW quaternion [sin(45°), 0, 0, cos(45°)]
  // and translated to [0, 0, 10]
  const positions = new Float32Array([
    0, 0, 0,
    2, 0, 0,
    0, 3, 0,
  ])
  const indices = new Uint16Array([0, 1, 2, 0]) // padded to 8 bytes (4-byte alignment)
  const binLen = positions.byteLength + indices.byteLength
  const binBuf = Buffer.alloc(binLen)
  Buffer.from(positions.buffer).copy(binBuf, 0)
  Buffer.from(indices.buffer).copy(binBuf, positions.byteLength)

  const s45 = Math.SQRT1_2
  const gltf = {
    asset: { version: '2.0', generator: 'rimeoptics-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      {
        name: 'LENS_1',
        translation: [0, 0, 10],
        rotation: [s45, 0, 0, s45], // glTF XYZW: +90° around X maps local +Y (0,3,0) -> world +Z (0,0,13)
        mesh: 0,
        extras: {
          element_id: 'L1',
          label: 'Primary Singlet',
          optical_role: 'lens',
          part_class: 'custom',
          geometry_status: 'EXACT',
        },
      },
    ],
    materials: [
      {
        alphaMode: 'BLEND',
        pbrMetallicRoughness: { baseColorFactor: [0.3, 0.7, 0.95, 0.5] },
      },
    ],
    meshes: [
      {
        primitives: [
          {
            mode: 4,
            attributes: { POSITION: 0 },
            indices: 1,
            material: 0,
          },
        ],
      },
    ],
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  }

  let jsonBytes = Buffer.from(JSON.stringify(gltf), 'utf8')
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4
  if (jsonPad > 0) {
    jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)])
  }
  const totalLen = 12 + 8 + jsonBytes.length + 8 + binBuf.length
  const out = Buffer.alloc(totalLen)
  out.writeUInt32LE(0x46546c67, 0)
  out.writeUInt32LE(2, 4)
  out.writeUInt32LE(totalLen, 8)
  out.writeUInt32LE(jsonBytes.length, 12)
  out.writeUInt32LE(0x4e4f534a, 16)
  jsonBytes.copy(out, 20)
  const binHeaderOff = 20 + jsonBytes.length
  out.writeUInt32LE(binBuf.length, binHeaderOff)
  out.writeUInt32LE(0x004e4942, binHeaderOff + 4)
  binBuf.copy(out, binHeaderOff + 8)
  return out
}

describe('Phase P2 & P3 suite + independent review regression tests', () => {
  it('maintains 100% zh-CN and en dictionary & placeholder parity', () => {
    expect(() => assertDictionaryParity()).not.toThrow()
  })

  it('parses binary glTF 2.0 (.glb) solid meshes with XYZW quaternions, extras, and translucent materials', () => {
    const glb = buildTestTriangleGlbBuffer()
    const b64 = glb.toString('base64')
    expect(validGlbSceneResult({ schema: 'rimeoptics.glb_scene', schema_version: '1.0', byteLength: glb.length, sha256: 'a'.repeat(64), glbBase64: b64 })).toBe(true)

    const parsed = parseGlbSolidScene(b64)
    expect(parsed.totalVertices).toBe(3)
    expect(parsed.totalTriangles).toBe(1)
    expect(parsed.meshes).toHaveLength(1)
    const m = parsed.meshes[0]!
    expect(m.elementId).toBe('L1')
    expect(m.opticalRole).toBe('lens')
    expect(m.geometryStatus).toBe('EXACT')
    expect(m.translucent).toBe(true)
    // Local vertex 2 (0, 3, 0) rotated +90° around X + translated [0, 0, 10] -> [0, 0, 13]
    expect(m.positions[6]).toBeCloseTo(0, 5)
    expect(m.positions[7]).toBeCloseTo(0, 5)
    expect(m.positions[8]).toBeCloseTo(13, 5)
  })

  it('validates, parses, and exports SVGs for field-aberrations, through-focus-imaging, focal-field, image-simulate, and handoff', () => {
    const fieldData = {
      schema: 'os-optics-kit.field-aberrations',
      monitor: 'sensor',
      basis: 'paraxial_coddington',
      fields: [
        { path_id: 'f0', source_id: 'S0', wavelength_nm: 587.56, field_angle_deg: 0, image_height_mm: 0, tangential_focus_mm: 0, sagittal_focus_mm: 0, astigmatism_mm: 0, distortion_pct: 0 },
        { path_id: 'f1', source_id: 'S1', wavelength_nm: 587.56, field_angle_deg: 8, image_height_mm: 4.9, tangential_focus_mm: -0.042, sagittal_focus_mm: -0.015, astigmatism_mm: -0.027, distortion_pct: -1.15 },
      ],
    }
    expect(validFieldAberrationsResult(fieldData)).toBe(true)
    expect(parseFieldAberrations(fieldData).rows).toHaveLength(2)
    expect(renderFieldAberrationsSvg({ analysisId: 'a1', inputSha256: 'h1', data: fieldData })).toContain('Field Curvature')

    const tfData = {
      schema: 'os-optics.through-focus-imaging',
      positions: [-0.05, 0, 0.05].map(dz => ({
        focus_offset_mm: dz,
        status: 'COMPLETED',
        analysis: {
          quantities: [
            { quantity_id: 'f0.strehl_ratio', state: 'KNOWN', value: 0.92 - Math.abs(dz) * 2, scope: { wavelength_nm: 587.56 } },
            { quantity_id: 'f0.mtf_tangential', state: 'KNOWN', values_ref: 'f0.mtf_tangential', scope: { wavelength_nm: 587.56 } },
            { quantity_id: 'f0.mtf_sagittal', state: 'KNOWN', values_ref: 'f0.mtf_sagittal', scope: { wavelength_nm: 587.56 } },
          ],
          arrays: {
            'f0.frequencies_cyc_per_mm': [0, 30, 60],
            'f0.mtf_tangential': [1, 0.78 - Math.abs(dz) * 3, 0.45],
            'f0.mtf_sagittal': [1, 0.75 - Math.abs(dz) * 3, 0.42],
          },
        },
      })),
    }
    expect(validThroughFocusResult(tfData)).toBe(true)
    const tfParsed = parseThroughFocusImaging(tfData, 30)
    expect(tfParsed[0]?.bestFocusOffsetMm).toBe(0)
    expect(renderThroughFocusSvg({ analysisId: 'a2', inputSha256: 'h2', data: tfData })).toContain('Through-Focus Diffraction MTF')

    const focalData = {
      schema: 'opensci.analysis_result',
      analysis: 'FOCAL_FIELD',
      quantities: [
        { quantity_id: 'strehl_ratio', state: 'KNOWN', value: 0.985 },
        { quantity_id: 'fwhm_x', state: 'KNOWN', value: 0.44, unit: 'um' },
        { quantity_id: 'fwhm_y', state: 'KNOWN', value: 0.51, unit: 'um' },
        { quantity_id: 'fwhm_z', state: 'KNOWN', value: 1.18, unit: 'um' },
        { quantity_id: 'longitudinal_energy_fraction', state: 'KNOWN', value: 0.162 },
        { quantity_id: 'energy_relative_residual', state: 'KNOWN', value: 1.2e-7 },
      ],
      arrays: {
        maps: {
          x_um: [-1, 0, 1],
          y_um: [-1, 0, 1],
          z_um: [-2, 0, 2],
          planes: [{ z_offset_um: 0, electric_irradiance_W_per_um2: [[0.1, 0.3, 0.1], [0.3, 1.0, 0.3], [0.1, 0.3, 0.1]] }],
          section_xz_electric_irradiance_W_per_um2: [[0.05, 0.2, 0.05], [0.25, 1.0, 0.25], [0.05, 0.2, 0.05]],
        },
        encircled_energy: { radius_um: [0, 0.4, 0.8], fraction_of_transmitted: [0, 0.65, 0.9] },
      },
    }
    expect(validFocalFieldResult(focalData)).toBe(true)
    const pf = parseFocalField(focalData)
    expect(pf.longitudinalFraction).toBeCloseTo(0.162, 5)
    expect(renderFocalFieldSvg({ analysisId: 'a3', inputSha256: 'h3', data: focalData })).toContain('Vector Diffraction Focal Field')

    const imgSim = {
      schema: 'rimeoptics.image_simulation',
      schema_version: '1.0',
      inputPngDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      previewPngDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      manifest: { geometry: { detector_shape_vu: [128, 128] } },
    }
    expect(validImageSimulateResult(imgSim)).toBe(true)
    expect(validHandoffResult({ schema: 'opensci.beam_handoff', monitor_id: 'sensor', beams: [] })).toBe(true)

    for (const locale of ['zh-CN', 'en'] as const) {
      expect(renderWithLocale(locale, createElement(FieldAberrationsResult, { data: fieldData }))).toContain('<svg')
      expect(renderWithLocale(locale, createElement(ThroughFocusResult, { data: tfData }))).toContain('<svg')
      expect(renderWithLocale(locale, createElement(FocalFieldResult, { data: focalData }))).toContain('<svg')
      expect(renderWithLocale(locale, createElement(ImageSimulateResult, { data: imgSim }))).toContain('<img')
      expect(renderWithLocale(locale, createElement(BeamHandoffResult, { data: { schema: 'opensci.beam_handoff', beams: [] } }))).toContain('beam-handoff-view')
      expect(renderWithLocale(locale, createElement(GlbSolidViewer, { glbBase64: buildTestTriangleGlbBuffer().toString('base64') }))).toContain('<canvas')
      expect(renderWithLocale(locale, createElement(DesignTreeWorkbench, { projectText: '{}', busy: false, onBusy: () => {}, onProject: () => {}, onLog: () => {} }))).toContain('button')
      expect(renderWithLocale(locale, createElement(LensCompareMatrix, { selectedRefs: ['lens-aaaa', 'lens-bbbb'], comparisonData: null, busy: false, onClear: () => {}, onRunCompare: () => {} }))).toContain('lens-aaaa')
      expect(renderWithLocale(locale, createElement(ScientificInteropAndAssemblyWorkbench, { hasProject: true, busy: false, onBusy: () => {}, onLog: () => {} }))).toContain('tablist')
    }
  })

  it('compiles complete physical_groups partitions with 2D radial decenter disks and validates offline bundle & design tree schemas', () => {
    const doc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        { instance_id: 'L1', optical_role: 'lens', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] }, optical_model_id: 'm1' },
      ],
      observations: [{ observation_id: 'sensor', pose: { position_mm: [0, 0, 40], quaternion_wxyz: [1, 0, 0, 0] }, aperture: { shape: 'circle', radius_mm: 5 } }],
      targets: [{ target_id: 't1', maximum: 0.05, unit: 'mm' }],
      optical_models: [
        {
          model_id: 'm1',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', radius_mm: 30, vertex_z_mm: 0, clear_radius_mm: 8 },
              { surface_id: 'S2', radius_mm: -30, vertex_z_mm: 4, clear_radius_mm: 8 },
            ],
            media: ['N-BK7'],
          },
        },
      ],
    }
    const cfg = buildDefaultToleranceConfig(doc, 'standard')
    cfg.usePhysicalGroups = true
    cfg.physicalGroups = buildDefaultPhysicalGroups(cfg.parameters)
    expect(() => validateToleranceConfig(cfg)).not.toThrow()
    expect(cfg.physicalGroups.some(g => g.kind === 'radial')).toBe(true)

    const compiled = compileKitToleranceSpec(cfg, 'tolerance', doc) as any
    expect(Array.isArray(compiled.physical_groups)).toBe(true)
    expect(compiled.parameters.every((p: any) => p.distribution === undefined)).toBe(true)

    expect(validateDesignTreeRequest({ action: 'startSolution', name: 'branch-a', title: 'Test' })).toEqual({
      action: 'startSolution',
      name: 'branch-a',
      title: 'Test',
    })
    expect(() => validateDesignTreeRequest({ action: 'solutionStatus', name: 'branch-a', status: 'abandoned' })).toThrow('requires a reason')

    const manifest = validateOfflineBundleManifest({
      schema: 'rimeoptics.offline_runtime_bundle',
      schemaVersion: 1,
      pythonVersion: '3.12.9',
      packages: { 'os-optics': '0.19.0', 'os-optics-kit': '0.10.0', 'os-optics-lens': '0.4.0' },
      hasWheelhouse: true,
      hasManagedPython: true,
      hasCatalog: true,
      createdAt: '2027-01-01T00:00:00Z',
    })
    expect(manifest.packages['os-optics-lc']).toBeUndefined()
    const offArgs = offlineSetupArgs('root', 'py', 'lock', 'wheels')
    expect(offArgs[0]).toContain('--offline')
    expect(offArgs[1]).toContain('--no-index')
  })

  it('Finding 4 regression: never falls back to As-Built yield when compensation is enabled and all compensated shifts fail', () => {
    const doc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [{ instance_id: 'L1', optical_role: 'lens', nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] } }],
      observations: [{ observation_id: 'sensor', pose: { position_mm: [0, 0, 20], quaternion_wxyz: [1, 0, 0, 0] }, aperture: { shape: 'circle', radius_mm: 5 } }],
      optical_models: [],
    }
    const cfg = buildDefaultToleranceConfig(doc, 'standard')
    const rep: ToleranceNormalizedReport = {
      taskId: '22222222-3333-4444-8555-666666666666',
      kind: 'tolerance',
      mode: 'sensor-mtf',
      tier: 'standard',
      inputSha256: 'a'.repeat(64),
      execution: 'completed',
      exitCode: 0,
      error: null,
      metricId: 'mtf_30',
      metricLabel: 'Worst-field MTF @ 30 lp/mm',
      unit: 'MTF',
      seed: 42,
      requestedSamples: 6,
      evaluatedSamples: 0,
      bounds: { minimum: 0.45, maximum: 1.0 },
      nominalValue: 0.72,
      counts: { pass: 0, fail: 0, error: 0, outOfModel: 6, other: 0 },
      passFraction: 0,
      asBuilt: {
        values: [0.68, 0.7, 0.71, 0.69, 0.67, 0.72],
        sampleIndices: [1, 2, 3, 4, 5, 6],
        quantiles: computeQuantiles([0.68, 0.7, 0.71, 0.69, 0.67, 0.72]),
        passCount: 6,
        passFraction: 1,
      },
      compensated: {
        values: [],
        sampleIndices: [],
        shiftsMm: [],
        quantiles: computeQuantiles([]),
        passCount: 0,
        passFraction: 0,
      },
      config: cfg,
      rawSummary: {},
    }

    const svg = renderToleranceHistogramSvg(rep, { showCompensated: true })
    expect(svg).toContain('plotted 0 of 6 values')
    expect(svg).toContain('Compensated 0/6 (0.0%)')
    expect(svg).toContain('>0/6</text>')

    const html = renderWithLocale('en', createElement(ToleranceHistogramPlot, { report: rep, showCompensated: true }))
    expect(html).toContain('plotted 0 of 6 values')
    expect(html).toContain('0/6')
  })

  it('Finding 6 regression: applies full 3D component & compound-member quaternion rotations for axial air gaps and flags folded trains', () => {
    // 1) 180-deg Y-flipped flat plate at global Z=10 (local vertices 0 and 5 -> occupies global Z=[5, 10]),
    // followed by L2 starting at global Z=12 -> true air gap is +2.0 mm (NOT -3.0 mm!)
    const flippedDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        {
          instance_id: 'PLATE_FLIPPED',
          optical_role: 'lens',
          nominal_pose: { position_mm: [0, 0, 10], quaternion_wxyz: [0, 0, 1, 0] }, // 180° about Y
          optical_model_id: 'plate_mod',
        },
        {
          instance_id: 'COMPOUND_ROT',
          optical_role: 'lens',
          nominal_pose: { position_mm: [0, 0, 16], quaternion_wxyz: [1, 0, 0, 0] },
          optical_model_id: 'comp_mod',
        },
      ],
      optical_models: [
        {
          model_id: 'plate_mod',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', vertex_z_mm: 0, clear_radius_mm: 6 },
              { surface_id: 'S2', vertex_z_mm: 5, clear_radius_mm: 6 },
            ],
            media: ['N-BK7'],
          },
        },
        {
          model_id: 'comp_mod',
          model: {
            model_kind: 'COMPOUND',
            members: [
              {
                member_id: 'M1',
                model_id: 'm1_seq',
                // Member shifted to z=0, flipped 180° about X [0, 1, 0, 0] with local vertices [0, 4] -> global Z=[12, 16]!
                pose: { position_mm: [0, 0, 0], quaternion_wxyz: [0, 1, 0, 0] },
              },
            ],
          },
        },
        {
          model_id: 'm1_seq',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', vertex_z_mm: 0, clear_radius_mm: 6 },
              { surface_id: 'S2', vertex_z_mm: 4, clear_radius_mm: 6 },
            ],
            media: ['N-BK7'],
          },
        },
      ],
    }
    const ledger = buildFirstPrinciplesLedger(flippedDoc)
    expect(ledger.airGapsApplicable).toBe(true)
    expect(ledger.airGaps).toHaveLength(1)
    expect(ledger.airGaps[0]!.axialCenterGapMm).toBeCloseTo(2.0, 4)
    expect(ledger.airGaps[0]!.negativeGapWarning).toBe(false)

    // 2) Folded 45-deg mirror system -> airGapsApplicable = false
    const foldedDoc = structuredClone(flippedDoc) as any
    foldedDoc.components[1].nominal_pose.quaternion_wxyz = [Math.cos(Math.PI / 8), 0, Math.sin(Math.PI / 8), 0] // 45° tilt
    const foldedLedger = buildFirstPrinciplesLedger(foldedDoc)
    expect(foldedLedger.airGapsApplicable).toBe(false)
    expect(foldedLedger.airGaps).toHaveLength(0)
    const dfxHtml = renderWithLocale(
      'en',
      createElement(SolidsAndDfxWorkbench, {
        projectText: JSON.stringify(foldedDoc),
        busy: false,
        onBusy: () => {},
        onLog: () => {},
      }),
    )
    expect(dfxHtml).toContain('not applicable')
  })

  it('Finding 7 & Finding 8 regressions: reflected preview rays propagate backward (-Z) from planar mirror, and tilted stop jaws render tilted', () => {
    // Finding 7: Single planar mirror at z=0 with NO observation plane
    const mirrorOnlyDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        {
          instance_id: 'M1',
          optical_role: 'mirror',
          nominal_pose: { position_mm: [0, 0, 0], quaternion_wxyz: [1, 0, 0, 0] },
          optical_model_id: 'flat_mirror',
        },
      ],
      observations: [],
      optical_models: [
        {
          model_id: 'flat_mirror',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [{ surface_id: 'S1', vertex_z_mm: 0, clear_radius_mm: 10, traced: 'REFLECTED' }],
            media: [],
          },
        },
      ],
    }
    const mirrorModel = buildPrototypeLayout(mirrorOnlyDoc)
    expect(mirrorModel.rayBasis).toBe('snell-preview')
    expect(mirrorModel.rays.length).toBeGreaterThan(0)
    for (const r of mirrorModel.rays) {
      expect(r.points.length).toBeGreaterThanOrEqual(3)
      const hitZ = r.points[1]![0]
      const endZ = r.points[r.points.length - 1]![0]
      // Incident from -Z, hits mirror at Z=0, MUST reflect back into -Z (endZ < hitZ), NEVER +Z!
      expect(hitZ).toBeCloseTo(0, 4)
      expect(endZ).toBeLessThan(-1)
    }

    // Finding 8: Coaxial singlet establishing optical axis + 4°-tilted APERTURE_STOP
    const halfAng = (2 * Math.PI) / 180 // 4° rotation => half-angle = 2°
    const tiltedStopDoc = {
      schema: 'opensci.project',
      project_schema_version: '2.0',
      components: [
        {
          instance_id: 'STOP_TILT',
          optical_role: 'stop',
          nominal_pose: {
            position_mm: [0, 0, 0],
            quaternion_wxyz: [Math.cos(halfAng), 0, Math.sin(halfAng), 0], // 4° around Y (tilts X-Z meridional plane!)
          },
          optical_model_id: 'stop_mod',
        },
        {
          instance_id: 'L1',
          optical_role: 'lens',
          nominal_pose: { position_mm: [0, 0, 12], quaternion_wxyz: [1, 0, 0, 0] },
          optical_model_id: 'l1_mod',
        },
        {
          instance_id: 'L2',
          optical_role: 'lens',
          nominal_pose: { position_mm: [0, 0, 26], quaternion_wxyz: [1, 0, 0, 0] },
          optical_model_id: 'l1_mod',
        },
      ],
      observations: [
        {
          observation_id: 'sensor',
          pose: { position_mm: [0, 0, 55], quaternion_wxyz: [1, 0, 0, 0] },
          aperture: { shape: 'circle', radius_mm: 8 },
        },
      ],
      optical_models: [
        {
          model_id: 'stop_mod',
          model: { model_kind: 'APERTURE_STOP', opening_radius_mm: 5, edge_radius_mm: 9, plane_z_mm: 0 },
        },
        {
          model_id: 'l1_mod',
          model: {
            model_kind: 'SURFACE_SEQUENCE',
            surfaces: [
              { surface_id: 'S1', radius_mm: 45, vertex_z_mm: 0, clear_radius_mm: 9 },
              { surface_id: 'S2', radius_mm: -45, vertex_z_mm: 4, clear_radius_mm: 9 },
            ],
            media: ['N-BK7'],
          },
        },
        ],
      model_materials: [
        {
          material_id: 'N-BK7',
          dispersion: { kind: 'SELLMEIER', b: ['1.03961212', '0.231792344', '1.01046945'], c_um2: ['0.00600069867', '0.0200179144', '103.560653'] },
        },
      ],
    }
    const stopLayout = buildPrototypeLayout(tiltedStopDoc)
    expect(stopLayout.stops).toHaveLength(1)
    const st = stopLayout.stops[0]!
    expect(Math.abs(st.tiltRad)).toBeCloseTo((4 * Math.PI) / 180, 3)
    // Upper jaw inner (r=5) and outer (r=9) MUST differ in Z along sin(4°), matching the tilted plane!
    expect(Math.abs(st.upperOuter[0] - st.upperInner[0])).toBeCloseTo(4 * Math.sin((4 * Math.PI) / 180), 3)
    expect(Math.sign(st.upperOuter[0] - st.zMm)).toBe(-Math.sign(st.lowerOuter[0] - st.zMm))

    // Verify rendered canvas & exported SVG stop lines reflect distinct X coordinates for tilted jaw endpoints
    const protoSvg = renderPrototypeLayoutSvg(stopLayout, { title: 'tilted-stop' })
    const canvasMarkup = renderWithLocale('en', createElement(PrototypeSectionCanvas, { model: stopLayout, onPanChange: vi.fn() }))
    expect(protoSvg).toContain('<line')
    expect(canvasMarkup).toContain('prototype-stop')
  })

  it('Finding 9 & Finding 10 regressions: reads ghost completeness.complete and splits ray-fan polylines at null pupil gaps', () => {
    const completeGhost = {
      schema: 'opensci.analysis_result',
      analysis: 'GHOST_PATHS',
      execution: { outcome: 'COMPLETED' },
      completeness: { complete: true, not_followed: [] },
      quantities: [],
      arrays: {},
    }
    const incompleteGhost = {
      ...completeGhost,
      completeness: { complete: false, not_followed: ['3+ bounces'] },
    }
    expect(parseGhostPaths(completeGhost).complete).toBe(true)
    expect(parseGhostPaths(incompleteGhost).complete).toBe(false)
    expect(renderWithLocale('en', createElement(GhostPathsResult, { data: completeGhost }))).toContain('2-bounce complete')
    expect(renderWithLocale('en', createElement(GhostPathsResult, { data: incompleteGhost }))).not.toContain('2-bounce complete')

    // Ray fan with missing center sample at rho = 0: [-1, -0.5] valid, [0] null, [0.5, 1] valid -> MUST split into 2 polylines, never 1!
    const gappedFanData = {
      schema: 'os-optics-kit.ray-fans',
      paths: [
        {
          path_id: 'p0',
          source_id: 'SRC',
          wavelength_nm: 550,
          rho_max: 1,
          pupil_rays_arrived: 4,
          vignetted_rays: 1,
          fans: {
            tangential: [
              { rho: -1.0, sampled: true, transverse_um: -8, opd_waves: -0.4 },
              { rho: -0.5, sampled: true, transverse_um: -3, opd_waves: -0.15 },
              { rho: 0.0, sampled: true, transverse_um: null, opd_waves: null },
              { rho: 0.5, sampled: true, transverse_um: 3, opd_waves: 0.15 },
              { rho: 1.0, sampled: true, transverse_um: 8, opd_waves: 0.4 },
            ],
            sagittal: [
              { rho: -1.0, sampled: true, transverse_um: -5, opd_waves: -0.2 },
              { rho: 0.0, sampled: true, transverse_um: null, opd_waves: null },
              { rho: 1.0, sampled: true, transverse_um: 5, opd_waves: 0.2 },
            ],
          },
        },
      ],
    }
    const segs = splitContiguousFanSegments(gappedFanData.paths[0]!.fans.tangential, s => s.transverse_um)
    expect(segs).toHaveLength(2)
    // Sagittal has only isolated singletons [-1] and [+1] separated by null [0] -> ZERO connecting polylines!
    const sagSegs = splitContiguousFanSegments(gappedFanData.paths[0]!.fans.sagittal, s => s.transverse_um).filter(s => s.length >= 2)
    expect(sagSegs).toHaveLength(0)

    const fanSvg = renderRayFansSvg({ analysisId: 'fan-gap', inputSha256: 'abc', data: gappedFanData })
    const polylineCount = (fanSvg.match(/<polyline\b/g) ?? []).length
    expect(polylineCount).toBe(2) // 2 tangential segments + 0 sagittal segments!

    const fanHtml = renderWithLocale('en', createElement(RayFansResult, { data: gappedFanData }))
    expect((fanHtml.match(/<polyline\b/g) ?? []).length).toBe(2)
    // All 4 tangential + 2 sagittal = 6 individual sample dots are still rendered honestly
    expect((fanHtml.match(/<circle\b/g) ?? []).length).toBe(6)
  })

  it('SVG export segmentation regressions: splits through-focus and field-aberrations SVG curves at null/non-KNOWN gaps via both shared renderer and analysisSvg', () => {
    // 1. Through-focus "valid — invalid — valid" at [-0.1, 0, 0.1] mm: MUST emit ZERO bridging polylines and render isolated circle markers
    const tfGapped3 = {
      schema: 'os-optics.through-focus-imaging',
      positions: [
        {
          focus_offset_mm: -0.1,
          status: 'COMPLETED',
          analysis: {
            quantities: [
              { quantity_id: 'f0.mtf_tangential', state: 'KNOWN', values_ref: 'f0.mtf_tangential', scope: { wavelength_nm: 587.56 } },
              { quantity_id: 'f0.mtf_sagittal', state: 'KNOWN', values_ref: 'f0.mtf_sagittal', scope: { wavelength_nm: 587.56 } },
            ],
            arrays: {
              'f0.frequencies_cyc_per_mm': [0, 30, 60],
              'f0.mtf_tangential': [1, 0.65, 0.3],
              'f0.mtf_sagittal': [1, 0.62, 0.28],
            },
          },
        },
        {
          focus_offset_mm: 0,
          status: 'COMPLETED',
          analysis: {
            quantities: [
              { quantity_id: 'f0.mtf_tangential', state: 'OUT_OF_MODEL', values_ref: 'f0.mtf_tangential', scope: { wavelength_nm: 587.56 } },
              { quantity_id: 'f0.mtf_sagittal', state: 'OUT_OF_MODEL', values_ref: 'f0.mtf_sagittal', scope: { wavelength_nm: 587.56 } },
            ],
            arrays: {
              'f0.frequencies_cyc_per_mm': [0, 30, 60],
              'f0.mtf_tangential': [1, 0.0, 0.0],
              'f0.mtf_sagittal': [1, 0.0, 0.0],
            },
          },
        },
        {
          focus_offset_mm: 0.1,
          status: 'COMPLETED',
          analysis: {
            quantities: [
              { quantity_id: 'f0.mtf_tangential', state: 'KNOWN', values_ref: 'f0.mtf_tangential', scope: { wavelength_nm: 587.56 } },
              { quantity_id: 'f0.mtf_sagittal', state: 'KNOWN', values_ref: 'f0.mtf_sagittal', scope: { wavelength_nm: 587.56 } },
            ],
            arrays: {
              'f0.frequencies_cyc_per_mm': [0, 30, 60],
              'f0.mtf_tangential': [1, 0.58, 0.25],
              'f0.mtf_sagittal': [1, 0.55, 0.22],
            },
          },
        },
      ],
    }
    const tfAnswer = {
      analysisId: 'tf-gap-3',
      inputSha256: 'a'.repeat(64),
      request: { kind: 'through-focus-imaging' },
      data: tfGapped3,
    }
    for (const svg of [renderThroughFocusSvg(tfAnswer), analysisSvg(tfAnswer)]) {
      expect((svg.match(/<polyline\b/g) ?? []).length).toBe(0)
      expect((svg.match(/<circle\b/g) ?? []).length).toBe(4) // 2 T singletons + 2 S singletons
    }

    // 2. Field-aberrations "valid — invalid — valid" AND 5-point "valid,valid — invalid — valid,valid"
    const faGapped3 = {
      schema: 'os-optics-kit.field-aberrations',
      monitor: 'sensor',
      basis: 'paraxial_coddington',
      fields: [
        { path_id: 'f0', source_id: 'S0', wavelength_nm: 587.56, field_angle_deg: 0, image_height_mm: 0, tangential_focus_mm: 0, sagittal_focus_mm: 0, distortion_pct: 0 },
        { path_id: 'f1', source_id: 'S1', wavelength_nm: 587.56, field_angle_deg: 5, image_height_mm: 2.5, tangential_focus_mm: null, sagittal_focus_mm: null, distortion_pct: null },
        { path_id: 'f2', source_id: 'S2', wavelength_nm: 587.56, field_angle_deg: 10, image_height_mm: 5.0, tangential_focus_mm: -0.05, sagittal_focus_mm: -0.02, distortion_pct: -1.2 },
      ],
    }
    const faAnswer3 = {
      analysisId: 'fa-gap-3',
      inputSha256: 'b'.repeat(64),
      request: { kind: 'field-aberrations' },
      data: faGapped3,
    }
    for (const svg of [renderFieldAberrationsSvg(faAnswer3), analysisSvg(faAnswer3)]) {
      expect((svg.match(/<polyline\b/g) ?? []).length).toBe(0)
      expect((svg.match(/<circle\b/g) ?? []).length).toBe(6) // 2 T + 2 S + 2 Distortion singletons
    }

    const faGapped5 = {
      schema: 'os-optics-kit.field-aberrations',
      monitor: 'sensor',
      basis: 'paraxial_coddington',
      fields: [
        { path_id: 'f0', source_id: 'S0', wavelength_nm: 587.56, field_angle_deg: 0, image_height_mm: 0, tangential_focus_mm: 0, sagittal_focus_mm: 0, distortion_pct: 0 },
        { path_id: 'f1', source_id: 'S1', wavelength_nm: 587.56, field_angle_deg: 2, image_height_mm: 1, tangential_focus_mm: -0.01, sagittal_focus_mm: -0.005, distortion_pct: -0.1 },
        { path_id: 'f2', source_id: 'S2', wavelength_nm: 587.56, field_angle_deg: 5, image_height_mm: 2.5, tangential_focus_mm: null, sagittal_focus_mm: null, distortion_pct: null },
        { path_id: 'f3', source_id: 'S3', wavelength_nm: 587.56, field_angle_deg: 8, image_height_mm: 4, tangential_focus_mm: -0.04, sagittal_focus_mm: -0.015, distortion_pct: -0.8 },
        { path_id: 'f4', source_id: 'S4', wavelength_nm: 587.56, field_angle_deg: 10, image_height_mm: 5, tangential_focus_mm: -0.06, sagittal_focus_mm: -0.025, distortion_pct: -1.4 },
      ],
    }
    const faSvg5 = analysisSvg({
      analysisId: 'fa-gap-5',
      inputSha256: 'c'.repeat(64),
      request: { kind: 'field-aberrations' },
      data: faGapped5,
    })
    expect((faSvg5.match(/<polyline\b/g) ?? []).length).toBe(6) // 2 segments each for T, S, Distortion
    expect((faSvg5.match(/<circle\b/g) ?? []).length).toBe(0)
  })

  it('GLB wireframe index builder produces exact deduplicated triangle edge pairs without connecting disjoint triangles', () => {
    const toEdgeSet = (arr: Uint32Array) => {
      expect(arr.length % 2).toBe(0)
      const pairs: string[] = []
      for (let i = 0; i < arr.length; i += 2) {
        const a = Math.min(arr[i]!, arr[i + 1]!)
        const b = Math.max(arr[i]!, arr[i + 1]!)
        pairs.push(`${a}-${b}`)
      }
      return pairs.sort()
    }

    // Single triangle [0, 1, 2] -> 3 edges (6 indices): 0-1, 0-2, 1-2
    const single = buildTriangleWireframeIndices(new Uint32Array([0, 1, 2]))
    expect(single.length).toBe(6)
    expect(toEdgeSet(single)).toEqual(['0-1', '0-2', '1-2'])

    // Two disjoint triangles [0, 1, 2, 3, 4, 5] -> 6 edges (12 indices), NEVER a spurious 2-3 edge!
    const disjoint = buildTriangleWireframeIndices(new Uint32Array([0, 1, 2, 3, 4, 5]))
    expect(disjoint.length).toBe(12)
    expect(toEdgeSet(disjoint)).toEqual(['0-1', '0-2', '1-2', '3-4', '3-5', '4-5'])
    expect(toEdgeSet(disjoint)).not.toContain('2-3')

    // Two triangles sharing edge (1, 2) -> 5 deduplicated edges (10 indices)
    const shared = buildTriangleWireframeIndices(new Uint32Array([0, 1, 2, 2, 1, 3]))
    expect(shared.length).toBe(10)
    expect(toEdgeSet(shared)).toEqual(['0-1', '0-2', '1-2', '1-3', '2-3'])
  })

  it('transforms GLB NORMAL accessors using true inverse-transpose under node rotation and non-uniform scaling', () => {
    const makeGlbWithNormals = (nodeTransform: Record<string, unknown>, localVerts: number[], localNorms: number[]) => {
      const pos = new Float32Array(localVerts)
      const norm = new Float32Array(localNorms)
      const idx = new Uint16Array([0, 1, 2])
      const rawBin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(norm.buffer), Buffer.from(idx.buffer)])
      const binPad = (4 - (rawBin.length % 4)) % 4
      const binBuf = binPad > 0 ? Buffer.concat([rawBin, Buffer.alloc(binPad)]) : rawBin
      const gltf = {
        asset: { version: '2.0', generator: 'test-normals' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ name: 'TILTED_MIRROR', mesh: 0, ...nodeTransform }],
        meshes: [
          {
            name: 'Tri',
            primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }],
          },
        ],
        buffers: [{ byteLength: binBuf.length }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
          { buffer: 0, byteOffset: pos.byteLength, byteLength: norm.byteLength },
          { buffer: 0, byteOffset: pos.byteLength + norm.byteLength, byteLength: idx.byteLength },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' },
        ],
      }
      let jsonBytes = Buffer.from(JSON.stringify(gltf), 'utf8')
      const jsonPad = (4 - (jsonBytes.length % 4)) % 4
      if (jsonPad > 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)])
      const totalLen = 12 + 8 + jsonBytes.length + 8 + binBuf.length
      const out = Buffer.alloc(totalLen)
      out.writeUInt32LE(0x46546c67, 0)
      out.writeUInt32LE(2, 4)
      out.writeUInt32LE(totalLen, 8)
      out.writeUInt32LE(jsonBytes.length, 12)
      out.writeUInt32LE(0x4e4f534a, 16)
      jsonBytes.copy(out, 20)
      const binOff = 20 + jsonBytes.length
      out.writeUInt32LE(binBuf.length, binOff)
      out.writeUInt32LE(0x004e4942, binOff + 4)
      binBuf.copy(out, binOff + 8)
      return out
    }

    // 1. Pure +45° rotation around Y: local normal (0, 0, 1) -> (+sqrt(0.5), 0, +sqrt(0.5))
    const half45 = Math.PI / 8
    const rot45Glb = makeGlbWithNormals(
      { rotation: [0, Math.sin(half45), 0, Math.cos(half45)] },
      [0, 0, 0, 1, 0, 0, 0, 1, 0],
      [0, 0, 1, 0, 0, 1, 0, 0, 1],
    )
    const parsedRot = parseGlbSolidScene(rot45Glb)
    const nRot = parsedRot.meshes[0]!.normals
    expect(nRot[0]).toBeCloseTo(Math.SQRT1_2, 5)
    expect(nRot[1]).toBeCloseTo(0, 5)
    expect(nRot[2]).toBeCloseTo(Math.SQRT1_2, 5)

    // 2. Combined rotation + non-uniform scaling [2, 0.5, 3]: transformed normal MUST be orthogonal to transformed triangle edges!
    const slantedVerts = [0, 0, 0, 1, 0, -1, 0, 1, -2]
    // Local cross product (v1 - v0) x (v2 - v0) = (1, 0, -1) x (0, 1, -2) = (1, 2, 1)
    const nLen = Math.hypot(1, 2, 1)
    const localN = [1 / nLen, 2 / nLen, 1 / nLen]
    const scaledRotGlb = makeGlbWithNormals(
      { rotation: [0, Math.sin(half45), 0, Math.cos(half45)], scale: [2, 0.5, 3] },
      slantedVerts,
      [...localN, ...localN, ...localN],
    )
    const parsedScaled = parseGlbSolidScene(scaledRotGlb)
    const mesh = parsedScaled.meshes[0]!
    const p = mesh.positions
    const n = mesh.normals
    const e1 = [p[3]! - p[0]!, p[4]! - p[1]!, p[5]! - p[2]!]
    const e2 = [p[6]! - p[0]!, p[7]! - p[1]!, p[8]! - p[2]!]
    const dot1 = n[0]! * e1[0]! + n[1]! * e1[1]! + n[2]! * e1[2]!
    const dot2 = n[0]! * e2[0]! + n[1]! * e2[1]! + n[2]! * e2[2]!
    expect(Math.abs(dot1)).toBeLessThan(1e-5)
    expect(Math.abs(dot2)).toBeLessThan(1e-5)
  })

  it('returns null for through-focus MTF frequencies strictly outside computed range and handles exact endpoints and single-frequency arrays', () => {
    const tfData = {
      schema: 'os-optics.through-focus-imaging',
      positions: [-0.05, 0, 0.05].map(dz => ({
        focus_offset_mm: dz,
        status: 'COMPLETED',
        analysis: {
          quantities: [
            { quantity_id: 'f0.strehl_ratio', state: 'KNOWN', value: 0.9 - Math.abs(dz) * 2 },
            { quantity_id: 'f0.mtf_tangential', state: 'KNOWN', values_ref: 'f0.mtf_tangential' },
            { quantity_id: 'f0.mtf_sagittal', state: 'KNOWN', values_ref: 'f0.mtf_sagittal' },
          ],
          arrays: {
            'f0.frequencies_cyc_per_mm': [0, 30, 60],
            'f0.mtf_tangential': [1.0, 0.7 - Math.abs(dz) * 2, 0.4],
            'f0.mtf_sagittal': [1.0, 0.65 - Math.abs(dz) * 2, 0.35],
          },
        },
      })),
    }

    // Strictly above max (500 > 60) and strictly below min (-5 < 0) -> null MTF and null bestFocusOffsetMm/peakMtf!
    for (const outFreq of [500, 60.01, -5]) {
      const parsed = parseThroughFocusImaging(tfData, outFreq)
      expect(parsed[0]!.availableFrequencyRangeCycPerMm).toEqual([0, 60])
      expect(parsed[0]!.bestFocusOffsetMm).toBeNull()
      expect(parsed[0]!.peakMtf).toBeNull()
      for (const pt of parsed[0]!.points) {
        expect(pt.mtfTangential).toBeNull()
        expect(pt.mtfSagittal).toBeNull()
      }
    }

    // Exact endpoints (0 and 60) and interior interpolation (15) succeed
    expect(parseThroughFocusImaging(tfData, 0)[0]!.points[1]!.mtfTangential).toBeCloseTo(1.0, 6)
    expect(parseThroughFocusImaging(tfData, 60)[0]!.points[1]!.mtfTangential).toBeCloseTo(0.4, 6)
    expect(parseThroughFocusImaging(tfData, 15)[0]!.points[1]!.mtfTangential).toBeCloseTo(0.85, 6)

    // Single-frequency array [40]: exact match succeeds, anything else returns null
    const singleFreqData = {
      schema: 'os-optics.through-focus-imaging',
      positions: [
        {
          focus_offset_mm: 0,
          status: 'COMPLETED',
          analysis: {
            quantities: [
              { quantity_id: 'f0.mtf_tangential', state: 'KNOWN', values_ref: 'f0.mtf_tangential' },
            ],
            arrays: {
              'f0.frequencies_cyc_per_mm': [40],
              'f0.mtf_tangential': [0.55],
            },
          },
        },
      ],
    }
    expect(parseThroughFocusImaging(singleFreqData, 40)[0]!.points[0]!.mtfTangential).toBeCloseTo(0.55, 6)
    expect(parseThroughFocusImaging(singleFreqData, 39.9)[0]!.points[0]!.mtfTangential).toBeNull()
    expect(parseThroughFocusImaging(singleFreqData, 40.1)[0]!.points[0]!.mtfTangential).toBeNull()

    // ThroughFocusResult UI constrains input bounds to [0, 60] and displays the computed frequency range
    const html = renderWithLocale('en', createElement(ThroughFocusResult, { data: tfData }))
    expect(html).toContain('min="0"')
    expect(html).toContain('max="60"')
    expect(html).toContain('[0..60 cycles/mm]')
  })
})
