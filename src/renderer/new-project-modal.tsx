import { useEffect, useState } from 'react'
import { useI18n } from './i18n'
import type { MessageArgs, MessageKey } from '../shared/i18n'
import type { ProjectTemplateId } from '../shared/project'
import type { DesignBrief } from '../shared/agent-context'

type StaticMessageKey = { [K in MessageKey]: MessageArgs<K> extends [] ? K : never }[MessageKey]

interface TemplateCardSpec {
  id: ProjectTemplateId
  titleKey: StaticMessageKey
  descKey: StaticMessageKey
  catalog: boolean
}

const TEMPLATE_GROUPS: { groupKey: StaticMessageKey; items: TemplateCardSpec[] }[] = [
  {
    groupKey: 'wizard.groupImaging',
    items: [
      { id: 'sensor_imaging', titleKey: 'wizard.tpl.sensor_imaging.title', descKey: 'wizard.tpl.sensor_imaging.desc', catalog: false },
    ],
  },
  {
    groupKey: 'wizard.groupBeam',
    items: [
      { id: 'beam_expander', titleKey: 'wizard.tpl.beam_expander.title', descKey: 'wizard.tpl.beam_expander.desc', catalog: true },
      { id: 'focus', titleKey: 'wizard.tpl.focus.title', descKey: 'wizard.tpl.focus.desc', catalog: true },
      { id: 'folded', titleKey: 'wizard.tpl.folded.title', descKey: 'wizard.tpl.folded.desc', catalog: true },
      { id: 'folded_expander', titleKey: 'wizard.tpl.folded_expander.title', descKey: 'wizard.tpl.folded_expander.desc', catalog: true },
      { id: 'relay_4f', titleKey: 'wizard.tpl.relay_4f.title', descKey: 'wizard.tpl.relay_4f.desc', catalog: true },
    ],
  },
  {
    groupKey: 'wizard.groupRouting',
    items: [
      { id: 'dichroic_routing', titleKey: 'wizard.tpl.dichroic_routing.title', descKey: 'wizard.tpl.dichroic_routing.desc', catalog: true },
      { id: 'dichroic_combiner', titleKey: 'wizard.tpl.dichroic_combiner.title', descKey: 'wizard.tpl.dichroic_combiner.desc', catalog: true },
      { id: 'two_color_dichroic', titleKey: 'wizard.tpl.two_color_dichroic.title', descKey: 'wizard.tpl.two_color_dichroic.desc', catalog: true },
      { id: 'polarization', titleKey: 'wizard.tpl.polarization.title', descKey: 'wizard.tpl.polarization.desc', catalog: true },
      { id: 'two_beam_interference', titleKey: 'wizard.tpl.two_beam_interference.title', descKey: 'wizard.tpl.two_beam_interference.desc', catalog: true },
    ],
  },
]

