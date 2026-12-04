import * as React from 'react'
import { changeMemoryEntry, fetchMemoryEntries, type MemoryEntry, type MemoryVersion } from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import { Button } from '@/components/ui/button'

const SOURCE = { user: '用户', agent: '助手', legacy: '旧版导入', user_said: '用户', agent_inferred: '助手推断', web: '网页', worker: 'Worker' }

function VersionInfo({ version, locate }: {
  version: MemoryVersion
  locate: (taskId: string, cardId: string) => void
}) {
  return (
    <div className="text-[11px] text-[var(--text-secondary)] break-all">
      <time dateTime={version.updatedAt}>{new Date(version.updatedAt).toLocaleString()}</time>
      {' · v'}{version.revision}{' · '}{SOURCE[version.source.kind]}
      {' · '}{version.confidence}
      {version.source.ref && <span title={version.source.sessionId}>{' · '}{version.source.ref}</span>}
      {version.evidence && (
        <button type="button" className="block underline text-left" onClick={() => locate(version.evidence!.taskId, version.evidence!.cardId)}>
          查看原交付证据{version.evidence.artifactPath && `：${version.evidence.artifactPath}`}
        </button>
      )}
    </div>
  )
}

export function MemoryEntries({ refresh, locate }: {
  refresh: number
  locate: (taskId: string, cardId: string) => void
}) {
  const [entries, setEntries] = React.useState<MemoryEntry[]>([])
  const [error, setError] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  const [edit, setEdit] = React.useState<MemoryEntry | null>(null)
  const [revoke, setRevoke] = React.useState<MemoryEntry | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [showRevoked, setShowRevoked] = React.useState(false)
  const [reload, setReload] = React.useState(0)

  React.useEffect(() => {
    const abort = new AbortController()
    setLoading(true)
    fetchMemoryEntries(abort.signal).then(({ entries }) => {
      if (!abort.signal.aborted) setEntries(entries)
    }).catch((error) => {
      if (abort.signal.aborted) return
      console.debug('memory entries fetch failed', error)
      setError(humanizeError(error))
    }).finally(() => {
      if (!abort.signal.aborted) setLoading(false)
    })
    return () => abort.abort()
  }, [refresh, reload])

  async function save(op: 'correct' | 'revoke', draft: MemoryEntry) {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const { entry } = await changeMemoryEntry({ op, id: draft.id, revision: draft.revision,
        ...(op === 'correct' ? { name: draft.name, description: draft.description } : {}) })
      setEntries((current) => current.map((item) => item.id === entry.id ? entry : item))
      setEdit(null)
      setRevoke(null)
    } catch (error) {
      console.debug('memory entry save failed', error)
      setError(humanizeError(error))
      setEdit(null)
      setRevoke(null)
    } finally {
      setReload((value) => value + 1)
      setSaving(false)
    }
  }

  const visible = entries.filter((entry) => showRevoked || entry.status === 'active')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const field = 'w-full rounded-md p-2 border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)]'

  return (
    <div className="space-y-2 text-[12px]">
      <div className="flex items-center justify-between gap-2">
        <label><input type="checkbox" checked={showRevoked} onChange={(event) => setShowRevoked(event.target.checked)} /> 显示已撤回</label>
        <Button size="sm" variant="ghost" onClick={() => { setError(''); setReload((value) => value + 1) }}>刷新记忆</Button>
      </div>
      {error && <div role="alert" className="text-[var(--status-danger)]">{error}</div>}
      {!visible.length && <p>{loading ? '正在读取记忆…' : error ? '暂无法读取记忆' : '没有有效的工作事实'}</p>}
      {visible.map((entry) => (
        <article key={entry.id} className="list-row-surface rounded-xl p-3 space-y-2 break-words">
          {edit?.id === entry.id ? (
            <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void save('correct', edit) }}>
              <label className="block">名称<input className={field} value={edit.name} maxLength={160} required onChange={(event) => setEdit({ ...edit, name: event.target.value })} /></label>
              <label className="block">描述<textarea className={field} value={edit.description} maxLength={4000} required onChange={(event) => setEdit({ ...edit, description: event.target.value })} /></label>
              <Button type="submit" size="sm" disabled={saving}>保存纠正</Button>{' '}
              <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setEdit(null)}>取消</Button>
            </form>
          ) : (
            <>
              <div className="font-medium">{entry.name}{entry.status === 'revoked' && '（已撤回）'}</div>
              <p className="whitespace-pre-wrap">{entry.description}</p>
              <VersionInfo version={entry} locate={locate} />
              <p className="text-[11px] text-[var(--text-secondary)]">{entry.scopeId === 'global' ? '全局' : `范围：${entry.scopeId}`}</p>
              {entry.status === 'active' && (revoke?.id === entry.id ? (
                <div>
                  <p>已撤回的记忆不再使用，旧版本保留供追溯。</p>
                  <Button size="sm" variant="danger" disabled={saving} onClick={() => void save('revoke', revoke)}>确认撤回</Button>{' '}
                  <Button size="sm" variant="ghost" disabled={saving} onClick={() => setRevoke(null)}>取消</Button>
                </div>
              ) : (
                <div>
                  <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setRevoke(null); setEdit(entry) }}>纠正</Button>
                  <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setEdit(null); setRevoke(entry) }}>删除</Button>
                </div>
              ))}
            </>
          )}
          {entry.history.length > 1 && (
            <details>
              <summary className="cursor-pointer">历史版本</summary>
              {entry.history.slice(0, -1).reverse().map((version) => (
                <div key={version.revision} className="mt-2 border-t border-[var(--border-hairline)] pt-2">
                  <p>{version.name}：{version.description}</p>
                  <VersionInfo version={version} locate={locate} />
                </div>
              ))}
            </details>
          )}
        </article>
      ))}
    </div>
  )
}
