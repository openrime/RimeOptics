import { useLayoutEffect, useRef } from 'react'
import { useI18n } from './i18n'
import { JsonFold } from './json-fold'
import type { ResourcePreview } from '../shared/interop'

export function ResourcePreview({
  preview,
  tab,
  setTab,
  busy,
  onAction,
}: {
  preview: ResourcePreview
  tab: 'native' | 'details' | 'notices'
  setTab: (tab: 'native' | 'details' | 'notices') => void
  busy: boolean
  onAction: (kind: 'saveNative' | 'copy') => void
}) {
  const { t } = useI18n()
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    panel.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }, [])
  return (
    <section ref={panel} className="resource-preview">
      <h2>{t('resources.previewTitle', { kind: preview.kind })}</h2>
      <p role="status">{t('resources.previewReady')}</p>
      <p>{t('resources.previewHelp', { sha256: preview.sha256 })}</p>
      <nav className="resource-preview-tabs">
        <button aria-pressed={tab === 'native'} onClick={() => setTab('native')}>{t('resources.nativeJson')}</button>
        <button aria-pressed={tab === 'details'} onClick={() => setTab('details')}>{t('resources.detailsTab')}</button>
        <button aria-pressed={tab === 'notices'} onClick={() => setTab('notices')}>{t('resources.noticesTab')}</button>
      </nav>
      {tab === 'native' ? (
        <>
          <p>{t('resources.jsonSize')}: {new TextEncoder().encode(preview.native).length} {t('resources.bytes')}</p>
          <JsonFold
            key={`native:${preview.token}`}
            label={t('resources.nativeJson')}
            rawText={preview.native}
            verbatim
            preClassName="native-json-preview"
          />
        </>
      ) : tab === 'details' ? (
        <JsonFold
          key={`details:${preview.token}`}
          label={t('resources.auditDetails')}
          value={preview.details}
        />
      ) : (
        <JsonFold
          key={`notices:${preview.token}`}
          label={t('resources.noticesTab')}
          value={preview.notices}
        />
      )}
      <button disabled={busy} onClick={() => onAction('saveNative')}>{t('resources.saveNative')}</button>{' '}
      <button className="primary" disabled={busy} onClick={() => onAction('copy')}>{t('resources.copyOpen')}</button>
    </section>
  )
}
