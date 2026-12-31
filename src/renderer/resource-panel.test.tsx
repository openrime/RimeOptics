import { I18nProvider } from './i18n'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ResourcePanel, projectConfigurations } from './resource-panel'

describe('resource configuration projection', () => {
  it('uses an empty unsupported state for null top-level JSON', () => {
    expect(projectConfigurations('null')).toEqual({ configurations: [], state: 'resources.noConfigurations' })
    expect(render('null')).toContain('Unsupported project or no configurations.')
  })
  it('uses an empty unsupported state when configurations is not an array', () => {
    expect(projectConfigurations('{"configurations":{}}')).toEqual({ configurations: [], state: 'resources.noConfigurations' })
    expect(render('{"configurations":{}}')).toContain('Unsupported project or no configurations.')
  })
  it('retains valid configurations mixed with malformed entries without a render exception', () => {
    const valid = [{ configuration_id: 'wide-field' }, { configuration_id: 'telephoto' }]
    const text = JSON.stringify({ configurations: [null, 17, false, 'invalid', [], {}, { configuration_id: null }, { configuration_id: { invalid: true } }, ...valid] })
    expect(projectConfigurations(text)).toEqual({ configurations: valid, state: null })
    expect(() => render(text)).not.toThrow()
    const html = render(text)
    expect(html).toContain('value="wide-field"')
    expect(html).toContain('value="telephoto"')
    expect(html).not.toContain('Unsupported project or no configurations.')
    expect(html).not.toContain('[object Object]')
  })
})
function render(text: string) {
  return renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'en', children: createElement(ResourcePanel, { busy: false, onBusy: () => {}, onProject: () => {}, onLog: () => {}, text }) }))
}
