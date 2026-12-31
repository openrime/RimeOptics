import { I18nProvider } from './i18n'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ResourcePanel, projectConfigurations } from './resource-panel'
import { ResourcePreview } from './resource-preview'

describe('resource configuration projection', () => {
  it('uses an empty unsupported state for null top-level JSON', () => {
    expect(projectConfigurations('null')).toEqual({ configurations: [], state: 'resources.noConfigurations' })
    expect(render('null')).toContain('Unsupported project or no configurations.')
  })
  it('uses an empty unsupported state when configurations is not an array', () => {
    expect(projectConfigurations('{"configurations":{}}')).toEqual({ configurations: [], state: 'resources.noConfigurations' })
    expect(render('{"configurations":{}}')).toContain('Unsupported project or no configurations.')
  })
  it('renders complete native JSON and explicit non-overwriting handoff actions in a preview', () => {
    const native='{"native":"lens-json"}'
    const preview={token:'12345678-1234-1234-1234-123456789abc',kind:'lens' as const,native,sha256:'abc',details:{evidence:'source'},notices:{license:'notice'}}
    const html=renderToStaticMarkup(createElement(I18nProvider,{initialLocale:'en',children:createElement(ResourcePreview,{preview,tab:'native',setTab:()=>{},busy:false,onAction:()=>{}})}))
    expect(html).toContain('lens-json')
    expect(html).toContain('Save JSON copy')
    expect(html).toContain('Copy and open as new project')
    expect(html).toContain('Native JSON')
  })
  it('renders explicit search, preview, and non-destructive JSON handoff copy', () => {
    const html=render('null')
    expect(html).toContain('Search results')
    expect(html).toContain('Search Lens')
    expect(html).not.toContain('copy to NEW project')
    expect(html).not.toContain('Inspect &amp; preview native project')
    expect(html).toContain('Add optional discovery filters')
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
  return renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'en', children: createElement(ResourcePanel, { busy: false, onBusy: () => {}, onProject: () => {}, onLog: () => {}, onOpenedCopy: () => {}, text }) }))
}
