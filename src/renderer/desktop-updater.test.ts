import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ProjectBridge } from '../shared/contracts'
import type { AppUpdateEvent } from '../shared/release-advisory'
import { AboutDialog, DesktopUpdateCard, UpdateIndicator } from './about-dialog'
import { connectDesktopUpdater, createDesktopUpdater } from './desktop-updater'
import { I18nProvider } from './i18n'

describe('desktopUpdater lifecycle', () => {
  it('checks once at startup and opens release downloads only on explicit user action', async () => {
    const service = createDesktopUpdater()
    let checks = 0
    let opened = 0
    service.configure({
      currentVersion: '0.1.0-20270101-56ce47',
      async check() {
        checks++
        return {
          version: '0.1.0-20270102-abcdef',
          async openRelease() {
            opened++
          },
        }
      },
    })
    service.start()
    service.start()
    await service.check()
    expect(checks).toBe(1)
    expect(opened).toBe(0)
    expect(service.getState()).toMatchObject({
      phase: 'available',
      version: '0.1.0-20270102-abcdef',
    })
    service.setAboutOpen(true)
    service.setAboutOpen(false)
    await service.openRelease()
    expect(opened).toBe(1)
    expect(service.getState().phase).toBe('available')
  })

  it('retains available release across network failures and remains retryable', async () => {
    const service = createDesktopUpdater()
    let failure = false
    service.configure({
      currentVersion: '0.1.0',
      async check() {
        if (failure) throw new Error('offline')
        return {
          version: '0.1.1',
          async openRelease() {
            throw new Error('browser failed')
          },
        }
      },
    })
    await service.check()
    failure = true
    await service.check()
    expect(service.getState()).toMatchObject({
      phase: 'available',
      version: '0.1.1',
      error: 'update_failed',
    })
    await service.openRelease()
    expect(service.getState().error).toBe('update_failed')
  })

  it('does not request updates on unconfigured development surfaces', async () => {
    const service = createDesktopUpdater()
    service.start()
    await service.check()
    await service.openRelease()
    expect(service.getState().phase).toBe('unsupported')
  })

  it('tracks download progress to ready state and retries failed downloads or handoffs', async () => {
    const service = createDesktopUpdater()
    let installed = 0
    let failDownload = true
    service.configure({
      currentVersion: '0.1.0',
      async check() {
        return {
          version: '0.1.1',
          async openRelease() {},
          installer: {
            async download(onProgress) {
              onProgress({ received: 5, total: 10 })
              expect(service.getState()).toMatchObject({
                phase: 'downloading',
                progress: { received: 5, total: 10 },
              })
              if (failDownload) throw new Error('checksum mismatch')
            },
            async install() {
              installed++
            },
          },
        }
      },
    })
    await service.check()
    await service.download()
    expect(service.getState()).toMatchObject({
      phase: 'available',
      error: 'update_failed',
    })
    expect(installed).toBe(0)
    failDownload = false
    await service.download()
    expect(service.getState().phase).toBe('ready')
    expect(installed).toBe(0)
    await service.install()
    expect(installed).toBe(1)
  })

  it('shares concurrent download calls and preserves verified readiness on install error', async () => {
    const service = createDesktopUpdater()
    let resolveGate!: () => void
    const gate = new Promise<void>(resolve => {
      resolveGate = resolve
    })
    let downloads = 0
    let checks = 0
    let installs = 0
    service.configure({
      currentVersion: '0.1.0',
      async check() {
        checks++
        return {
          version: '0.1.1',
          async openRelease() {
            throw new Error('browser failed')
          },
          installer: {
            async download() {
              downloads++
              await gate
            },
            async install() {
              installs++
              if (installs === 1) throw new Error('save or handoff failed')
            },
          },
        }
      },
    })
    await service.check()
    await service.install()
    expect(installs).toBe(0)
    const first = service.download()
    expect(service.download()).toBe(first)
    expect(service.check()).toBe(first)
    resolveGate()
    await first
    expect(downloads).toBe(1)
    await service.check()
    expect(checks).toBe(1)
    await service.openRelease()
    expect(service.getState().phase).toBe('ready')
    await service.install()
    expect(service.getState()).toMatchObject({
      phase: 'ready',
      error: 'update_failed',
    })
    await service.install()
    expect(installs).toBe(2)
    expect(service.getState().phase).toBe('installing')
  })

  it('connects to ProjectBridge, forwards download progress, and skips checks when unsupported', async () => {
    const unsupportedService = createDesktopUpdater()
    const calls: string[] = []
    const unsupportedBridge = {
      async appUpdate(req: { kind: string }) {
        calls.push(req.kind)
        return {
          status: 'ok' as const,
          value: { currentVersion: '0.1.0', supported: false, installMode: 'unsupported' },
        }
      },
    } as unknown as ProjectBridge
    await connectDesktopUpdater(unsupportedBridge, unsupportedService)
    expect(calls).toEqual(['info'])
    expect(unsupportedService.getState()).toMatchObject({
      phase: 'unsupported',
      currentVersion: '0.1.0',
    })

    const supportedService = createDesktopUpdater()
    const listeners = new Set<(event: AppUpdateEvent) => void>()
    let installedVersion = ''
    const supportedBridge = {
      onAppUpdateEvent(listener: (event: AppUpdateEvent) => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      async appUpdate(req: { kind: string; version?: string }) {
        if (req.kind === 'info') {
          return {
            status: 'ok' as const,
            value: { currentVersion: '0.1.0-20270101-56ce47', supported: true, installMode: 'nsis' },
          }
        }
        if (req.kind === 'check') {
          return {
            status: 'ok' as const,
            value: { offer: { version: '0.1.0-20270102-abcdef', canInstall: true } },
          }
        }
        if (req.kind === 'download') {
          for (const listener of listeners) {
            listener({ kind: 'progress', progress: { received: 64, total: 128 } })
          }
          return { status: 'ok' as const, value: { ok: true } }
        }
        if (req.kind === 'install') {
          installedVersion = req.version ?? ''
          return { status: 'ok' as const, value: { ok: true } }
        }
        return { status: 'ok' as const, value: { ok: true } }
      },
    } as unknown as ProjectBridge

    await connectDesktopUpdater(supportedBridge, supportedService)
    await supportedService.check()
    expect(supportedService.getState()).toMatchObject({
      phase: 'available',
      version: '0.1.0-20270102-abcdef',
      canInstall: true,
    })
    await supportedService.download()
    expect(listeners.size).toBe(0)
    expect(supportedService.getState().phase).toBe('ready')
    await supportedService.install()
    expect(installedVersion).toBe('0.1.0-20270102-abcdef')
  })

  it('renders AboutDialog, UpdateIndicator, and DesktopUpdateCard in both locales', async () => {
    const service = createDesktopUpdater()
    service.configure({
      currentVersion: '0.1.0-20270101-56ce47',
      async check() {
        return {
          version: '0.1.0-20270102-abcdef',
          async openRelease() {},
          installer: {
            async download() {},
            async install() {},
          },
        }
      },
    })
    await service.check()
    service.setAboutOpen(true)

    const zhHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'zh-CN',
        children: createElement('div', null,
          createElement(UpdateIndicator, { service }),
          createElement(DesktopUpdateCard, { service }),
          createElement(AboutDialog, { service }),
        ),
      }),
    )
    expect(zhHtml).toContain('data-testid="update-indicator"')
    expect(zhHtml).toContain('发现新版本 0.1.0-20270102-abcdef')
    expect(zhHtml).toContain('关于 RimeOptics')
    expect(zhHtml).toContain('data-testid="download-update"')
    expect(zhHtml).toContain('下载更新')

    await service.download()
    const enReadyHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: 'en',
        children: createElement(AboutDialog, { service }),
      }),
    )
    expect(enReadyHtml).toContain('Update ready to install')
    expect(enReadyHtml).toContain('data-testid="install-update"')
    expect(enReadyHtml).toContain('Save, exit and install')
  })
})
