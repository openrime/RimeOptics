import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import brandIconUrl from '../../docs/images/rimeoptics-icon.png'
import { I18nProvider } from './i18n'
import { WorkspaceApp } from './src'

describe('workspace shell layout', () => {
  it('places status bar at the bottom of the app shell and renders three workspace tabs in both locales', () => {
    const zh = renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'zh-CN', children: createElement(WorkspaceApp) }))
    const en = renderToStaticMarkup(createElement(I18nProvider, { initialLocale: 'en', children: createElement(WorkspaceApp) }))

    for (const html of [zh, en]) {
      expect(html).not.toContain('workbench-notice')
      expect(html.indexOf('<header class="header">')).toBeGreaterThan(0)
      expect(html).not.toContain('<span class="mark">R</span>')
      expect(html).toContain(`<div class="brand"><img class="mark" src="${brandIconUrl}" alt="" width="27" height="27" draggable="false"/><div>RimeOptics</div></div>`)
      expect(html.indexOf('<footer class="status">')).toBeGreaterThan(html.indexOf('</main>'))
      expect(html.endsWith('</footer></div>')).toBe(true)
      expect(html).toContain('id="workspace-tab-components"')
      expect(html).toContain('id="workspace-tab-opticalPath"')
      expect(html).toContain('id="workspace-tab-analysis"')
      expect(html).toMatch(/id="workspace-tab-components"[^>]*aria-selected="true"/)
      expect(html).toMatch(/id="workspace-tab-opticalPath"[^>]*aria-selected="false"/)
      expect(html).toMatch(/id="workspace-tab-analysis"[^>]*aria-selected="false"/)
      expect(html).toMatch(/id="workspace-panel-opticalPath"[^>]*hidden=""/)
      expect(html).toMatch(/id="workspace-panel-analysis"[^>]*hidden=""/)
    }

    expect(zh).toContain('aria-label="设计视图"')
    expect(zh).toContain('>原生组件</button>')
    expect(zh).toContain('>光路</button>')
    expect(zh).toContain('>分析</button>')

    expect(en).toContain('aria-label="Workspace views"')
    expect(en).toContain('>Native components</button>')
    expect(en).toContain('>Optical path</button>')
    expect(en).toContain('>Analysis</button>')
    // Action menu has exactly one Undo and one Redo button (no duplicates), plus AI Agent dock tab.
    expect((zh.match(/>撤销<\/button>/g) ?? []).length).toBe(1)
    expect((zh.match(/>重做<\/button>/g) ?? []).length).toBe(1)
    expect(zh).toContain('>AI 协同</button>')
    expect(en).toContain('>AI Agent</button>')
    expect(zh).toContain('class="status-version-btn"')
    expect(en).toContain('class="status-version-btn"')
  })
})