export function NewProjectModal({
  open,
  initialMode = 'templates',
  busy,
  error,
  runtimeMissing,
  brief,
  onBriefChange,
  onClose,
  onCreateTemplate,
  onMatchLibrary,
  onSaveBriefToAgent,
  onJumpToResources,
  onImportZmx,
  onOpenEnvironment,
}: {
  open: boolean
  initialMode?: 'templates' | 'brief'
  busy: boolean
  error: string | null
  runtimeMissing: boolean
  brief: DesignBrief
  onBriefChange: (next: DesignBrief) => void
  onClose: () => void
  onCreateTemplate: (template: ProjectTemplateId) => void
  onMatchLibrary: (brief: DesignBrief) => void
  onSaveBriefToAgent: (brief: DesignBrief) => void
  onJumpToResources: (target: 'lenses' | 'cases') => void
  onImportZmx: () => void
  onOpenEnvironment: () => void
}) {
  const { t } = useI18n()
  const [mode, setMode] = useState<'templates' | 'brief'>(initialMode)
  const [selected, setSelected] = useState<ProjectTemplateId>('beam_expander')

  useEffect(() => {
    if (open) setMode(initialMode)
  }, [open, initialMode])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  if (!open) return null

  return (
    <div className="modal-backdrop" onClick={event => { if (event.target === event.currentTarget && !busy) onClose() }}>
      <div className="modal-dialog panel" role="dialog" aria-modal="true" aria-labelledby="new-project-wizard-title">
        <div className="modal-header">
          <div>
            <h1 id="new-project-wizard-title">{t('wizard.title')}</h1>
            <p className="muted">{t('wizard.subtitle')}</p>
          </div>
          <button type="button" disabled={busy} onClick={onClose}>{t('wizard.close')}</button>
        </div>

        <div className="tabs wizard-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'templates'} onClick={() => setMode('templates')}>{t('wizard.tabTemplates')}</button>
          <button type="button" role="tab" aria-selected={mode === 'brief'} onClick={() => setMode('brief')}>{t('wizard.tabBrief')}</button>
        </div>

        <div className="modal-body">
          {error && (
            <div role="alert" className="wizard-alert">
              <span>{error}</span>
              {runtimeMissing && (
                <button type="button" className="primary" onClick={onOpenEnvironment}>{t('wizard.openEnv')}</button>
              )}
            </div>
          )}

          {mode === 'templates' ? (
            <>
              <div className="wizard-quick-links">
                <button type="button" disabled={busy} onClick={() => onJumpToResources('lenses')}>{t('wizard.browseLenses')}</button>
                <button type="button" disabled={busy} onClick={() => onJumpToResources('cases')}>{t('wizard.browseCases')}</button>
                <button type="button" disabled={busy} onClick={onImportZmx}>{t('wizard.importZmx')}</button>
              </div>
              {TEMPLATE_GROUPS.map(group => (
                <div key={group.groupKey} className="template-group">
                  <h2>{t(group.groupKey)}</h2>
                  <div className="template-grid">
                    {group.items.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        data-template={item.id}
                        aria-pressed={selected === item.id}
                        disabled={busy}
                        className={`template-card ${selected === item.id ? 'selected' : ''}`}
                        onClick={() => setSelected(item.id)}
                        onDoubleClick={() => { if (!busy) onCreateTemplate(item.id) }}
                      >
                        <div className="template-card-top">
                          <strong>{t(item.titleKey)}</strong>
                          <span className="badge">{t(item.catalog ? 'wizard.badgeCatalog' : 'wizard.badgePrescription')}</span>
                        </div>
                        <p>{t(item.descKey)}</p>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <p className="wizard-hint">{t('wizard.folderHint')}</p>
            </>
          ) : (
            <div className="brief-form">
              <div className="filter-grid">
                <label>{t('brief.kind')}
                  <select value={brief.kind} onChange={e => onBriefChange({ ...brief, kind: e.target.value as DesignBrief['kind'] })}>
                    <option value="imaging">{t('brief.kindImaging')}</option>
                    <option value="free_space">{t('brief.kindFreeSpace')}</option>
                  </select>
                </label>
                <label>{t('brief.efl')}
                  <input type="number" step="any" min="0.1" placeholder="50" value={brief.eflMm} onChange={e => onBriefChange({ ...brief, eflMm: e.target.value })} />
                </label>
                <label>{t('brief.fNumber')}
                  <input type="number" step="any" min="0.3" placeholder="1.8" value={brief.fNumber} onChange={e => onBriefChange({ ...brief, fNumber: e.target.value })} />
                </label>
                <label>{t('brief.format')}
                  <select value={brief.imageFormat} onChange={e => onBriefChange({ ...brief, imageFormat: e.target.value as DesignBrief['imageFormat'] })}>
                    <option value="">{t('resources.any')}</option>
                    <option value="full_frame">{t('resources.fmt.full_frame')}</option>
                    <option value="aps_c">{t('resources.fmt.aps_c')}</option>
                    <option value="one_inch">{t('resources.fmt.one_inch')}</option>
                  </select>
                </label>
                <label>{t('brief.band')}
                  <select value={brief.band} onChange={e => onBriefChange({ ...brief, band: e.target.value as DesignBrief['band'] })}>
                    <option value="">{t('resources.any')}</option>
                    <option value="visible">{t('resources.band.visible')}</option>
                    <option value="near_infrared">{t('resources.band.near_infrared')}</option>
                  </select>
                </label>
                <label>{t('brief.ttl')}
                  <input type="number" step="any" min="1" placeholder="120" value={brief.maxTtlMm} onChange={e => onBriefChange({ ...brief, maxTtlMm: e.target.value })} />
                </label>
              </div>
              <label className="brief-notes">{t('brief.notes')}
                <textarea rows={4} placeholder={t('brief.notesPlaceholder')} value={brief.notes} onChange={e => onBriefChange({ ...brief, notes: e.target.value })} />
              </label>
            </div>
          )}
        </div>

        <div className="modal-footer">
          {mode === 'templates' ? (
            <>
              <button type="button" disabled={busy} onClick={onClose}>{t('wizard.close')}</button>
              <button type="button" className="primary" disabled={busy} onClick={() => onCreateTemplate(selected)}>{t('wizard.createCta')}</button>
            </>
          ) : (
            <>
              <button type="button" disabled={busy} onClick={() => onSaveBriefToAgent(brief)}>{t('brief.saveToAgent')}</button>
              <button type="button" className="primary" disabled={busy} onClick={() => onMatchLibrary(brief)}>{t('brief.matchLibrary')}</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
