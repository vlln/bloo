import * as React from 'react'
import { ChevronDown, FileText } from 'lucide-react'
import { fetchFiles, saveFile, undoPersonaChange, type EditableFile, type PersonaChange } from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { changeTime, describeChange, describeSaveError, filesLocale, filesMessages, type FilesLocale } from './memory-files-text'

const subtle = 'text-[var(--text-secondary)]'
const box = 'w-full rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] p-2.5 font-mono text-[12px] leading-relaxed'

export type FileSave = (input: Pick<EditableFile, 'id' | 'content' | 'revision'>) => Promise<EditableFile>

const tone: Record<PersonaChange['state'], string> = {
  pending: 'text-[var(--accent-primary)]', blocked: 'text-[var(--status-warning,var(--status-danger))]', accepted: 'text-[var(--status-success,var(--text-primary))]',
  rejected: 'text-[var(--status-danger)]', superseded: 'text-[var(--text-muted)]', reverted: 'text-[var(--text-muted)]',
}

/** Her own changes to one persona file, newest first: what she changed, and one click to undo the one in effect. */
export function PersonaChanges({ changes, locale = filesLocale(), limit = 4, onUndo }: {
  changes: PersonaChange[]; locale?: FilesLocale; limit?: number
  onUndo?: (change: PersonaChange) => Promise<unknown>
}) {
  const words = filesMessages[locale]
  const [undoing, setUndoing] = React.useState<number | null>(null)
  const [failed, setFailed] = React.useState<number | null>(null)
  const undo = async (change: PersonaChange) => {
    setUndoing(change.id)
    setFailed(null)
    try { await onUndo?.(change) } catch { setFailed(change.id) } finally { setUndoing(null) }
  }
  if (!changes.length) return null
  return (
    <section data-persona-changes className="mt-2.5 border-t border-[var(--border-hairline)] pt-2.5">
      <h4 className="font-medium">{words.hers}</h4>
      <p className={cn('mt-1 leading-relaxed', subtle)}>{words.hersHint}</p>
      <ul className="mt-2 space-y-2">
        {changes.slice(0, limit).map((change) => {
          const rest = (change.diff?.addedCount ?? 0) + (change.diff?.removedCount ?? 0) - (change.diff?.added.length ?? 0) - (change.diff?.removed.length ?? 0)
          return (
            <li key={change.id} data-change={change.id} data-state={change.state} className="min-w-0">
              <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className={cn('font-medium', tone[change.state])}>{words.state[change.state]}</span>
                <span className={cn('tabular-nums', subtle)}>{words.change(change.id)} · {changeTime(change.settledAt ?? change.createdAt, locale)}</span>
              </p>
              <p className={cn('mt-0.5 leading-relaxed break-words', subtle)}>
                {describeChange(change, locale)}{change.origin === 'direct' ? words.direct : ''}
              </p>
              {change.diff && (change.diff.added.length > 0 || change.diff.removed.length > 0) && (
                <details className="mt-1" open={!!change.undoable}>
                  <summary className={cn('cursor-pointer', subtle)}>{words.showChange}</summary>
                  <ul className={cn(box, 'mt-1 space-y-1 whitespace-pre-wrap break-words')}>
                    {change.diff.added.map((line, index) => <li key={`a${index}`}><span className={subtle}>{words.added} </span>{line}</li>)}
                    {change.diff.removed.map((line, index) => <li key={`r${index}`}><span className={subtle}>{words.removed} </span><del>{line}</del></li>)}
                    {rest > 0 && <li className={subtle}>{words.more(rest)}</li>}
                  </ul>
                </details>
              )}
              {change.undoable && onUndo && (
                <p className="mt-1.5 flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="secondary" data-undo={change.id} disabled={undoing !== null} onClick={() => undo(change)}>{words.undo}</Button>
                  {undoing === change.id && <span role="status" className={subtle}>{words.undoing}</span>}
                </p>
              )}
              {failed === change.id && <p role="alert" className="mt-1 text-[var(--status-danger)]">{words.undoFailed}</p>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** One file: what it is for at the top, its content to read, and an editor that saves the whole file. */
export function FileCard({ file, changes = [], onSave, onReload, onUndo, locale = filesLocale(), defaultOpen = false, defaultEditing = false }: {
  file: EditableFile
  /** Her own changes to this file; only persona files have any. */
  changes?: PersonaChange[]
  onSave: FileSave
  onReload: () => void
  /** Undo one of her changes to this file. */
  onUndo?: (change: PersonaChange) => Promise<unknown>
  locale?: FilesLocale
  defaultOpen?: boolean
  defaultEditing?: boolean
}) {
  const words = filesMessages[locale]
  const [open, setOpen] = React.useState(defaultOpen || defaultEditing)
  const [draft, setDraft] = React.useState<string | null>(defaultEditing ? file.content : null)
  const [saving, setSaving] = React.useState(false)
  const [notice, setNotice] = React.useState<{ failed: boolean; text: string } | null>(null)
  // The host's copy moved on while he was editing: his text stays to copy from, and only a reload continues.
  const [stale, setStale] = React.useState(false)
  const lines = file.content.split('\n').filter((line) => line.trim()).length
  const bodyId = `file-${file.id}`

  async function save() {
    if (draft === null || saving) return
    setSaving(true)
    setNotice(null)
    try {
      const saved = await onSave({ id: file.id, content: draft, revision: file.revision })
      setDraft(null)
      setNotice({ failed: false, text: saved.kind === 'memory' ? words.savedMemory(saved.changes ?? { created: 0, corrected: 0, revoked: 0 }) : words.savedPersona })
    } catch (error) {
      const problem = error as { status?: number; message?: string }
      setStale(problem.status === 409)
      setNotice({ failed: true, text: describeSaveError(problem, locale) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <li data-file={file.id} className="list-row-surface rounded-[14px] p-3 text-xs">
      <button type="button" aria-expanded={open} aria-controls={bodyId} aria-label={(open ? words.close : words.open)(file.id)}
        className="flex w-full items-center gap-2 text-left cursor-pointer" onClick={() => setOpen(!open)}>
        <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-medium">{file.id}</span>
        <span className={cn('shrink-0 tabular-nums', subtle)}>{words.lines(lines)}</span>
        <ChevronDown aria-hidden="true" className={cn('h-3.5 w-3.5 shrink-0 transition-transform', subtle, open && 'rotate-180')} />
      </button>
      <p className={cn('mt-1.5 leading-relaxed', subtle)}>{words.purpose[file.id]}</p>
      {open && (
        <div id={bodyId} className="mt-2.5 space-y-2">
          {draft === null ? (
            <>
              <pre className={cn(box, 'max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words')}>{file.content.trim() || words.empty}</pre>
              <Button size="sm" variant="ghost" onClick={() => { setNotice(null); setDraft(file.content) }}>{words.edit}</Button>
            </>
          ) : (
            <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void save() }}>
              {file.kind === 'memory' && <p className={cn('leading-relaxed', subtle)}>{words.memoryHint}</p>}
              <textarea aria-label={words.editing(file.id)} className={cn(box, 'block min-h-[12rem] resize-y outline-none focus:border-[var(--accent-primary)]')}
                rows={Math.min(Math.max(draft.split('\n').length + 1, 8), 22)} spellCheck={false} value={draft} disabled={saving}
                onChange={(event) => setDraft(event.target.value)} />
              <div className="flex flex-wrap items-center gap-2">
                {stale
                  ? <Button type="button" size="sm" variant="primary" onClick={() => { setStale(false); setNotice(null); setDraft(null); onReload() }}>{words.reload}</Button>
                  : <Button type="submit" size="sm" variant="primary" disabled={saving || draft === file.content}>{saving ? words.saving : words.save}</Button>}
                <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => { setStale(false); setNotice(null); setDraft(null) }}>{words.cancel}</Button>
              </div>
            </form>
          )}
        </div>
      )}
      <PersonaChanges changes={changes} locale={locale} onUndo={onUndo} />
      {notice && <p role={notice.failed ? 'alert' : 'status'} className={cn('mt-2 leading-relaxed break-words', notice.failed ? 'text-[var(--status-danger)]' : subtle)}>{notice.text}</p>}
    </li>
  )
}

/** Her memory views and persona files, read from the host and saved back one whole file at a time. */
export function MemoryFiles({ refresh, onSaved, locale = filesLocale() }: { refresh: number; onSaved?: () => void; locale?: FilesLocale }) {
  const words = filesMessages[locale]
  const [files, setFiles] = React.useState<EditableFile[] | null>(null)
  const [changes, setChanges] = React.useState<PersonaChange[]>([])
  const [failed, setFailed] = React.useState(false)
  const [tick, setTick] = React.useState(0)

  React.useEffect(() => {
    const abort = new AbortController()
    fetchFiles(abort.signal).then((next) => {
      if (abort.signal.aborted) return
      setFiles(next.files)
      setChanges(next.changes)
      setFailed(false)
    }).catch(() => {
      if (!abort.signal.aborted) setFailed(true)
    })
    return () => abort.abort()
  }, [refresh, tick])

  // Only a record an earlier release left waiting can still be pending; the host settles it at start.
  const waiting = changes.some((change) => change.state === 'pending')
  React.useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => setTick((value) => value + 1), 5000)
    return () => window.clearInterval(timer)
  }, [waiting])

  const save: FileSave = async (input) => {
    const saved = await saveFile(input)
    setFiles((current) => current?.map((file) => file.id === saved.id ? saved : file) ?? null)
    // After his edit the file no longer stands on her last change; read where her changes stand now.
    if (saved.kind === 'persona') setTick((value) => value + 1)
    onSaved?.()
    return saved
  }

  const undo = async (change: PersonaChange) => {
    try {
      const { file } = await undoPersonaChange(change.id)
      setFiles((current) => current?.map((item) => item.id === file.id ? file : item) ?? null)
      onSaved?.()
    } finally {
      // Whether it went through or the file had moved on, show where things stand now.
      setTick((value) => value + 1)
    }
  }

  return (
    <div className="space-y-2.5">
      <p className={cn('px-1.5 text-xs leading-relaxed', subtle)}>{words.intro}</p>
      {files
        ? <ul className="space-y-2">{files.map((file) => <FileCard key={file.id} file={file} changes={changes.filter((change) => change.file === file.id)} locale={locale} onSave={save} onUndo={undo} onReload={() => setTick((value) => value + 1)} />)}</ul>
        : <p role="status" className={cn('px-1.5 text-xs', subtle)}>{failed ? words.none : words.loading}</p>}
    </div>
  )
}
