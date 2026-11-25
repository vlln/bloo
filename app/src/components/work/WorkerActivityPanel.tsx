import * as React from 'react'
import { Select } from '@/components/ui/select'
import { resolveGatewayBaseUrl, workKey } from '@/lib/gateway'
import type { TaskSummary } from '@/lib/gateway'
import { mergeActivity, selectActivity, selectActivityTail } from './activity-state'
import type { ActivityPage } from './activity-state'
import { activityMessages as messages, activityLocale, activityLabel, activityEventText } from './activity-text'

async function request<T>(query: URLSearchParams, signal: AbortSignal, artifact = false): Promise<T> {
  const url = new URL(`${resolveGatewayBaseUrl()}/gateway/work/activity${artifact ? '/artifact' : ''}?${query}`, window.location.origin)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) throw new Error(messages[activityLocale()].httpsRequired)
  const key = workKey()
  if (!key) throw new Error(messages[activityLocale()].keyRequired)
  const response = await fetch(url, { signal, redirect: 'error', cache: 'no-store', headers: { authorization: `Bearer ${key}` } })
  if (!response.ok) throw new Error(`${messages[activityLocale()].unavailable} (${response.status})`)
  return response.json()
}

function ReportedImage({ taskId, runId, index, path, unavailable }: { taskId: string; runId: string; index: number; path: string; unavailable: string }) {
  const [source, setSource] = React.useState('')
  React.useEffect(() => {
    const controller = new AbortController()
    setSource('')
    void request<{ mime: string; content: string }>(new URLSearchParams({ taskId, runId, index: String(index) }), controller.signal, true)
      .then((result) => { if (!controller.signal.aborted && /^image\/(png|jpeg|webp)$/.test(result.mime)) setSource(`data:${result.mime};base64,${result.content}`) })
      .catch(() => {})
    return () => controller.abort()
  }, [taskId, runId, index, path])
  return source ? <img src={source} alt={path} className="mt-2 max-h-72 rounded-lg object-contain" /> : <p className="text-[11px] text-[var(--text-muted)]">{unavailable}</p>
}

function RunActivity({ taskId, runId, words }: { taskId: string; runId: string; words: typeof messages.zh }) {
  const locale = activityLocale()
  const [page, setPage] = React.useState<ActivityPage | null>(null)
  const [error, setError] = React.useState(false)
  React.useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let cursor = 0
    setPage(null)
    setError(false)
    const poll = async () => {
      try {
        const next = await request<ActivityPage>(new URLSearchParams({ taskId, runId, after: String(cursor) }), controller.signal)
        if (controller.signal.aborted) return
        cursor = next.after
        setPage((previous) => mergeActivity(previous, next))
        setError(false)
      } catch { if (!controller.signal.aborted) setError(true) }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 2_000) }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [taskId, runId])
  const state = selectActivity(page, error)
  const entries = selectActivityTail(page)
  return <section aria-live="polite" className="mt-2 space-y-2 rounded-lg border border-[var(--border-hairline)] p-3 text-xs" onClick={(event) => event.stopPropagation()}>
    <div className="font-medium">{state.state === 'live' ? words.live : state.state === 'stopped-with-artifacts' ? words.stopped : words.history}</div>
    {state.stale && <div role="status" className="text-amber-600">{words.stale}</div>}
    {state.reason && <p>{words[state.reason]}</p>}
    {page && !page.running && <>
      {page.fallback.outcome && <p>{activityLabel(page.fallback.outcome, locale)}</p>}
      {!page.fallback.text && page.fallback.reason && <p>{activityLabel(page.fallback.reason, locale)}</p>}
      {page.fallback.text && <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words">{page.fallback.text}</pre>}
      {page.fallback.artifacts.length > 0 && <div>
        <h4 className="font-medium">{words.artifacts}</h4>
        {page.fallback.artifacts.map((artifact, index) => <div key={`${index}:${artifact.path}`} className="mt-2 break-all">
          <div>{artifact.label === 'Screenshot' ? words.screenshot : artifact.label || artifact.path}</div>
          {artifact.evidence && <p>{activityLabel(artifact.evidence.kind, locale)}{Object.entries(artifact.evidence).filter(([key]) => key !== 'kind').map(([key, value]) => ` · ${activityLabel(key, locale)} ${value}`).join('')}</p>}
          {/\.(?:png|jpe?g|webp)$/i.test(artifact.path) && <ReportedImage taskId={taskId} runId={runId} index={index} path={artifact.path} unavailable={words.imageUnavailable} />}
        </div>)}
      </div>}
    </>}
    {entries.length > 0 && <div className="max-h-80 space-y-2 overflow-auto">
      <h4 className="font-medium">{words.history}</h4>
      {entries.map((entry) => <div key={entry.seq}>
        <div className="text-[10px] text-[var(--text-muted)]"><time>{new Date(entry.at).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US')}</time> · {activityLabel(entry.kind, locale)}{entry.name ? ` · ${entry.name}` : ''}</div>
        <pre className="whitespace-pre-wrap break-words">{activityEventText(entry.kind, entry.text, locale)}</pre>
      </div>)}
    </div>}
  </section>
}

export function WorkerActivityPanel({ task }: { task: TaskSummary }) {
  const [open, setOpen] = React.useState(false)
  const [selected, setSelected] = React.useState('')
  const words = messages[activityLocale()]
  const runs = (task as TaskSummary & { runs?: Array<{ runId: string }> }).runs ?? (task.diagnostics ? [{ runId: task.diagnostics.runId }] : [])
  const runId = runs.some((run) => run.runId === selected) ? selected : runs.at(-1)?.runId
  if (!runId) return null
  return <div className="mt-2" onClick={(event) => event.stopPropagation()}>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-[11px] text-[var(--accent-primary)]">{open ? words.close : words.open}</button>
    {open && <>
      {runs.length > 1 && (
        <Select
          aria-label={words.run}
          value={runId}
          onValueChange={setSelected}
          options={runs.map((run) => ({ value: run.runId, label: `${words.run} ${run.runId}` }))}
          className="ml-2"
        />
      )}
      <RunActivity key={runId} taskId={task.id} runId={runId} words={words} />
    </>}
  </div>
}
