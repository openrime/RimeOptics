import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from './i18n'
import { JsonFold } from './json-fold'
import { MultiConfigStackCanvas, PrototypeSectionCanvas } from './prototype-layout-view'
import { buildMultiConfigStack, buildPrototypeLayout } from '../shared/prototype-layout'
import type { ResourcePreview as ResourcePreviewData } from '../shared/interop'

export type ResourcePreviewTab = 'layout' | 'native' | 'details' | 'notices'

export function ResourcePreview({
  preview,
  tab,
  setTab,
  busy,
  onAction,
}: {
  preview: ResourcePreviewData
  tab: ResourcePreviewTab
  setTab: (tab: ResourcePreviewTab) => void
  busy: boolean
  onAction: (kind: 'saveNative' | 'copy') => void
}) {
  const { t } = useI18n()
  const panel = useRef<HTMLElement>(null)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<[number, number]>([0, 0])

  const layoutModel = useMemo(() => buildPrototypeLayout(preview.native), [preview.native])
  const multiConfigStack = useMemo(() => buildMultiConfigStack(preview.native), [preview.native])

  useLayoutEffect(() => {
    panel.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }, [])

  return (
    <section ref={panel} className="resource-preview">
      <h2>{t('resources.previewTitle', { kind: preview.kind })}</h2>
      <p role="status">{t('resources.previewReady')}</p>
      <p>{t('resources.previewHelp', { sha256: preview.sha256 })}</p>
      <nav className="resource-preview-tabs">
        {layoutModel.available && (
          <button aria-pressed={tab === 'layout'} onClick={() => setTab('layout')}>{t('resources.layoutTab')}</button>
        )}
        <button aria-pressed={tab === 'native'} onClick={() => setTab('native')}>{t('resources.nativeJson')}</button>
        <button aria-pressed={tab === 'details'} onClick={() => setTab('details')}>{t('resources.detailsTab')}</button>
        <button aria-pressed={tab === 'notices'} onClick={() => setTab('notices')}>{t('resources.noticesTab')}</button>
      </nav>
      {tab === 'layout' && layoutModel.available ? (
        <div className="resource-layout-preview">
          <div className="plot-controls">
            <button type="button" onClick={() => setZoom(Math.min(16, zoom * 1.4))}>{t('layout.zoomIn')}</button>
            <button type="button" onClick={() => setZoom(Math.max(0.3, zoom / 1.4))}>{t('layout.zoomOut')}</button>
            <button type="button" onClick={() => { setZoom(1); setPan([0, 0]) }}>{t('layout.fit')}</button>
          </div>
          <PrototypeSectionCanvas
            model={layoutModel}
            zoom={zoom}
            pan={pan}
            onPanChange={setPan}
            showDimensions
            showCallouts
            showRays
          />
          {multiConfigStack.available && multiConfigStack.configurations.length > 1 && (
            <MultiConfigStackCanvas stack={multiConfigStack} />
          )}
        </div>
      ) : tab === 'native' ? (
        <>
          {layoutModel.available && (
            <div className="resource-inline-layout">
              <PrototypeSectionCanvas model={layoutModel} compact showDimensions showCallouts showRays />
            </div>
          )}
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
      <div className="actions resource-preview-actions">
        <button type="button" disabled={busy} onClick={() => onAction('saveNative')}>{t('resources.saveNative')}</button>
        <button type="button" className="primary" disabled={busy} onClick={() => onAction('copy')}>{t('resources.copyOpen')}</button>
      </div>
    </section>
  )
}
