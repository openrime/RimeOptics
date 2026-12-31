import { describe, expect, it, vi } from 'vitest'
import { createLocalePersistence, nativeText } from './native-i18n'

describe('native locale support', () => {
  it('provides both locale texts and keeps interpolated data literal', () => {
    expect(nativeText('zh-CN', 'dialog.resourceCopyQuestion', { name: '../raw.json' })).toContain('../raw.json')
    expect(nativeText('en', 'dialog.resourceCopyQuestion', { name: '../raw.json' })).toContain('../raw.json')
    for (const name of ['lens-$&.dat', '$`\'" $1 <path>']) {
      expect(nativeText('zh-CN', 'dialog.resourceCopyQuestion', { name })).toContain(name)
      expect(nativeText('en', 'dialog.resourceCopyQuestion', { name })).toContain(name)
    }
  })
  it('serializes writes in requested order and allows a later write after failure', async () => {
    const writes: string[] = []
    let release!: () => void
    const persist = createLocalePersistence(async locale => {
      if (locale === 'en') await new Promise<void>(resolve => { release = resolve })
      writes.push(locale)
    })
    const first = persist('en')
    const second = persist('zh-CN')
    await Promise.resolve()
    expect(writes).toEqual([])
    release()
    await Promise.all([first, second])
    expect(writes).toEqual(['en', 'zh-CN'])
  })
  it('does not poison the queue after failed persistence', async () => {
    const writer = vi.fn().mockRejectedValueOnce(new Error('disk'))
    const persist = createLocalePersistence(writer)
    await expect(persist('en')).rejects.toThrow('disk')
    await persist('zh-CN')
    expect(writer).toHaveBeenCalledTimes(2)
  })
})
