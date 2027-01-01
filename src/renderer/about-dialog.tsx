import { useEffect, useSyncExternalStore } from 'react'
import { desktopUpdater, type DesktopUpdaterInstance, type UpdatePhase } from './desktop-updater'
import { useI18n } from './i18n'
import type { MessageKey } from '../shared/i18n'

const phaseKeys = {
  unsupported: 'updater.unsupported',
  idle: 'updater.idle',
  checking: 'updater.checking',
  current: 'updater.current',
  available: 'updater.available',
  downloading: 'updater.downloading',
  ready: 'updater.ready',
  installing: 'updater.installing',
  error: 'updater.error',
} as const satisfies Record<UpdatePhase, MessageKey>

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function useDesktopUpdate(service: DesktopUpdaterInstance = desktopUpdater) {
  return useSyncExternalStore(service.subscribe, service.getState, service.getState)
}

export function DesktopUpdateControls({
  service = desktopUpdater,
  statusRole,
}: {
  service?: DesktopUpdaterInstance
  statusRole?: 'status'
}) {
  const state = useDesktopUpdate(service)
  const { t } = useI18n()
  const busy = ['checking', 'downloading', 'installing', 'ready'].includes(state.phase)

  return (
    <div className="updater-controls">
      <p className="updater-status" role={statusRole}>
        <strong>{t(phaseKeys[state.phase])}</strong>
        {state.version ? ` ${state.version}` : ''}
      </p>
      {state.error && (
        <p className="updater-error" role="alert">
          {t('updater.update_failed')}
        </p>
      )}
      {state.phase === 'downloading' && state.progress && (
        <div className="updater-progress">
          <progress
            aria-label={t('updater.downloading')}
            value={state.progress.received}
            max={state.progress.total}
          />
          <small>
            {formatMegabytes(state.progress.received)} / {formatMegabytes(state.progress.total)}
          </small>
        </div>
      )}
      {state.phase === 'ready' && <p className="updater-hint">{t('updater.install_hint')}</p>}
      <div className="updater-actions">
        <button
          type="button"
          disabled={busy || state.phase === 'unsupported'}
          onClick={() => void service.check()}
        >
          {t('updater.check')}
        </button>
        {state.canInstall && state.phase === 'available' && (
          <button
            type="button"
            className="primary"
            data-testid="download-update"
            onClick={() => void service.download()}
          >
            {t('updater.download_install')}
          </button>
        )}
        {state.phase === 'ready' && (
          <button
            type="button"
            className="primary"
            data-testid="install-update"
            onClick={() => void service.install()}
          >
            {t('updater.install')}
          </button>
        )}
        {state.version && !['checking', 'downloading', 'installing'].includes(state.phase) && (
          <button
            type="button"
            data-testid="open-release-page"
            onClick={() => void service.openRelease()}
          >
            {t('updater.download')}
          </button>
        )}
      </div>
      {!state.canInstall && state.phase !== 'unsupported' && state.version && (
        <p className="updater-hint">{t('updater.manual_install')}</p>
      )}
    </div>
  )
}

export function DesktopUpdateCard({ service = desktopUpdater }: { service?: DesktopUpdaterInstance }) {
  const state = useDesktopUpdate(service)
  const { t } = useI18n()
  return (
    <div className="app-update-card" data-testid="app-update-card">
      <div className="app-update-header">
        <h2>{t('updater.sectionTitle')}</h2>
        <span className="badge">
          {t('updater.currentVersion', { version: state.currentVersion || '0.1.0' })}
        </span>
      </div>
      <p>{t('updater.sectionHelp')}</p>
      <DesktopUpdateControls service={service} />
    </div>
  )
}

export function AboutDialog({ service = desktopUpdater }: { service?: DesktopUpdaterInstance }) {
  const state = useDesktopUpdate(service)
  const { t } = useI18n()

  useEffect(() => {
    if (!state.aboutOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && state.phase !== 'installing') {
        event.preventDefault()
        service.setAboutOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [state.aboutOpen, state.phase, service])

  if (!state.aboutOpen) return null
  const canClose = state.phase !== 'installing'

  return (
    <div
      className="modal-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget && canClose) service.setAboutOpen(false)
      }}
    >
      <div
        className="modal-dialog panel about-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-dialog-title"
        data-testid="about-dialog"
      >
        <div className="modal-header">
          <div>
            <h1 id="about-dialog-title">{t('updater.about')}</h1>
            <p className="muted">RimeOptics {state.currentVersion || '0.1.0'}</p>
          </div>
          <button
            type="button"
            disabled={!canClose}
            onClick={() => service.setAboutOpen(false)}
          >
            {t('wizard.close')}
          </button>
        </div>
        <div className="modal-body">
          <DesktopUpdateControls service={service} statusRole="status" />
        </div>
      </div>
    </div>
  )
}

export function UpdateIndicator({ service = desktopUpdater }: { service?: DesktopUpdaterInstance }) {
  const state = useDesktopUpdate(service)
  const { t } = useI18n()
  if (!state.version) return null
  return (
    <button
      type="button"
      data-testid="update-indicator"
      className="update-indicator"
      onClick={() => service.setAboutOpen(true)}
    >
      {t(phaseKeys[state.phase])} {state.version}
    </button>
  )
}
