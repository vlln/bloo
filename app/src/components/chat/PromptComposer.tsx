import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ArrowUp,
  BookOpen,
  Brain,
  Cpu,
  FileText,
  Plus,
  Quotes as Quote,
  Sparkle as Sparkles,
  Target,
  Terminal,
  X,
} from '@phosphor-icons/react'
import { Button, IconAction } from '@/components/ui/button'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'
import { stripMarkdownForExcerpt } from '@/components/chat/message-model'
import { useImeGuard } from '@/lib/ime'
import { fileToAttachment, isTauriRuntime, localImagePreview, onWindowFileDrop, pickFiles, type OutgoingAttachment, type ReplyRef } from '@/lib/gateway'
import { cn } from '@/lib/utils'

export interface MentionRef {
  id: string
  kind: 'goal' | 'feed' | 'memory' | 'note' | 'worker' | 'file' | 'skill' | 'command'
  label: string
  detail?: string
  /** Handle the model can use directly: a whale:// address for tool objects, an absolute path for files. */
  target?: string
  onExecute?: () => void
}

/** Inline form sent to the model (docs/3-architecture/whale-uri.md §5); targets with spaces or parens use CommonMark `<…>`. */
export function formatMention(label: string, target?: string) {
  const clean = label.replace(/[[\]]/g, '')
  if (!target) return `@${clean}`
  return /[\s()]/.test(target) ? `@[${clean}](<${target.replace(/[<>]/g, '')}>)` : `@[${clean}](${target})`
}

const isChip = (node: Node | null | undefined): node is HTMLElement =>
  node?.nodeType === Node.ELEMENT_NODE && Boolean((node as HTMLElement).dataset?.mentionId)

/** Range.insertNode splits text nodes and leaves empty ones behind; look past them. */
const prevVisible = (node: Node | null | undefined): Node | null => {
  let cur = node?.previousSibling ?? null
  while (cur && cur.nodeType === Node.TEXT_NODE && (cur as Text).data === '') cur = cur.previousSibling
  return cur
}

/**
 * Backspace right after a chip (or after the spacer inserted behind it) removes chip and spacer
 * in one keystroke. Returns whether it handled the key.
 */
export function removeChipBeforeCaret(root: HTMLElement, sel: Selection | null): boolean {
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false
  const { startContainer: node, startOffset: offset } = sel.getRangeAt(0)
  if (!root.contains(node)) return false
  let chip: Node | null = null
  let spacer: { text: Text; at: number } | null = null
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text
    if (offset === 0) {
      const p = prevVisible(text)
      if (isChip(p)) chip = p
      else if (p?.nodeType === Node.TEXT_NODE && (p as Text).data === '\u00A0' && isChip(prevVisible(p))) {
        chip = prevVisible(p)
        spacer = { text: p as Text, at: 0 }
      }
    } else if (offset === 1 && text.data[0] === '\u00A0' && isChip(prevVisible(text))) {
      chip = prevVisible(text)
      spacer = { text, at: 0 }
    }
  } else if (offset > 0) {
    let i = offset - 1
    while (i >= 0 && node.childNodes[i]?.nodeType === Node.TEXT_NODE && (node.childNodes[i] as Text).data === '') i -= 1
    const before = node.childNodes[i]
    if (isChip(before)) chip = before
    else if (before?.nodeType === Node.TEXT_NODE && (before as Text).data === '\u00A0' && isChip(prevVisible(before))) {
      chip = prevVisible(before)
      spacer = { text: before as Text, at: 0 }
    }
  }
  if (!isChip(chip)) return false
  const anchor = document.createRange()
  anchor.setStartBefore(chip)
  anchor.collapse(true)
  if (spacer) spacer.text.deleteData(spacer.at, 1)
  if (spacer && spacer.text.data === '') spacer.text.remove()
  chip.remove()
  sel.removeAllRanges()
  sel.addRange(anchor)
  return true
}

/**
 * An attachment waiting in the composer: a real path, or the bytes of a paste. `preview`
 * is a loadable image URL for images (display only, never sent).
 */
