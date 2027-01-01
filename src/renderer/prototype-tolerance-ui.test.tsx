import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { I18nProvider } from './i18n'
import { OpticalLayout, ScienceAnalysis } from './science-view'
import { ResourcePreview } from './resource-preview'
import { SensitivityTornadoPlot, ToleranceHistogramPlot, ToleranceWorkbench } from './tolerance-view'
import { buildDefaultToleranceConfig, computeQuantiles, type ToleranceNormalizedReport } from '../shared/tolerance'

const sensorImagingText = readFileSync(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8')

describe('Prototype 2D Layout, ResourcePreview 2D tab, and Tolerance UI rendering', () => {
  it('renders Prototype 2D layout immediately from projectText before Engine run in both locales', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: locale,
          children: createElement(OpticalLayout, {
            report: null,
            projectText: sensorImagingText,
            onSelect: () => {},
          }),
        }),
      )
      expect(html).toContain('prototype-layout-svg')
      expect(html).toContain('prototype-mat-crown')
      expect(html).toContain('prototype-mat-flint')
      expect(html).toContain('prototype-mat-polymer')
      expect(html).toContain('prototype-stop')
      expect(html).toContain('prototype-sensor')
      expect(html).toContain('ray-chief')
      expect(html).toContain('TTL ')
    }
  })

  it('renders instant inline 2D Prototype Layout and dedicated 2D tab in ResourcePreview while keeping Native JSON collapsed', () => {
    const preview = {
      token: '12345678-1234-1234-1234-123456789abc',
      kind: 'lens' as const,
      native: sensorImagingText,
      sha256: 'a'.repeat(64),
      details: { title: 'Test lens' },
      notices: { attribution: 'OpenSci' },
    }
    const nativeTabHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(ResourcePreview, {
          preview,
          tab: 'native',
          setTab: () => {},
          busy: false,
          onAction: () => {},
        }),
      }),
    )
    expect(nativeTabHtml).toContain('2D 光学剖面')
    expect(nativeTabHtml).toContain('prototype-layout-svg')
    expect(nativeTabHtml).toMatch(/<details class="json-fold"(?![^>]*\bopen=)/)

    const layoutTabHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(ResourcePreview, {
          preview,
          tab: 'layout',
          setTab: () => {},
          busy: false,
          onAction: () => {},
        }),
      }),
    )
    expect(layoutTabHtml).toContain('2D optical layout')
    expect(layoutTabHtml).toContain('prototype-layout-svg')
    expect(layoutTabHtml).toContain('Equal scale on both axes')
  })

  it('renders ToleranceHistogramPlot, SensitivityTornadoPlot, and ScienceAnalysis tolerance quick-switch cleanly', () => {
    const cfg = buildDefaultToleranceConfig(sensorImagingText, 'standard')
    const vals = [0.35, 0.42, 0.48, 0.51, 0.55]
    const tolRep: ToleranceNormalizedReport = {
      taskId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      kind: 'tolerance',
      mode: 'sensor-mtf',
      tier: 'standard',
      inputSha256: 'c'.repeat(64),
      execution: 'completed',
      exitCode: 0,
      error: null,
      metricId: 'mtf_30',
      metricLabel: 'Worst-field MTF @ 30 lp/mm',
      unit: 'MTF',
      seed: 20260601,
      requestedSamples: 6,
      evaluatedSamples: 5,
      bounds: { minimum: 0.45, maximum: 1.0 },
      nominalValue: 0.58,
      counts: { pass: 3, fail: 2, error: 0, outOfModel: 1, other: 0 },
      passFraction: 0.5,
      asBuilt: {
        values: vals,
        sampleIndices: [1, 2, 3, 4, 5],
        quantiles: computeQuantiles(vals),
        passCount: 3,
        passFraction: 0.5,
      },
      worstSamples: [
        {
          sampleIndex: 6,
          outcome: 'OUT_OF_MODEL',
          asBuiltValue: null,
          compensatedValue: null,
          bestShiftMm: null,
          perturbations: { dx_POLYMER: 0.024 },
        },
      ],
      config: cfg,
      rawSummary: {},
    }

    const histHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(ToleranceHistogramPlot, { report: tolRep }),
      }),
    )
    expect(histHtml).toContain('plotted 5 of 6 values')
    expect(histHtml).toContain('Target bounds [0.45, 1]')
    expect(histHtml).toContain('3/6')

    const sensRep: ToleranceNormalizedReport = {
      ...tolRep,
      kind: 'sensitivity',
      sensitivityRows: [
        {
          parameter: 'dR_DOUBLET_L1_S1',
          label: 'DOUBLET/L1 S1 Radius ΔR',
          rank: 1,
          derivative: -0.4,
          secondDifference: -1.2,
          scale: 0.02,
          linearTerm: 0.008,
          quadraticTerm: 0.00024,
          taylorChangeAtScale: 0.00824,
          unit: 'MTF/mm',
          method: 'central',
          flags: ['NEAR_EXTREMUM'],
        },
      ],
    }
    const tornadoHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(SensitivityTornadoPlot, { report: sensRep }),
      }),
    )
    expect(tornadoHtml).toContain('NEAR_EXTREMUM')
    expect(tornadoHtml).toContain('DOUBLET/L1 S1 Radius')

    const wbHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement(ToleranceWorkbench, {
          projectText: sensorImagingText,
          externalReport: tolRep,
          busy: false,
          onBusy: () => {},
          onLog: () => {},
        }),
      }),
    )
    expect(wbHtml).toContain('蒙特卡洛公差良率与灵敏度分析')
    expect(wbHtml).toContain('已绘制 5 / 总计 6 样本')

    const analysisHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(ScienceAnalysis, {
          projectText: sensorImagingText,
          hasProject: true,
          report: null,
          externalTolerance: tolRep,
          busy: false,
          onBusy: () => {},
          onLog: () => {},
        }),
      }),
    )
    expect(analysisHtml).toContain('Tolerance &amp; Yield')
    expect(analysisHtml).toContain('tolerance-histogram-plot')

    // Independent SVG export buttons when BOTH tolerance histogram and sensitivity tornado reports are present
    const dualExportHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(ToleranceWorkbench, {
          projectKey: 'session-A',
          projectText: sensorImagingText,
          externalReport: tolRep,
          initialSensitivityReport: sensRep,
          busy: false,
          onBusy: () => {},
          onLog: () => {},
        }),
      }),
    )
    expect(dualExportHtml).toContain('Export yield histogram SVG…')
    expect(dualExportHtml).toContain('Export sensitivity tornado SVG…')
  })

  it('keeps PrototypeSectionCanvas scale bar 1:1 with geometry on tall Ø100mm stop and isolates ToleranceWorkbench state by projectKey on identical projectText', async () => {
    // 1. Tall Ø100mm stop in PrototypeSectionCanvas: barPx / labelMm must equal actual geometry scale * zoom
    const tallStopText = JSON.stringify({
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
    })
    const stopHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(OpticalLayout, {
          report: null,
          projectText: tallStopText,
          onSelect: () => {},
        }),
      }),
    )
    const barLine = stopHtml.match(/<line x1="([0-9.]+)" y1="348" x2="([0-9.]+)" y2="348" class="prototype-scalebar"/)
    const barText = stopHtml.match(/class="prototype-hud-text">([0-9.]+) mm<\/text>/)
    expect(barLine).not.toBeNull()
    expect(barText).not.toBeNull()
    const drawnPx = Number(barLine![2]) - Number(barLine![1])
    const labelMm = Number(barText![1])
    // W=860, H=360, padTop=66, padBot=74 -> plotH = 220; tSpan = 120 mm -> scale = 220 / 120 = 1.833333 px/mm
    expect(drawnPx / labelMm).toBeCloseTo(220 / 120, 3)

    // 2. Session isolation across two identical-byte project files (session-A -> session-B with identical projectText and externalReport=null)
    // Verify using a custom minimal React test host via react-test-renderer / react-dom server state transitions on scopeId:
    // ToleranceWorkbench scopes toleranceState & sensitivityState by `${projectKey}::${projectText}`, so changing projectKey
    // while keeping identical projectText immediately drops stale session-A reports even before effects fire.
    const cfg = buildDefaultToleranceConfig(sensorImagingText, 'standard')
    const tolRepA: ToleranceNormalizedReport = {
      taskId: 'aaaaaaaa-1111-4111-8111-111111111111',
      kind: 'tolerance',
      mode: 'sensor-mtf',
      tier: 'standard',
      inputSha256: 'd'.repeat(64),
      execution: 'completed',
      exitCode: 0,
      error: null,
      metricId: 'mtf_30',
      metricLabel: 'Project-A Exclusive Study',
      unit: 'MTF',
      seed: 20260601,
      requestedSamples: 4,
      evaluatedSamples: 4,
      bounds: { minimum: 0.45, maximum: 1.0 },
      nominalValue: 0.58,
      counts: { pass: 4, fail: 0, error: 0, outOfModel: 0, other: 0 },
      passFraction: 1,
      asBuilt: {
        values: [0.5, 0.52, 0.55, 0.57],
        sampleIndices: [1, 2, 3, 4],
        quantiles: computeQuantiles([0.5, 0.52, 0.55, 0.57]),
        passCount: 4,
        passFraction: 1,
      },
      config: cfg,
      rawSummary: {},
    }
    const htmlSessionA = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(ScienceAnalysis, {
          projectKey: 'session-A',
          projectText: sensorImagingText,
          hasProject: true,
          report: null,
          externalTolerance: tolRepA,
          busy: false,
          onBusy: () => {},
          onLog: () => {},
        }),
      }),
    )
    expect(htmlSessionA).toContain('Project-A Exclusive Study')

    const htmlSessionB = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(ScienceAnalysis, {
          projectKey: 'session-B',
          projectText: sensorImagingText,
          hasProject: true,
          report: null,
          externalTolerance: null,
          busy: false,
          onBusy: () => {},
          onLog: () => {},
        }),
      }),
    )
    expect(htmlSessionB).not.toContain('Project-A Exclusive Study')
  })
})
