import { useEffect, useState } from 'react'
import { useI18n } from './i18n'
import { JsonFold } from './json-fold'
import type { ProjectBridge, ProjectResult } from '../shared/contracts'
import type { DesignTreeRequest, DesignTreeStateView } from '../shared/design-tree'

export function DesignTreeWorkbench({
  projectKey,
  projectText,
  bridge,
  busy,
  onBusy,
  onProject,
  onLog,
}: {
  projectKey?: string
  projectText?: string
  bridge?: ProjectBridge
  busy: boolean
  onBusy: (v: boolean) => void
  onProject: (v: ProjectResult) => void
  onLog: (msg: string) => void
}) {
  const { t } = useI18n()
  const [treeState, setTreeState] = useState<DesignTreeStateView | null>(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [commitBranch, setCommitBranch] = useState('')
  const [commitMark, setCommitMark] = useState<'milestone' | 'delivery' | 'none'>('milestone')
  const [newBranchName, setNewBranchName] = useState('')
  const [newBranchTitle, setNewBranchTitle] = useState('')
  const [diffRefA, setDiffRefA] = useState('')
  const [diffRefB, setDiffRefB] = useState('')
  const [extraResult, setExtraResult] = useState<{ label: string; value: unknown } | null>(null)

  const invokeTree = async (request: DesignTreeRequest) => {
    if (!bridge || busy || !projectText) return
    onBusy(true)
    try {
      const res = await bridge.optimize({ kind: 'nodeTree', request })
      if (res.status === 'error') {
        onLog(res.message)
        return
      }
      if (res.status === 'ok' && 'project' in res) {
        onProject(res)
        onLog(t('p2.treeCheckedOut'))
        const refresh = await bridge.optimize({ kind: 'nodeTree', request: { action: 'status' } })
        if (refresh.status === 'ok' && 'value' in refresh) {
          setTreeState(refresh.value as DesignTreeStateView)
        }
      } else if (res.status === 'ok' && 'value' in res) {
        const val = res.value as any
        if (val && (val.kind === 'diff' || val.kind === 'reproduce') && val.state) {
          setTreeState(val.state as DesignTreeStateView)
          setExtraResult({ label: val.kind === 'diff' ? 'node diff' : 'node reproduce', value: val.result })
        } else {
          setTreeState(val as DesignTreeStateView)
          if (request.action === 'commit') setCommitMessage('')
          if (request.action === 'startSolution') {
            setNewBranchName('')
            setNewBranchTitle('')
          }
        }
      }
    } catch (e) {
      onLog(e instanceof Error ? e.message : 'Design tree action failed.')
    } finally {
      onBusy(false)
    }
  }

  useEffect(() => {
    setTreeState(null)
    setExtraResult(null)
  }, [projectKey])

  if (!projectText) {
    return <p className="source-note">{t('tolerance.noProject')}</p>
  }

  const nodes = treeState?.nodes ?? []
  const solutions = treeState?.solutions ?? []

  return (
    <section className="design-tree-workbench">
      <div className="section-title">
        <h2>{t('p2.treeTitle')}</h2>
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => void invokeTree({ action: 'status' })}>
            {t('p2.treeRefresh')}
          </button>
        </div>
      </div>
      <p className="source-note">{t('p2.treeHelp')}</p>

      {treeState && (
        <div className="ca-metrics-strip">
          <div className="ca-metric-card">
            <span>HEAD</span>
            <strong>{treeState.head ? treeState.head.slice(0, 10) : t('common.none')}</strong>
          </div>
          <div className="ca-metric-card">
            <span>{t('p2.treeCurrentSolution')}</span>
            <strong>{treeState.currentSolution ?? t('common.none')}</strong>
          </div>
          <div className="ca-metric-card">
            <span>{t('p2.treeSolutionsCount')}</span>
            <strong>{solutions.length}</strong>
          </div>
          <div className="ca-metric-card">
            <span>{t('p2.treeNodesCount')}</span>
            <strong>{nodes.length}</strong>
          </div>
        </div>
      )}

      <div className="query-form">
        <label>
          {t('p2.treeCommitMsg')}
          <input
            value={commitMessage}
            placeholder={t('p2.treeCommitPlaceholder')}
            onChange={e => setCommitMessage(e.target.value)}
          />
        </label>
        <label>
          {t('p2.treeBranchOpt')}
          <input
            value={commitBranch}
            placeholder={treeState?.currentSolution ?? 's1'}
            onChange={e => setCommitBranch(e.target.value)}
          />
        </label>
        <label>
          {t('p2.treeMarkKind')}
          <select value={commitMark} onChange={e => setCommitMark(e.target.value as 'milestone' | 'delivery' | 'none')}>
            <option value="milestone">Milestone</option>
            <option value="delivery">Delivery</option>
            <option value="none">None</option>
          </select>
        </label>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() =>
            void invokeTree({
              action: 'commit',
              ...(commitMessage.trim() ? { message: commitMessage.trim() } : { message: 'Snapshot active optical design' }),
              ...(commitBranch.trim() ? { branch: commitBranch.trim() } : {}),
              mark: commitMark,
              attachLatestRun: true,
            })
          }
        >
          {t('p2.treeCommitBtn')}
        </button>
      </div>

      <div className="query-form">
        <label>
          {t('p2.treeNewBranch')}
          <input
            value={newBranchName}
            placeholder="asphere-alt"
            onChange={e => setNewBranchName(e.target.value)}
          />
        </label>
        <label>
          {t('p2.treeBranchTitle')}
          <input
            value={newBranchTitle}
            placeholder="Explore lead-free glass pair"
            onChange={e => setNewBranchTitle(e.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={busy || !newBranchName.trim()}
          onClick={() =>
            void invokeTree({
              action: 'startSolution',
              name: newBranchName.trim(),
              ...(newBranchTitle.trim() ? { title: newBranchTitle.trim() } : {}),
            })
          }
        >
          {t('p2.treeStartBranchBtn')}
        </button>
      </div>

      {solutions.length > 0 && (
        <div className="preset-bar">
          {solutions.map(sol => (
            <span key={sol.name} className="spec-pill">
              <strong>{sol.name}</strong> ({sol.status})
              {sol.status !== 'chosen' && (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="link-inline-btn"
                    disabled={busy}
                    onClick={() => void invokeTree({ action: 'solutionStatus', name: sol.name, status: 'chosen' })}
                  >
                    {t('p2.treeMarkChosen')}
                  </button>
                </>
              )}
            </span>
          ))}
        </div>
      )}

      {nodes.length >= 2 && (
        <div className="query-form">
          <label>
            Node A
            <select value={diffRefA || nodes[nodes.length - 1]!.id} onChange={e => setDiffRefA(e.target.value)}>
              {nodes.map(n => (
                <option key={n.id} value={n.id}>{n.shortId} — {n.message.slice(0, 28)}</option>
              ))}
            </select>
          </label>
          <label>
            Node B
            <select value={diffRefB || nodes[0]!.id} onChange={e => setDiffRefB(e.target.value)}>
              {nodes.map(n => (
                <option key={n.id} value={n.id}>{n.shortId} — {n.message.slice(0, 28)}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void invokeTree({
                action: 'diff',
                refA: diffRefA || nodes[nodes.length - 1]!.id,
                refB: diffRefB || nodes[0]!.id,
              })
            }
          >
            {t('p2.treeCompareBtn')}
          </button>
        </div>
      )}

      {nodes.length > 0 && (
        <div className="pose-scroll">
          <table className="science-table">
            <thead>
              <tr>
                <th>Node</th>
                <th>{t('p2.treeColSolution')}</th>
                <th>{t('p2.treeColMessage')}</th>
                <th>Marks</th>
                <th>{t('p2.treeColActions')}</th>
              </tr>
            </thead>
            <tbody>
              {nodes.map(n => (
                <tr key={n.id}>
                  <td><code>{n.shortId}</code></td>
                  <td>{n.solution ?? '—'}</td>
                  <td>{n.message || '—'}</td>
                  <td>{n.marks.length ? n.marks.join(', ') : '—'}</td>
                  <td className="actions">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void invokeTree({ action: 'reproduce', ref: n.id })}
                    >
                      {t('p2.treeReproduceBtn')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void invokeTree({ action: 'checkout', ref: n.id })}
                    >
                      {t('p2.treeCheckoutBtn')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {extraResult && (
        <JsonFold label={extraResult.label} value={extraResult.value} resetKey={JSON.stringify(extraResult.value).slice(0, 32)} />
      )}
    </section>
  )
}
