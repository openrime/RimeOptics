import { useI18n } from './i18n'
import { useMemo, useState } from 'react'
import { JsonFold, summarizeJsonMeta, tryParseJson } from './json-fold'
import { ToleranceWorkbench } from './tolerance-view'
import { GenericSweepAndOptimizeWorkbench, SolidsAndDfxWorkbench } from './dfx-sweep-view'
import { DesignTreeWorkbench } from './design-tree-view'
import { ScientificInteropAndAssemblyWorkbench } from './interop-modulator-view'
import type { DfxNormalizedReport, SweepNormalizedReport } from '../shared/engineering-ledger'
import type { ProjectBridge, ProjectResult } from '../shared/contracts'
import type { OptimizeReport, OptimizeRequest } from '../shared/optimization'

export function OptimizationPanel({
  projectKey,
  projectName,
  projectText,
  externalDfx,
  externalSweep,
  bridge,
  theme = 'dark',
  busy,
  onBusy,
  onProject,
  onLog,
}: {
  projectKey?: string
  projectName?: string
  projectText?: string
  externalDfx?: DfxNormalizedReport | null
  externalSweep?: SweepNormalizedReport | null
  bridge?: ProjectBridge
  theme?: 'light' | 'dark'
  busy: boolean
  onBusy: (v: boolean) => void
  onProject: (v: ProjectResult) => void
  onLog?: (msg: string) => void
}) {
  const { t } = useI18n()
  const [spec, setSpec] = useState('')
  const [specOpen, setSpecOpen] = useState(false)
  const [report, setReport] = useState<OptimizeReport | null>(null)
  const [message, setMessage] = useState('')
  const [taskId, setTaskId] = useState('')
  const [studyId, setStudyId] = useState('')
  const [study, setStudy] = useState<any>(null)
  const [workers, setWorkers] = useState(1)

  const specMeta = useMemo(() => {
    if (!spec.trim()) return t('common.none')
    const parsed = tryParseJson(spec)
    const structured = parsed.ok && (parsed.node.kind === 'object' || parsed.node.kind === 'array')
      ? parsed.node
      : undefined
    return summarizeJsonMeta(spec, structured, t, false)
  }, [spec, t])

  const request = async (value: OptimizeRequest) => {
    onBusy(true)
    setMessage(t('optimization.working'))
    try {
      const r = await window.project!.optimize(value)
      if (r.status === 'error') throw new Error(r.message)
      if (r.status === 'ok' && 'project' in r) {
        setReport(null)
        onProject(r)
      } else if (r.status === 'ok' && 'value' in r) {
        if (value.kind === 'load') {
          setSpec(JSON.stringify(r.value, null, 2))
          setReport(null)
          setMessage(t('optimization.loaded'))
        } else if (value.kind.startsWith('study')) {
          const data = r.value as any
          if (data.studyId) setStudyId(data.studyId)
          setStudy(data)
          setMessage(
            t('study.finished', {
              operation: t(
                ({
                  studyCandidates: 'study.plan',
                  studyRun: 'study.run',
                  studyStatus: 'study.status',
                  studyAggregate: 'study.aggregate',
                } as const)[value.kind as 'studyCandidates' | 'studyRun' | 'studyStatus' | 'studyAggregate'],
              ),
            }),
          )
        } else {
          const data = r.value as OptimizeReport
          setReport(data)
          setTaskId(data.taskId)
          setMessage(t('optimization.resultLoaded'))
        }
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : t('optimization.failed'))
    } finally {
      onBusy(false)
    }
  }

  return (
    <section className="runtime optimization-panel" aria-label={t('nav.optimization')}>
      <h1>{t('optimization.title')} </h1>
      <p>{t('optimization.currentProject', { name: projectName ?? t('common.none') })}{t('optimization.flow')} </p>
      <p>{t('optimization.specHelp')} </p>
      <div className="actions">
        <button type="button" disabled={busy || !projectName} onClick={() => void request({ kind: 'load' })}>{t('optimization.load')}</button>
      </div>
      <details
        className="json-fold json-editor-fold"
        open={specOpen}
        onToggle={event => {
          if (event.target === event.currentTarget) {
            setSpecOpen(event.currentTarget.open)
          }
        }}
      >
        <summary className="json-fold-summary">
          <span className="json-fold-chevron" aria-hidden="true">▸</span>
          <span className="json-fold-title">{t('optimization.spec')}</span>
          <span className="json-fold-meta">
            <span className="json-fold-badge">{specMeta}</span>
            <span className="json-fold-action">{t(specOpen ? 'json.collapse' : 'json.expand')}</span>
          </span>
        </summary>
        <div className="json-fold-body">
          <textarea
            aria-label={t('optimization.spec')}
            rows={18}
            style={{ width: '100%' }}
            value={spec}
            onChange={e => setSpec(e.target.value)}
          />
        </div>
      </details>
      <div className="query-form">
        <button
          type="button"
          className="primary"
          disabled={busy || !spec}
          onClick={() => {
            try {
              void request({ kind: 'run', spec: JSON.parse(spec) })
            } catch {
              setMessage(t('optimization.invalidJson'))
            }
          }}
        >
          {t('optimization.run')}
        </button>
        <label>{t('optimization.taskId')} <input value={taskId} onChange={e => setTaskId(e.target.value)} /></label>
        <button type="button" disabled={busy || !taskId} onClick={() => void request({ kind: 'read', taskId })}>{t('optimization.read')}</button>
      </div>
      <p role="status">{message}</p>
      {report && (
        <>
          <h2>{report.result?.status ?? t('optimization.failed')} · {t(report.verified ? 'optimization.verified' : 'optimization.notVerified')}</h2>
          <p>
            {t('optimization.execution', {
              execution: report.execution,
              exit: report.exitCode ?? t('common.missing'),
              reproduction: report.result?.verification?.reproduction?.status ?? t('common.missing'),
              valid: String(report.result?.verification?.dense?.valid ?? t('common.missing')),
              feasible: String(report.result?.verification?.dense?.feasible_after ?? t('common.missing')),
            })}
          </p>
          <div className="actions">
            <button type="button" className="primary" disabled={busy || !report.verified} onClick={() => void request({ kind: 'adopt', taskId: report.taskId })}>
              {t('optimization.adopt')}
            </button>
          </div>
          <JsonFold
            label={t('optimization.result')}
            value={report}
            preAriaLabel={t('optimization.result')}
            resetKey={report.taskId}
          />
        </>
      )}
      <p>{t('optimization.verificationHelp')} </p>
      <hr />
      <h2>{t('study.title')} </h2>
      <p>{t('study.help')} </p>
      <div className="query-form">
        <button type="button" disabled={busy || !projectName} onClick={() => void request({ kind: 'studyCandidates', candidates: [{ kind: 'current' }] })}>
          {t('study.plan')}
        </button>
        <label>{t('study.id')} <input value={studyId} onChange={e => setStudyId(e.target.value)} /></label>
        <label>{t('study.workers')} <input type="number" min={1} max={4} value={workers} onChange={e => setWorkers(Number(e.target.value))} /></label>
        <div className="query-form-actions">
          <button type="button" className="primary" disabled={busy || !studyId} onClick={() => void request({ kind: 'studyRun', studyId, workers, resume: false })}>{t('study.run')}</button>
          <button type="button" disabled={busy || !studyId} onClick={() => void request({ kind: 'studyRun', studyId, workers, resume: true })}>{t('study.resume')}</button>
          <button type="button" disabled={busy || !studyId} onClick={() => void request({ kind: 'studyStatus', studyId })}>{t('study.status')}</button>
          <button type="button" disabled={busy || !studyId} onClick={() => void request({ kind: 'studyAggregate', studyId })}>{t('study.aggregate')}</button>
        </div>
      </div>
      {study && (
        <JsonFold
          label={t('study.result')}
          value={study}
          preAriaLabel={t('study.result')}
          resetKey={String(study.studyId ?? '')}
        />
      )}
      <p>{t('study.resumeHelp')} </p>
      <hr />
      <ToleranceWorkbench
        projectKey={projectKey}
        projectText={projectText}
        bridge={bridge ?? (typeof window !== 'undefined' ? window.project : undefined)}
        theme={theme}
        busy={busy}
        onBusy={onBusy}
        onLog={msg => { setMessage(msg); onLog?.(msg) }}
      />
      <hr />
      <GenericSweepAndOptimizeWorkbench
        projectKey={projectKey}
        projectText={projectText}
        externalSweep={externalSweep}
        bridge={bridge ?? (typeof window !== 'undefined' ? window.project : undefined)}
        theme={theme}
        busy={busy}
        onBusy={onBusy}
        onProject={onProject}
        onLog={msg => { setMessage(msg); onLog?.(msg) }}
      />
      <hr />
      <SolidsAndDfxWorkbench
        projectKey={projectKey}
        projectText={projectText}
        externalDfx={externalDfx}
        bridge={bridge ?? (typeof window !== 'undefined' ? window.project : undefined)}
        busy={busy}
        onBusy={onBusy}
        onLog={msg => { setMessage(msg); onLog?.(msg) }}
      />
      <hr />
      <DesignTreeWorkbench
        projectKey={projectKey}
        projectText={projectText}
        bridge={bridge ?? (typeof window !== 'undefined' ? window.project : undefined)}
        busy={busy}
        onBusy={onBusy}
        onProject={onProject}
        onLog={msg => { setMessage(msg); onLog?.(msg) }}
      />
      <hr />
      <ScientificInteropAndAssemblyWorkbench
        bridge={bridge ?? (typeof window !== 'undefined' ? window.project : undefined)}
        hasProject={Boolean(projectText)}
        projectKey={projectKey}
        projectText={projectText}
        busy={busy}
        onBusy={onBusy}
        onLog={msg => { setMessage(msg); onLog?.(msg) }}
      />
    </section>
  )
}