export type AttachmentDraft = OutgoingAttachment & { id: string; preview?: string }

interface PromptComposerProps {
  disabled?: boolean
  sending?: boolean
  mobileLayout?: boolean
  offlineQueueMode?: boolean
  inputRef?: React.RefObject<HTMLDivElement | null>
  mentionCandidates?: MentionRef[]
  slashCandidates?: MentionRef[]
  /** The text after `@` while the picker is open (empty when it closes), for on-demand lookups. */
  onMentionQuery?: (query: string) => void
  /** The message this draft answers; a strip above the editor shows it and can be cancelled. */
  quoting?: { ref: ReplyRef; sender: string; text: string } | null
  onCancelQuote?: () => void
  onJumpToQuote?: (envelopeId: string) => void
  /** A pasted or browser-picked file could not be read. */
  onAttachError?: (name: string) => void
  onSend: (text: string, files: AttachmentDraft[], mentions: MentionRef[], replyTo?: ReplyRef) => Promise<void> | void
}

const KIND_LABEL: Record<MentionRef['kind'], string> = {
  goal: 'Matter',
  feed: 'Feed',
  memory: 'Memory',
  note: 'Note',
  worker: 'Worker',
  file: 'File',
  skill: 'Skill',
  command: 'Cmd',
}

export function MentionKindIcon({
  kind,
  className,
}: {
  kind: MentionRef['kind']
  className?: string
}) {
  if (kind === 'goal') {
    return <Target data-mention-kind="goal" className={cn('h-3 w-3 shrink-0 text-[var(--accent-primary)]', className)} />
  }
  if (kind === 'feed') {
    return <Sparkles data-mention-kind="feed" className={cn('h-3 w-3 shrink-0 text-[var(--nav-feed)]', className)} />
  }
  if (kind === 'memory') {
    return <Brain data-mention-kind="memory" className={cn('h-3 w-3 shrink-0 text-[var(--accent-primary)]', className)} />
  }
  if (kind === 'note') {
    return <BookOpen data-mention-kind="note" className={cn('h-3 w-3 shrink-0 text-[var(--text-secondary)]', className)} />
  }
  if (kind === 'worker') {
    return <Cpu data-mention-kind="worker" className={cn('h-3 w-3 shrink-0 text-[var(--status-warning)]', className)} />
  }
  if (kind === 'file') {
    return <FileText data-mention-kind="file" className={cn('h-3 w-3 shrink-0 text-[var(--text-secondary)]', className)} />
  }
  if (kind === 'skill') {
    return <Sparkles data-mention-kind="skill" className={cn('h-3 w-3 shrink-0 text-[var(--accent-primary)]', className)} />
  }
  return <Terminal className={cn('h-3 w-3 shrink-0 text-[var(--accent-primary)]', className)} />
}

function serializeEditor(root: HTMLElement): { text: string; mentions: MentionRef[] } {
  const mentions: MentionRef[] = []
  const seen = new Set<string>()
  const parts: string[] = []

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '')
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as HTMLElement
    const mentionId = el.dataset.mentionId
    const mentionKind = el.dataset.mentionKind as MentionRef['kind'] | undefined
    const mentionLabel = el.dataset.mentionLabel
    const mentionTarget = el.dataset.mentionTarget || undefined
    if (mentionId && mentionKind && mentionLabel) {
      const key = `${mentionKind}:${mentionId}`
      if (!seen.has(key)) {
        seen.add(key)
        mentions.push({ id: mentionId, kind: mentionKind, label: mentionLabel, target: mentionTarget })
      }
      parts.push(formatMention(mentionLabel, mentionTarget))
      return
    }
    if (el.tagName === 'BR') {
      parts.push('\n')
      return
    }
    const isBlock = el.tagName === 'DIV' || el.tagName === 'P'
    if (isBlock && parts.length > 0 && !parts[parts.length - 1]?.endsWith('\n')) {
      parts.push('\n')
    }
    el.childNodes.forEach(walk)
  }

  root.childNodes.forEach(walk)
  // Normalize non-breaking spaces inserted for caret stability.
  const text = parts.join('').replace(/\u00A0/g, ' ').trim()
  return { text, mentions }
}

