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
  })
})
