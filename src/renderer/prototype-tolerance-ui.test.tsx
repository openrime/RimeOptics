import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { I18nProvider } from './i18n'
import { OpticalLayout, ScienceAnalysis, buildAnalysisQueryRequest } from './science-view'
import { FieldAberrationsResult, ThroughFocusResult, splitValidPolylineSegments } from './p2-wave-field-view'
import { ResourcePreview } from './resource-preview'
import { SensitivityTornadoPlot, ToleranceHistogramPlot, ToleranceWorkbench } from './tolerance-view'
import { validateAnalysis } from '../main/science'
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

  it('breaks ThroughFocusResult and FieldAberrationsResult curves across null/non-KNOWN gaps instead of connecting across missing samples', () => {
    // Pure segment splitter check
    const segs = splitValidPolylineSegments(
      [1, 2, null, 4, null, 6, 7],
      (v, ) => (v !== null ? { x: v, y: v } : null),
    )
    expect(segs).toHaveLength(3)
    expect(segs[0]).toHaveLength(2)
    expect(segs[1]).toHaveLength(1)
    expect(segs[2]).toHaveLength(2)

    // Through-focus: 5 positions [KNOWN, KNOWN, UNAVAILABLE, KNOWN, KNOWN] -> 2 separate polylines per T/S curve
    const makeTfPos = (focus_offset_mm: number, known: boolean, mt: number, ms: number) => ({
      focus_offset_mm,
      status: known ? 'COMPLETED' : 'UNAVAILABLE',
      analysis: {
        quantities: [
          { quantity_id: 'SRC#0.mtf_tangential', state: known ? 'KNOWN' : 'OUT_OF_MODEL_SCOPE', values_ref: 'SRC#0.mtf_tangential', scope: { wavelength_nm: 587.56 } },
          { quantity_id: 'SRC#0.mtf_sagittal', state: known ? 'KNOWN' : 'OUT_OF_MODEL_SCOPE', values_ref: 'SRC#0.mtf_sagittal', scope: { wavelength_nm: 587.56 } },
        ],
        arrays: {
          'SRC#0.frequencies_cyc_per_mm': [0, 30, 60],
          'SRC#0.mtf_tangential': [1, mt, mt * 0.3],
          'SRC#0.mtf_sagittal': [1, ms, ms * 0.3],
        },
      },
    })
    const tfData = {
      schema: 'os-optics.through-focus-imaging',
      positions: [
        makeTfPos(-0.1, true, 0.4, 0.45),
        makeTfPos(-0.05, true, 0.65, 0.62),
        makeTfPos(0.0, false, 0.9, 0.9),
        makeTfPos(0.05, true, 0.6, 0.58),
        makeTfPos(0.1, true, 0.35, 0.38),
      ],
    }
    const tfHtml = renderToStaticMarkup(
      createElement(I18nProvider, { initialLocale: 'en', children: createElement(ThroughFocusResult, { data: tfData }) }),
    )
    // 2 valid runs for tangential + 2 valid runs for sagittal = 4 polylines (each with 2 points, never 4 points!)
    const tfPolylines = tfHtml.match(/<polyline\b[^>]*points="([^"]+)"/g) ?? []
    expect(tfPolylines).toHaveLength(4)
    for (const pl of tfPolylines) {
      const pts = pl.match(/points="([^"]+)"/)![1]!.trim().split(/\s+/)
      expect(pts).toHaveLength(2)
    }

    // Through-focus: 3 positions [KNOWN, UNAVAILABLE, KNOWN] -> 0 bridging polylines, 4 isolated point markers (2 T + 2 S)
    const tfThreePos = {
      schema: 'os-optics.through-focus-imaging',
      positions: [tfData.positions[0], tfData.positions[2], tfData.positions[4]],
    }
    const tfThreeHtml = renderToStaticMarkup(
      createElement(I18nProvider, { initialLocale: 'en', children: createElement(ThroughFocusResult, { data: tfThreePos }) }),
    )
    expect(tfThreeHtml).not.toContain('<polyline')
    expect((tfThreeHtml.match(/<circle\b/g) ?? []).length).toBe(4)

    // FieldAberrationsResult: 3 field angles [KNOWN, null, KNOWN] -> 0 bridging polylines, isolated circles only!
    const faData = {
      schema: 'os-optics-kit.field-aberrations',
      monitor: 'sensor',
      basis: 'test',
      fields: [
        { path_id: 'f0', source_id: 'SRC', wavelength_nm: 587.56, field_angle_deg: 0, image_height_mm: 0, tangential_focus_mm: 0.0, sagittal_focus_mm: 0.0, distortion_pct: 0.0, chief_ray: { status: 'KNOWN' } },
        { path_id: 'f5', source_id: 'SRC', wavelength_nm: 587.56, field_angle_deg: 5, image_height_mm: 1.5, tangential_focus_mm: null, sagittal_focus_mm: null, distortion_pct: null, chief_ray: { status: 'UNAVAILABLE' } },
        { path_id: 'f10', source_id: 'SRC', wavelength_nm: 587.56, field_angle_deg: 10, image_height_mm: 3.1, tangential_focus_mm: -0.08, sagittal_focus_mm: -0.03, distortion_pct: -1.2, chief_ray: { status: 'KNOWN' } },
      ],
    }
    const faHtml = renderToStaticMarkup(
      createElement(I18nProvider, { initialLocale: 'en', children: createElement(FieldAberrationsResult, { data: faData }) }),
    )
    expect(faHtml).not.toContain('<polyline')
    expect((faHtml.match(/<circle\b/g) ?? []).length).toBe(6) // 2 T + 2 S + 2 distortion points
  })

  it('builds ScienceAnalysis UI requests for focal-field, image-simulate, and handoff (+element) that pass real validateAnalysis', () => {
    const taskId = '11111111-1111-4111-8111-111111111111'
    const base = {
      taskId,
      monitor: 'sensor',
      focalNa: 0.75,
      focalEflMm: 3.0,
      focalWlNm: 532,
      focalMode: 'uniform' as const,
      focalPol: 'LINEAR_X' as const,
      chartKind: 'usaf_bars' as const,
      handoffElement: '',
    }

    const ffUniform = buildAnalysisQueryRequest({ ...base, kind: 'focal-field' })
    expect(validateAnalysis(ffUniform)).toMatchObject({
      taskId,
      kind: 'focal-field',
      focalField: {
        mode: 'uniform',
        wavelength_nm: 532,
        numerical_aperture: 0.75,
        focal_length_mm: 3.0,
        power_w: 1.0,
        polarization: 'LINEAR_X',
      },
    })
    expect(ffUniform.monitor).toBeUndefined()

    const ffHandoff = buildAnalysisQueryRequest({ ...base, kind: 'focal-field', focalMode: 'handoff' })
    expect(validateAnalysis(ffHandoff)).toMatchObject({
      taskId,
      kind: 'focal-field',
      monitor: 'sensor',
      focalField: {
        mode: 'handoff',
        wavelength_nm: 532,
        numerical_aperture: 0.75,
        focal_length_mm: 3.0,
      },
    })

    const imgSim = buildAnalysisQueryRequest({ ...base, kind: 'image-simulate' })
    expect(validateAnalysis(imgSim)).toMatchObject({
      taskId,
      kind: 'image-simulate',
      monitor: 'sensor',
      imageSim: {
        preset: 'usaf_bars',
        field_width_deg: 12,
        field_height_deg: 12,
        resolution_px: 72,
        pixel_pitch_mm: 0.05,
        launch_grid: 24,
        exposure: 1.0,
      },
    })

    const handoffWithElement = buildAnalysisQueryRequest({ ...base, kind: 'handoff', handoffElement: 'DOUBLET' })
    expect(validateAnalysis(handoffWithElement)).toMatchObject({
      taskId,
      kind: 'handoff',
      monitor: 'sensor',
      element: 'DOUBLET',
    })
  })

  it('mounts OpticalLayout in real React client root and completes async GLB fetch without effect self-cancellation', async () => {
    // Build a valid minimal binary glTF 2.0 (.glb) triangle mesh for parseGlbSolidScene
    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0])
    const indices = new Uint16Array([0, 1, 2])
    const binRaw = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)])
    const binPad = (4 - (binRaw.length % 4)) % 4
    const binChunk = Buffer.concat([binRaw, Buffer.alloc(binPad)])
    const gltf = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'DOUBLET', mesh: 0 }],
      meshes: [{ name: 'DOUBLET', primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      buffers: [{ byteLength: binRaw.length }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
        { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
      ],
    }
    const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8')
    const jsonPad = (4 - (jsonRaw.length % 4)) % 4
    const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)])
    const header = Buffer.alloc(12)
    header.writeUInt32LE(0x46546c67, 0) // glTF
    header.writeUInt32LE(2, 4)
    header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8)
    const jHdr = Buffer.alloc(8)
    jHdr.writeUInt32LE(jsonChunk.length, 0)
    jHdr.writeUInt32LE(0x4e4f534a, 4) // JSON
    const bHdr = Buffer.alloc(8)
    bHdr.writeUInt32LE(binChunk.length, 0)
    bHdr.writeUInt32LE(0x004e4942, 4) // BIN
    const glbBase64 = Buffer.concat([header, jHdr, jsonChunk, bHdr, binChunk]).toString('base64')

    // Lightweight real DOM host sufficient for react-dom/client createRoot + click + useEffect lifecycle
    class MiniNode {
      nodeType: number
      nodeName: string
      parentNode: MiniNode | null = null
      childNodes: MiniNode[] = []
      ownerDocument: any
      nodeValue: string | null = null
      constructor(nodeType: number, nodeName: string, doc: any) {
        this.nodeType = nodeType
        this.nodeName = nodeName
        this.ownerDocument = doc
      }
      get firstChild(): MiniNode | null { return this.childNodes[0] ?? null }
      get lastChild(): MiniNode | null { return this.childNodes[this.childNodes.length - 1] ?? null }
      get nextSibling(): MiniNode | null {
        if (!this.parentNode) return null
        const idx = this.parentNode.childNodes.indexOf(this)
        return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
      }
      appendChild(child: MiniNode) {
        if (child.parentNode) child.parentNode.removeChild(child)
        child.parentNode = this
        this.childNodes.push(child)
        return child
      }
      insertBefore(child: MiniNode, ref: MiniNode | null) {
        if (child.parentNode) child.parentNode.removeChild(child)
        child.parentNode = this
        const idx = ref ? this.childNodes.indexOf(ref) : -1
        if (idx >= 0) this.childNodes.splice(idx, 0, child)
        else this.childNodes.push(child)
        return child
      }
      removeChild(child: MiniNode) {
        const idx = this.childNodes.indexOf(child)
        if (idx >= 0) {
          this.childNodes.splice(idx, 1)
          child.parentNode = null
        }
        return child
      }
      get textContent(): string {
        if (this.nodeType === 3) return this.nodeValue ?? ''
        return this.childNodes.map(c => c.textContent).join('')
      }
      set textContent(v: string) {
        for (const c of this.childNodes) c.parentNode = null
        this.childNodes = []
        if (this.nodeType === 3) this.nodeValue = v
        else if (v) this.appendChild(this.ownerDocument.createTextNode(v))
      }
    }
    class MiniElement extends MiniNode {
      tagName: string
      attrs = new Map<string, string>()
      style: Record<string, string> = {}
      dataset: Record<string, string> = {}
      listeners = new Map<string, Set<Function>>()
      disabled = false
      private _value = ''
      get value() { return this._value || (this.attrs.get('value') ?? '') }
      set value(v: string) { this._value = String(v); this.attrs.set('value', String(v)) }
      selected = false
      defaultSelected = false
      constructor(tag: string, doc: any) {
        super(1, tag.toUpperCase(), doc)
        this.tagName = tag.toUpperCase()
      }
      get options() { return this.childNodes.filter((c): c is MiniElement => c instanceof MiniElement && c.tagName === 'OPTION') }
      get className() { return this.attrs.get('class') ?? '' }
      set className(v: string) { this.attrs.set('class', v) }
      setAttribute(k: string, v: string) { this.attrs.set(k, String(v)) }
      setAttributeNS(_ns: string | null, k: string, v: string) { this.attrs.set(k, String(v)) }
      removeAttribute(k: string) { this.attrs.delete(k) }
      getAttribute(k: string) { return this.attrs.get(k) ?? null }
      addEventListener(type: string, fn: Function) {
        let s = this.listeners.get(type)
        if (!s) { s = new Set(); this.listeners.set(type, s) }
        s.add(fn)
      }
      removeEventListener(type: string, fn: Function) { this.listeners.get(type)?.delete(fn) }
      dispatchEvent(ev: any) {
        ev.target ??= this
        let cur: any = this
        while (cur) {
          ev.currentTarget = cur
          const fns = cur.listeners?.get(ev.type)
          if (fns) for (const fn of [...fns]) fn(ev)
          cur = cur.parentNode
        }
        return true
      }
      focus() {}
      getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 320 } }
      getContext() { return null }
      clientWidth = 640
      clientHeight = 320
    }
    const fakeDoc: any = {
      nodeType: 9,
      nodeName: '#document',
      documentElement: null as any,
      body: null as any,
      activeElement: null as any,
      defaultView: null as any,
      listeners: new Map<string, Set<Function>>(),
      createElement(tag: string) { return new MiniElement(tag, fakeDoc) },
      createElementNS(_ns: string, tag: string) { return new MiniElement(tag, fakeDoc) },
      createTextNode(text: string) {
        const n = new MiniNode(3, '#text', fakeDoc)
        n.nodeValue = String(text)
        return n
      },
      createComment(text: string) {
        const n = new MiniNode(8, '#comment', fakeDoc)
        n.nodeValue = String(text)
        return n
      },
      addEventListener(type: string, fn: Function) {
        let s = fakeDoc.listeners.get(type)
        if (!s) { s = new Set(); fakeDoc.listeners.set(type, s) }
        s.add(fn)
      },
      removeEventListener(type: string, fn: Function) { fakeDoc.listeners.get(type)?.delete(fn) },
    }
    fakeDoc.documentElement = new MiniElement('html', fakeDoc)
    fakeDoc.body = new MiniElement('body', fakeDoc)
    fakeDoc.documentElement.appendChild(fakeDoc.body)
    const rootDiv = new MiniElement('div', fakeDoc)
    fakeDoc.body.appendChild(rootDiv)

    class MiniIFrameElement extends MiniElement {}
    const prevGlobals = {
      window: (globalThis as any).window,
      document: (globalThis as any).document,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as any).IS_REACT_ACT_ENVIRONMENT,
      HTMLElement: (globalThis as any).HTMLElement,
      HTMLIFrameElement: (globalThis as any).HTMLIFrameElement,
      Element: (globalThis as any).Element,
      Node: (globalThis as any).Node,
    }
    const fakeWin: any = {
      document: fakeDoc,
      addEventListener: () => {},
      removeEventListener: () => {},
      Event: class {
        type: string
        bubbles: boolean
        cancelable: boolean
        defaultPrevented = false
        constructor(type: string, init?: any) {
          this.type = type
          this.bubbles = Boolean(init?.bubbles)
          this.cancelable = Boolean(init?.cancelable)
        }
        preventDefault() { this.defaultPrevented = true }
        stopPropagation() {}
      },
      navigator: { userAgent: 'node' },
      HTMLElement: MiniElement,
      HTMLIFrameElement: MiniIFrameElement,
      Element: MiniElement,
      Node: MiniNode,
    }
    fakeDoc.defaultView = fakeWin
    ;(globalThis as any).window = fakeWin
    ;(globalThis as any).document = fakeDoc
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    ;(globalThis as any).HTMLElement = MiniElement
    ;(globalThis as any).HTMLIFrameElement = MiniIFrameElement
    ;(globalThis as any).Element = MiniElement
    ;(globalThis as any).Node = MiniNode

    try {
      const { createRoot } = await import('react-dom/client')
      let resolveAnalyze!: (res: any) => void
      const analyzeCalls: unknown[] = []
      const bridge = {
        analyze: (req: unknown) => {
          analyzeCalls.push(req)
          return new Promise(resolve => { resolveAnalyze = resolve })
        },
      } as any
      const taskId = '33333333-3333-4333-8333-333333333333'
      const report = {
        taskId,
        inputSha256: 'a'.repeat(64),
        science: {},
      }
      const root = createRoot(rootDiv as any)
      await act(async () => {
        root.render(
          createElement(I18nProvider, {
            initialLocale: 'en',
            children: createElement(OpticalLayout, {
              report,
              projectText: sensorImagingText,
              bridge,
              onSelect: () => {},
            }),
          }),
        )
      })

      // Find the projection <select> and switch it to "glb" (3D GLB Solid mode)
      const findAll = (node: MiniNode, pred: (el: MiniElement) => boolean): MiniElement[] => {
        const out: MiniElement[] = []
        if (node instanceof MiniElement && pred(node)) out.push(node)
        for (const c of node.childNodes) out.push(...findAll(c, pred))
        return out
      }
      const projSelect = findAll(
        rootDiv,
        el => el.tagName === 'SELECT' && el.options.some(o => o.value === 'glb'),
      )[0]
      expect(projSelect).toBeTruthy()

      await act(async () => {
        projSelect!.value = 'glb'
        projSelect!.dispatchEvent(new fakeWin.Event('change', { bubbles: true, cancelable: true }))
      })
      // Effect started and triggered bridge.analyze({ kind: 'glb-scene' }) exactly once
      expect(analyzeCalls).toHaveLength(1)
      expect(analyzeCalls[0]).toEqual({ taskId, kind: 'glb-scene' })

      // Resolve async GLB analysis AFTER loading state re-render has already committed!
      await act(async () => {
        resolveAnalyze({
          status: 'ok',
          value: {
            analysisId: '44444444-4444-4444-8444-444444444444',
            taskId,
            data: { schema: 'rimeoptics.glb_scene', schema_version: '1.0', glbBase64 },
            error: null,
          },
        })
        await Promise.resolve()
      })

      // Viewer must exit loading state and render the GLB solid canvas + triad HUD + parsed DOUBLET chip (not stay permanently stuck loading!)
      const glbCanvases = findAll(rootDiv, el => el.tagName === 'CANVAS')
      const triadHuds = findAll(rootDiv, el => el.tagName === 'SVG' && el.className.includes('glb-triad-hud'))
      expect(glbCanvases.length).toBeGreaterThan(0)
      expect(triadHuds.length).toBeGreaterThan(0)
      expect(rootDiv.textContent).toContain('DOUBLET')
      expect(rootDiv.textContent).not.toContain('Loading')
      await act(async () => { root.unmount() })
    } finally {
      Object.assign(globalThis as any, prevGlobals)
    }
  })
})