function getTriggerBeforeCaret(root: HTMLElement): { trigger: '@' | '/'; query: string } | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null
  const range = sel.getRangeAt(0)
  if (!root.contains(range.startContainer)) return null
  if (range.startContainer.nodeType !== Node.TEXT_NODE) return null
  const before = (range.startContainer.textContent ?? '').slice(0, range.startOffset)
  const atMatch = before.match(/(?:^|[\s\u00A0])@([^\s@\u00A0]*)$/)
  if (atMatch) return { trigger: '@', query: atMatch[1] ?? '' }
  const slashMatch = before.match(/(?:^|[\s\u00A0])\/([^\s\/\u00A0]*)$/)
  if (slashMatch) return { trigger: '/', query: slashMatch[1] ?? '' }
  return null
}

export function PromptComposer({
  disabled,
  sending,
  mobileLayout = false,
  offlineQueueMode = false,
  inputRef,
  mentionCandidates = [],
  slashCandidates = [],
  onMentionQuery,
  quoting = null,
  onCancelQuote,
  onJumpToQuote,
  onAttachError,
  onSend,
}: PromptComposerProps) {
  const [hasContent, setHasContent] = React.useState(false)
  const [files, setFiles] = React.useState<AttachmentDraft[]>([])
  const [triggerMode, setTriggerMode] = React.useState<'@' | '/' | null>(null)
  const [mentionQuery, setMentionQuery] = React.useState('')
  const [mentionIndex, setMentionIndex] = React.useState(0)
  const [dragging, setDragging] = React.useState(false)
  const localRef = React.useRef<HTMLDivElement | null>(null)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const mentionItemRefs = React.useRef<Array<HTMLButtonElement | null>>([])
  const ime = useImeGuard()
  const editorRef = inputRef ?? localRef
  const words = chatMessages[chatLocale()]

  const mentionOpen = triggerMode !== null

  const syncEditorState = React.useCallback(() => {
    const el = editorRef.current
    if (!el) return
    const { text, mentions } = serializeEditor(el)
    const empty = text.trim() === '' && mentions.length === 0
    if (empty && el.innerHTML !== '') {
      // Clear stray <br> / <div><br></div> left by WebKit after deleting newlines so caret stays centered.
      el.innerHTML = ''
    }
    setHasContent(!empty)
    if (!ime.composing) {
      const detected = getTriggerBeforeCaret(el)
      const pool = detected?.trigger === '/' ? slashCandidates : mentionCandidates
      if (detected && pool.length > 0) {
        setTriggerMode(detected.trigger)
        setMentionQuery(detected.query)
        setMentionIndex(0)
      } else {
        setTriggerMode(null)
      }
    }
  }, [editorRef, mentionCandidates.length, slashCandidates.length])

  const filteredMentions = React.useMemo(() => {
    const q = mentionQuery.trim().toLowerCase()
    const pool = triggerMode === '/' ? slashCandidates : mentionCandidates
    return pool
      .filter((c) => !q || c.label.toLowerCase().includes(q) || (c.detail ?? '').toLowerCase().includes(q))
      .slice(0, 8)
  }, [mentionCandidates, slashCandidates, triggerMode, mentionQuery])

  React.useEffect(() => {
    onMentionQuery?.(triggerMode === '@' ? mentionQuery.trim() : '')
  }, [onMentionQuery, triggerMode, mentionQuery])

  React.useEffect(() => {
    if (!mentionOpen) return
    mentionItemRefs.current[mentionIndex]?.scrollIntoView({ block: 'nearest' })
  }, [mentionIndex, mentionOpen])

  const insertInlineMention = (item: MentionRef) => {
    const root = editorRef.current
    if (!root) return
    root.focus()

    const sel = window.getSelection()
    let range: Range | null = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    if (!range || !root.contains(range.startContainer)) {
      range = document.createRange()
      range.selectNodeContents(root)
      range.collapse(false)
    }

    // Remove the trailing @query or /query text before caret (save endIdx before mutating range!).
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const textNode = range.startContainer as Text
      const endIdx = range.startOffset
      const before = textNode.data.slice(0, endIdx)
      const match = before.match(/(?:^|[\s\u00A0])([@/][^\s@/\u00A0]*)$/)
      if (match && match[1]) {
        const startIdx = before.length - match[1].length
        range.setStart(textNode, startIdx)
        range.setEnd(textNode, endIdx)
        range.deleteContents()
      }
    }

    if (item.onExecute) {
      setTriggerMode(null)
      setMentionQuery('')
      setMentionIndex(0)
      syncEditorState()
      item.onExecute()
      return
    }

    const chip = document.createElement('span')
    chip.contentEditable = 'false'
    chip.className = 'mention-inline'
    chip.dataset.mentionId = item.id
    chip.dataset.mentionKind = item.kind
    chip.dataset.mentionLabel = item.label
    if (item.target) chip.dataset.mentionTarget = item.target
    const iconWrap = document.createElement('span')
    iconWrap.className = 'inline-flex items-center shrink-0'
    iconWrap.innerHTML = renderToStaticMarkup(
      <MentionKindIcon kind={item.kind} className="h-[13px] w-[13px] text-current" />,
    )
    chip.appendChild(iconWrap)
    const lbl = document.createElement('span')
    lbl.textContent = item.label
    chip.appendChild(lbl)

    const spacer = document.createTextNode('\u00A0')
    range.insertNode(spacer)
    range.insertNode(chip)

    const nextRange = document.createRange()
    nextRange.setStartAfter(spacer)
    nextRange.collapse(true)
    sel?.removeAllRanges()
    sel?.addRange(nextRange)

    setTriggerMode(null)
    setMentionQuery('')
    setMentionIndex(0)
    syncEditorState()
  }

  const submit = async () => {
    const el = editorRef.current
    const { text, mentions } = el ? serializeEditor(el) : { text: '', mentions: [] }
    if ((!text && files.length === 0 && mentions.length === 0) || disabled || sending) return
    const nextFiles = [...files]
    if (el) el.innerHTML = ''
    setHasContent(false)
    setFiles([])
    setTriggerMode(null)
    await onSend(text, nextFiles, mentions, quoting?.ref)
  }

  const addPaths = React.useCallback((paths: string[]) => {
    const next = paths.map((p) => ({ id: `${p}-${Date.now()}`, name: p.split('/').pop() || p, path: p }))
    if (next.length > 0) setFiles((prev) => [...prev, ...next.filter((n) => !prev.some((f) => 'path' in f && f.path === n.path))])
    for (const draft of next) {
      void localImagePreview(draft.path).then((preview) => {
        if (preview) setFiles((prev) => prev.map((f) => (f.id === draft.id ? { ...f, preview } : f)))
      })
    }
  }, [])
  // Content with no file behind it (a pasted screenshot, a browser-only pick) travels
  // as bytes; the host puts it in DSH's attachment store like any other file.
  const addFileList = async (list: FileList | null) => {
    if (!list) return
    for (const f of Array.from(list)) {
      try {
        const attachment = await fileToAttachment(f)
        const preview = 'data' in attachment && attachment.mediaType.startsWith('image/') ? `data:${attachment.mediaType};base64,${attachment.data}` : undefined
        setFiles((prev) => [...prev, { ...attachment, id: `${f.name}-${f.size}-${Date.now()}`, ...(preview ? { preview } : {}) }])
      } catch {
        onAttachError?.(f.name)
      }
    }
  }
  const pickAttachments = async () => {
    const picked = await pickFiles().catch(() => [] as string[])
    if (picked === null) fileInputRef.current?.click()
    else addPaths(picked)
  }
  React.useEffect(() => onWindowFileDrop({ over: setDragging, drop: addPaths }), [addPaths])

  React.useEffect(() => {
    const win = window as unknown as { __blooReceiveShare?: (text: string) => void; __blooPendingShare?: string }
    const injectSharedText = (raw: string) => {
      const text = String(raw || '').trim()
      const el = editorRef.current
      if (!text || !el) return
      const existing = el.textContent || ''
      el.textContent = existing ? `${existing}\n${text}` : text
      syncEditorState()
      window.dispatchEvent(new CustomEvent('bloo:focus-chat'))
      window.requestAnimationFrame(() => el.focus())
    }
    const onExternalShare = (ev: Event) => {
      const detail = (ev as CustomEvent<{ text?: string }>).detail
      if (detail?.text) injectSharedText(detail.text)
    }
    window.addEventListener('bloo:external-share', onExternalShare)
    win.__blooReceiveShare = injectSharedText
    if (win.__blooPendingShare) {
      const pending = win.__blooPendingShare
      delete win.__blooPendingShare
      injectSharedText(pending)
    }
    return () => {
      window.removeEventListener('bloo:external-share', onExternalShare)
      delete win.__blooReceiveShare
    }
  }, [editorRef, syncEditorState])

  return (
    <div className="pointer-events-none absolute bottom-0 left-0 right-0 px-4 pb-4 pt-4 z-30">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: 'linear-gradient(to top, var(--bg-canvas) 0%, var(--bg-canvas) 72%, transparent 100%)' }}
      />
      <div className="mx-auto max-w-[680px] relative z-10">
        {mentionOpen && filteredMentions.length > 0 && (
          <div className="pointer-events-auto absolute bottom-full left-0 right-0 mb-2 liquid-glass-menu rounded-[14px] p-1.5 max-h-[240px] overflow-y-auto scroll-none animate-fade-up">
            {filteredMentions.map((item, idx) => (
              <button
                key={`${item.kind}-${item.id}`}
                ref={(el) => {
                  mentionItemRefs.current[idx] = el
                }}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  insertInlineMention(item)
                }}
                className={cn(
                  'w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left cursor-pointer transition-colors',
                  idx === mentionIndex ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]/70',
                )}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <MentionKindIcon kind={item.kind} />
                  {/* 截断纪律：`.truncate` 会把 flex item 的自动最小尺寸清零。label 是首要
                      信息，`shrink-0` 完整优先；detail 是辅助信息，`min-w-0` 承担全部收缩，
                      不够就直接省略，绝不允许反过来把 label 挤成一个字符。 */}
                  <span className="text-[12px] font-medium text-[var(--text-primary)] truncate shrink-0 max-w-[70%]">
                    {item.label}
                  </span>
                  {item.detail && (
                    <span className="text-[11px] text-[var(--text-secondary)] truncate min-w-0">
                      {item.detail}
                    </span>
                  )}
                </div>
                {item.kind !== 'command' && (
                  <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0">
                    {KIND_LABEL[item.kind]}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        {quoting && (
          <div className="mb-2 flex items-center gap-2.5">
            <span className="w-9 shrink-0" aria-hidden="true" />
            <div className="pointer-events-auto inline-flex min-w-0 max-w-full items-center gap-1 h-8 liquid-glass rounded-full pl-3 pr-1.5 text-[12px] animate-fade-up">
              <button
                type="button"
                onClick={() => quoting.ref.envelopeId && onJumpToQuote?.(quoting.ref.envelopeId)}
                disabled={!quoting.ref.envelopeId || !onJumpToQuote}
                className="inline-flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer disabled:cursor-default focus:outline-none"
              >
                <Quote aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className="shrink-0 font-medium text-[var(--text-primary)]">{quoting.sender}</span>
                <span className="min-w-0 truncate text-[var(--text-secondary)]">
                  {stripMarkdownForExcerpt(quoting.text) || words.quoteEmpty}
                </span>
              </button>
              <IconAction size="sm" label={words.replyPlaceholder} onClick={onCancelQuote}>
                <X className="h-3.5 w-3.5" />
              </IconAction>
            </div>
          </div>
        )}

        <div className="flex items-end gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void addFileList(e.target.files)
              e.target.value = ''
            }}
          />
          <Button
            variant="chrome"
            onClick={() => void pickAttachments()}
            disabled={disabled}
            aria-label={words.attach}
            className="pointer-events-auto shrink-0"
          >
            <Plus className="h-4 w-4" />
          </Button>

          <div
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              // Inside the app the window delivers drops with real paths (onWindowFileDrop);
              // this path only serves a plain browser.
              if (!isTauriRuntime()) void addFileList(e.dataTransfer.files)
            }}
            className={cn(
              'pointer-events-auto flex-1 min-w-0 liquid-glass rounded-[22px] px-4 py-1.5',
              dragging && 'ring-2 ring-[var(--accent-primary)]',
            )}
          >
            {files.length > 0 && (
              <div className="flex flex-wrap items-end gap-1.5 mb-2">
                {files.map((f) => {
                  const remove = (
                    <button
                      type="button"
                      aria-label={words.removeAttachment(f.name)}
                      onClick={() => setFiles((prev) => prev.filter((item) => item.id !== f.id))}
                      className="hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )
                  // Images show as a small preview; anything else is a file name.
                  return f.preview ? (
                    <span key={f.id} title={f.name} className="group relative inline-block">
                      <img src={f.preview} alt={f.name} className="h-14 w-14 rounded-[8px] object-cover border border-[var(--border-hairline)]" />
                      <span className="absolute -right-1 -top-1 hidden h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-surface-solid)] text-[var(--text-secondary)] border border-[var(--border-subtle)] shadow-[var(--shadow-control)] group-hover:flex group-focus-within:flex">{remove}</span>
                    </span>
                  ) : (
                    <span
                      key={f.id}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[var(--bg-pill)] text-[var(--text-secondary)] border border-[var(--border-hairline)]"
                    >
                      <span className="truncate max-w-[160px]">{f.name}</span>
                      {remove}
                    </span>
                  )
                })}
              </div>
            )}

            <div className="relative">
              {!hasContent && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none select-none absolute inset-y-0 left-0 flex items-center text-[14px] leading-[24px] text-[var(--text-muted)]"
                >
                  {disabled ? words.placeholderOffline : offlineQueueMode ? words.placeholderOfflineQueue : words.placeholder}
                </span>
              )}
              <div
                ref={editorRef}
                contentEditable={!disabled}
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                aria-label={words.input}
                onCompositionStart={ime.onCompositionStart}
                onCompositionEnd={() => {
                  ime.onCompositionEnd()
                  syncEditorState()
                }}
                onInput={syncEditorState}
                onPaste={(e) => {
                  const items = e.clipboardData?.files
                  if (items && items.length > 0) {
                    e.preventDefault()
                    void addFileList(items)
                    return
                  }
                  const plain = e.clipboardData?.getData('text/plain')
                  if (plain !== undefined) {
                    e.preventDefault()
                    document.execCommand('insertText', false, plain)
                  }
                }}
                onKeyDown={(e) => {
                  if (ime.guard(e.nativeEvent)) return
                  if (mentionOpen && filteredMentions.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setMentionIndex((i) => (i + 1) % filteredMentions.length)
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setMentionIndex((i) => (i - 1 + filteredMentions.length) % filteredMentions.length)
                      return
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      const target = filteredMentions[mentionIndex] ?? filteredMentions[0]
                      if (target) insertInlineMention(target)
                      return
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setTriggerMode(null)
                      return
                    }
                  }
                  if (e.key === 'Backspace' && editorRef.current && removeChipBeforeCaret(editorRef.current, window.getSelection())) {
                    e.preventDefault()
                    syncEditorState()
                    return
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void submit()
                  }
                }}
                className={cn(
                  'composer-editor w-full min-h-[24px] max-h-[160px] overflow-y-auto scroll-none outline-none',
                  'text-[14px] leading-[24px] text-[var(--text-primary)] whitespace-pre-wrap break-words',
                  disabled && 'opacity-50 pointer-events-none',
                )}
              />
            </div>
          </div>

          {mobileLayout && (hasContent || files.length > 0) && (
            <Button
              variant="primary"
              onClick={() => void submit()}
              disabled={disabled || sending}
              aria-label={words.send}
              className="pointer-events-auto shrink-0 h-9 w-9 p-0 rounded-full"
            >
              <ArrowUp className="h-4 w-4" weight="bold" />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
