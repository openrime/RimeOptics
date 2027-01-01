import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { I18nProvider } from './i18n'
import { ModelEditor } from './model-editor'
import { ResourcePanel } from './resource-panel'
import { OptimizationPanel } from './optimization-panel'
import { OpticalLayout, RayPlot, ScienceAnalysis } from './science-view'
import { SensorEditor, SensorResult, defaultSensor } from './sensor-view'
import { ChromaticEditor, ChromaticResult, defaultChromatic } from './chromatic-view'

describe('renderer locale boundary', () => {
  const noop = () => {}
  const native = JSON.stringify({ components: [{ instance_id: 'Source 原文', source_model: { wavelength_nm: 550 } }], observations: [] })
  const panels = [
    createElement(ModelEditor, { text: native, busy: false, onEdit: async () => {} }),
    createElement(ResourcePanel, { text: native, busy: false, onBusy: noop, onProject: noop, onLog: noop, onOpenedCopy: noop }),
    createElement(OptimizationPanel, { projectName: 'Project 原文', busy: false, onBusy: noop, onProject: noop }),
    createElement(OpticalLayout, { report: null, onSelect: noop }),
    createElement(RayPlot, { data: { rows: {} } }),
    createElement(ScienceAnalysis, { report: null, busy: false, onBusy: noop, onLog: noop }),
    createElement(SensorEditor, { value: defaultSensor, onChange: noop }),
    createElement(SensorResult, { data: { positions: {} } }),
    createElement(ChromaticEditor, { value: defaultChromatic, onChange: noop }),
    createElement(ChromaticResult, { data: { schema: 'bad' } }),
  ]
  it('renders all requested panels in Chinese by default and in English explicitly', () => {
    const zh = panels.map(children => renderToStaticMarkup(createElement(I18nProvider, { children })))
    const en = panels.map(children => renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'en', children })))
    for (let i = 0; i < panels.length; i++) {
      expect(zh[i]).not.toEqual(en[i])
      expect(zh[i]).not.toContain('undefined')
      expect(en[i]).not.toMatch(/\{(?:id|field|index|total|shown)\}/)
    }
    expect(zh[0]).toContain('原生模型编辑器')
    expect(en[0]).toContain('Native model editor')
    for (const markup of [zh[0], en[0]]) {
      expect(markup).toContain('Source 原文')
      expect(markup).toContain('wavelength_nm')
    }
    expect(zh[5]).toContain('value="sensor-imaging"')
    expect(en[5]).toContain('value="sensor-imaging"')
    expect(zh[6]).toContain('axis')
    expect(zh[6]).toContain('wavelength_nm')
  })
})
