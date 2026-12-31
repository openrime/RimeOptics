import { describe, expect, it } from 'vitest'
import { assertDictionaryParity, isLocale, messages, translate } from './i18n'

describe('locale dictionary', () => {
  it('provides every semantic key in both supported locales', () => {
    expect(() => assertDictionaryParity()).not.toThrow()
    for (const [key, value] of Object.entries(messages)) {
      expect(value['zh-CN'], key).toBeTruthy()
      expect(value.en, key).toBeTruthy()
    }
  })
  it('accepts only the supported locale identifiers and returns typed copy', () => {
    expect(isLocale('zh-CN')).toBe(true)
    expect(isLocale('en')).toBe(true)
    expect(isLocale('fr')).toBe(false)
    expect(translate('zh-CN', 'nav.workspace')).toBe('设计')
    expect(translate('en', 'nav.workspace')).toBe('Workspace')
    expect(translate('en', 'app.openStatus')).toBe('Project open')
    expect(translate('en', 'app.closedStatus')).toBe('No project open')
  })
})

// Placeholder names are part of the message contract, independently of word order.
it('keeps named parameters identical and never interprets parameter contents', () => {
  const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const [key, value] of Object.entries(messages)) expect(names(value['zh-CN']), key).toEqual(names(value.en))
  expect(translate('zh-CN', 'science.sampleCount', { shown: 3, total: 7 })).toBe('显示 3 / 7 个原生样本。')
  expect(translate('en', 'project.changed', { name: '原生 {id} $& <script>' })).toBe('Project updated: 原生 {id} $& <script>')
})
