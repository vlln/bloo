import * as React from 'react'
import { ArrowUp, ArrowUpRight, Check, FileText, Paperclip, Target, X } from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { todayIsoDate } from '@/components/matters/matter-helpers'
import { Avatar } from '@/components/ui/avatar'
import { Input } from '@/components/ui/input'
import {
  connectGatewayStream,
  fileToAttachment,
  initGatewayDiscovery,
  isTauriRuntime,
  localImagePreview,
  onWindowFileDrop,
  pickFiles,
  sendInboundMessage,
  type OutboundRecord,
  type OutgoingAttachment,
} from '@/lib/gateway'
import { createMatter } from '@/lib/matters-api'
import { dispatchNativeNotification } from '@/lib/notifications'
import {
  focusMainWindowFromQuick,
  getGlassTier,
  hideQuickWindow,
  resizeQuickWindow,
  setQuickBlurHideSuppressed,
  type GlassTier,
} from '@/lib/quick-hotkey'
import { applyThemeSelection, readDarkTheme, readLightTheme } from '@/lib/theme'
import { readUiPrefs } from '@/lib/ui-prefs'
import { cn } from '@/lib/utils'
import { quickLocale, quickMessages } from './quick-text'

type QuickMode = 'chat' | 'matter'
type ReplyState = 'idle' | 'thinking' | 'replied'
type WhenChoice = 'today' | 'tomorrow' | 'anytime'
type AttachmentDraft = OutgoingAttachment & { id: string; preview?: string }

const HEIGHT_CHAT_IDLE = 56
const HEIGHT_ATTACH_ROW = 52
const HEIGHT_CHAT_THINKING = 136
const HEIGHT_CHAT_REPLIED = 264
const HEIGHT_MATTER = 172
const RADIUS_CAPSULE = 28
const RADIUS_CARD = 20
const REPLY_TIMEOUT_MS = 90_000

function tomorrowIsoDate(): string {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function resolveWhenValue(choice: WhenChoice): string | null {
  if (choice === 'today') return todayIsoDate()
  if (choice === 'tomorrow') return tomorrowIsoDate()
  return null
}

function extractOutboundText(rec: OutboundRecord): string {
  const direct = (rec.text || '').trim()
  if (direct) return direct
  const blocks = rec.envelope?.blocks
  if (Array.isArray(blocks) && blocks.length > 0) {
    const joined = blocks
      .map((b) => (b.text || b.caption || b.code || '').trim())
      .filter(Boolean)
      .join('\n')
    if (joined) return joined
  }
  const card = rec.card || rec.envelope?.card
  if (card) return (card.summary || card.title || '').trim()
  return ''
}

function syncSurfaceTheme() {
  const prefs = readUiPrefs()
  const systemDark =
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  const isDark = prefs.colorMode === 'dark' || (prefs.colorMode === 'system' && systemDark)
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', isDark)
  }
  applyThemeSelection(isDark, readLightTheme(), readDarkTheme())
}

export function QuickCaptureApp() {
  const t = quickMessages[quickLocale()]
  const [mode, setMode] = React.useState<QuickMode>('chat')
  const [text, setText] = React.useState('')
  const [attachments, setAttachments] = React.useState<AttachmentDraft[]>([])
  const [dragging, setDragging] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const [replyState, setReplyState] = React.useState<ReplyState>('idle')
  const [sentPrompt, setSentPrompt] = React.useState('')
  const [replyText, setReplyText] = React.useState('')

  const [matterTitle, setMatterTitle] = React.useState('')
  const [matterNotes, setMatterNotes] = React.useState('')
  const [matterWhen, setMatterWhen] = React.useState<WhenChoice>('today')
  const [savingMatter, setSavingMatter] = React.useState(false)

  const [glassTier, setGlassTier] = React.useState<GlassTier>(
    isTauriRuntime() ? 'native-liquid' : 'css',
  )

  const chatInputRef = React.useRef<HTMLInputElement | null>(null)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const matterTitleRef = React.useRef<HTMLInputElement | null>(null)
  const matterNotesRef = React.useRef<HTMLTextAreaElement | null>(null)
  const readyRef = React.useRef<Promise<unknown> | null>(null)
  const isWindowOpenRef = React.useRef(true)
  const replyStateRef = React.useRef<ReplyState>('idle')
  const closeStreamRef = React.useRef<(() => void) | null>(null)
  const replyTimerRef = React.useRef<number | null>(null)

  React.useEffect(() => {
    replyStateRef.current = replyState
  }, [replyState])

  React.useEffect(() => {
    void getGlassTier().then(setGlassTier)
  }, [])

  const stopReplyStream = React.useCallback(() => {
    if (replyTimerRef.current !== null) {
      window.clearTimeout(replyTimerRef.current)
      replyTimerRef.current = null
    }
    if (closeStreamRef.current) {
      closeStreamRef.current()
      closeStreamRef.current = null
    }
  }, [])

  const ensureGateway = React.useCallback(() => {
    if (!readyRef.current) {
      readyRef.current = initGatewayDiscovery().catch((err) => {
        readyRef.current = null
        throw err
      })
    }
    return readyRef.current
  }, [])

  const syncWindowSize = React.useCallback(
    (nextMode: QuickMode, nextReply: ReplyState, hasAttach: boolean) => {
      if (nextMode === 'matter') {
        void resizeQuickWindow(HEIGHT_MATTER, RADIUS_CARD)
        return
      }
      const extra = hasAttach ? HEIGHT_ATTACH_ROW : 0
      if (nextReply === 'thinking') {
        void resizeQuickWindow(HEIGHT_CHAT_THINKING + extra, RADIUS_CARD)
        return
      }
      if (nextReply === 'replied') {
        void resizeQuickWindow(Math.min(340, HEIGHT_CHAT_REPLIED + extra), RADIUS_CARD)
        return
      }
      if (hasAttach) {
        void resizeQuickWindow(HEIGHT_CHAT_IDLE + HEIGHT_ATTACH_ROW, RADIUS_CARD)
        return
      }
      void resizeQuickWindow(HEIGHT_CHAT_IDLE, RADIUS_CAPSULE)
    },
    [],
  )

  React.useEffect(() => {
    syncWindowSize(mode, replyState, attachments.length > 0)
  }, [mode, replyState, attachments.length, syncWindowSize])

  const addPaths = React.useCallback((paths: string[]) => {
    if (paths.length === 0) return
    setMode('chat')
    setError(null)
    const next = paths.map((p) => ({
      id: `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: p.split('/').pop() || p,
      path: p,
    }))
    setAttachments((prev) => [
      ...prev,
      ...next.filter((n) => !prev.some((f) => 'path' in f && f.path === n.path)),
    ])
    for (const draft of next) {
      void localImagePreview(draft.path).then((preview) => {
        if (preview) {
          setAttachments((prev) =>
            prev.map((f) => (f.id === draft.id ? { ...f, preview } : f)),
          )
        }
      })
    }
    requestAnimationFrame(() => chatInputRef.current?.focus())
  }, [])

  const addFileList = React.useCallback(
    async (list: FileList | File[] | null) => {
      if (!list || list.length === 0) return
      setMode('chat')
      setError(null)
      for (const f of Array.from(list)) {
        try {
          const attachment = await fileToAttachment(f)
          const preview =
            'data' in attachment && attachment.mediaType.startsWith('image/')
              ? `data:${attachment.mediaType};base64,${attachment.data}`
              : undefined
          setAttachments((prev) => [
            ...prev,
            {
              ...attachment,
              id: `${f.name}-${f.size}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              ...(preview ? { preview } : {}),
            },
          ])
        } catch {
          setError(`${t.attachFailed}: ${f.name}`)
        }
      }
      requestAnimationFrame(() => chatInputRef.current?.focus())
    },
    [t.attachFailed],
  )

  const pickAttachments = React.useCallback(async () => {
    if (sending) return
    setError(null)
    await setQuickBlurHideSuppressed(true)
    try {
      const picked = await pickFiles().catch(() => [] as string[])
      if (picked === null) {
        fileInputRef.current?.click()
      } else if (picked.length > 0) {
        addPaths(picked)
      }
    } finally {
      await setQuickBlurHideSuppressed(false)
      requestAnimationFrame(() => chatInputRef.current?.focus())
    }
  }, [addPaths, sending])

  React.useEffect(
    () => onWindowFileDrop({ over: setDragging, drop: addPaths }),
    [addPaths],
  )

  React.useEffect(() => {
    syncSurfaceTheme()
    void ensureGateway().catch(() => {})
    chatInputRef.current?.focus()

    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onScheme = () => syncSurfaceTheme()
    mq.addEventListener?.('change', onScheme)
    window.addEventListener('storage', onScheme)

    if (!isTauriRuntime()) {
      return () => {
        stopReplyStream()
        mq.removeEventListener?.('change', onScheme)
        window.removeEventListener('storage', onScheme)
      }
    }

    let unlistenOpen: (() => void) | null = null
    let unlistenClosed: (() => void) | null = null
    let cancelled = false

    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      const stopOpen = await listen('quick://open', () => {
        isWindowOpenRef.current = true
        syncSurfaceTheme()
        void ensureGateway().catch(() => {})
        setError(null)
        if (replyStateRef.current !== 'thinking') {
          stopReplyStream()
          setMode('chat')
          setReplyState('idle')
          setSentPrompt('')
          setReplyText('')
          setAttachments([])
          void resizeQuickWindow(HEIGHT_CHAT_IDLE, RADIUS_CAPSULE)
        } else {
          void resizeQuickWindow(HEIGHT_CHAT_THINKING, RADIUS_CARD)
        }
        requestAnimationFrame(() => {
          chatInputRef.current?.focus()
          chatInputRef.current?.select()
        })
      })

      const stopClosed = await listen('quick://closed', () => {
        isWindowOpenRef.current = false
        setDragging(false)
        if (replyStateRef.current !== 'thinking') {
          stopReplyStream()
          setMode('chat')
          setReplyState('idle')
          setSentPrompt('')
          setReplyText('')
          setAttachments([])
          setMatterTitle('')
          setMatterNotes('')
          setMatterWhen('today')
          setError(null)
          void resizeQuickWindow(HEIGHT_CHAT_IDLE, RADIUS_CAPSULE)
        }
      })

      if (cancelled) {
        stopOpen()
        stopClosed()
      } else {
        unlistenOpen = stopOpen
        unlistenClosed = stopClosed
      }
    })

    return () => {
      cancelled = true
      stopReplyStream()
      unlistenOpen?.()
      unlistenClosed?.()
      mq.removeEventListener?.('change', onScheme)
      window.removeEventListener('storage', onScheme)
    }
  }, [ensureGateway, stopReplyStream])

  const toggleMode = React.useCallback(() => {
    if (sending || savingMatter) return
    setError(null)
    if (mode === 'chat') {
      const carry = text.trim()
      if (carry && !matterTitle.trim()) {
        setMatterTitle(carry)
        setText('')
      }
      setMode('matter')
      requestAnimationFrame(() => matterTitleRef.current?.focus())
    } else {
      const carry = matterTitle.trim()
      if (carry && !text.trim()) {
        setText(carry)
        setMatterTitle('')
      }
      setMode('chat')
      requestAnimationFrame(() => chatInputRef.current?.focus())
    }
  }, [matterTitle, mode, savingMatter, sending, text])

  const submitChat = React.useCallback(
    async (openMain: boolean) => {
      const trimmed = text.trim()
      const hasAttach = attachments.length > 0
      if (!trimmed && !hasAttach) {
        if (openMain && replyState !== 'idle') {
          stopReplyStream()
          setReplyState('idle')
          setReplyText('')
          setSentPrompt('')
          await focusMainWindowFromQuick()
        }
        return
      }
      if (sending) return
      setSending(true)
      setError(null)
      const outboundAttachments: OutgoingAttachment[] = attachments.map((a) =>
        'path' in a
          ? { name: a.name, path: a.path }
          : { name: a.name, mediaType: a.mediaType, data: a.data },
      )
      const echoLabel =
        trimmed || outboundAttachments.map((a) => `[${a.name}]`).join(' ')
      try {
        await ensureGateway()
        if (openMain) {
          stopReplyStream()
          await sendInboundMessage({
            text: trimmed,
            ...(outboundAttachments.length ? { attachments: outboundAttachments } : {}),
          })
          setText('')
          setAttachments([])
          setReplyState('idle')
          setReplyText('')
          setSentPrompt('')
          await focusMainWindowFromQuick()
          return
        }

        stopReplyStream()
        let baselineSeq = 0
        let receivedAnyReply = false

        const closeStream = connectGatewayStream({
          afterSeq: Number.MAX_SAFE_INTEGER,
          channelId: 'quick',
          onReady: (data) => {
            if (typeof data.outboxSeq === 'number') {
              baselineSeq = data.outboxSeq
            }
          },
          onOutbound: (rec) => {
            if (rec.seq <= baselineSeq) return
            const ch = (rec.targetChannel || rec.channelId || '').toLowerCase()
            if (ch && ch !== 'web' && ch !== 'desktop' && ch !== 'quick' && !ch.startsWith('desktop:')) {
              return
            }
            const content = extractOutboundText(rec)
            if (!content) return
            receivedAnyReply = true

            if (!isWindowOpenRef.current) {
              void dispatchNativeNotification({
                title: t.avatarAlt,
                body: content,
                dedupeKey: `quick-reply:${rec.id || rec.seq}`,
              })
              stopReplyStream()
              setReplyState('idle')
              setReplyText('')
              setSentPrompt('')
              return
            }

            setReplyText((prev) => (prev ? `${prev}\n\n${content}` : content))
            setReplyState('replied')
            requestAnimationFrame(() => chatInputRef.current?.focus())
          },
          onTurnFact: (fact) => {
            if (fact.source !== 'turn') return
            if (fact.kind === 'completed' && receivedAnyReply) {
              stopReplyStream()
              return
            }
            if (
              !receivedAnyReply &&
              (fact.kind === 'error' || fact.kind === 'aborted' || fact.kind === 'blocked')
            ) {
              stopReplyStream()
              setReplyState('idle')
              setSentPrompt('')
              setError(fact.message || t.sendFailed)
            }
          },
        })

        closeStreamRef.current = closeStream
        replyTimerRef.current = window.setTimeout(() => {
          stopReplyStream()
          if (replyStateRef.current === 'thinking') {
            setReplyState('idle')
            setSentPrompt('')
          }
        }, REPLY_TIMEOUT_MS)

        setSentPrompt(echoLabel)
        setReplyText('')
        setReplyState('thinking')
        setText('')
        setAttachments([])

        await sendInboundMessage({
          text: trimmed,
          ...(outboundAttachments.length ? { attachments: outboundAttachments } : {}),
        })
      } catch (err) {
        stopReplyStream()
        readyRef.current = null
        setReplyState('idle')
        setSentPrompt('')
        setError(err instanceof Error && err.message ? err.message : t.sendFailed)
      } finally {
        setSending(false)
      }
    },
    [attachments, ensureGateway, replyState, sending, stopReplyStream, t.avatarAlt, t.sendFailed, text],
  )

  const submitMatter = React.useCallback(async () => {
    const title = matterTitle.trim()
    if (!title || savingMatter) return
    setSavingMatter(true)
    setError(null)
    try {
      await ensureGateway()
      const notes = matterNotes.trim()
      await createMatter({
        kind: 'matter',
        title,
        ...(notes ? { notes } : {}),
        when: resolveWhenValue(matterWhen),
      })
      setMatterTitle('')
      setMatterNotes('')
      setMatterWhen('today')
      setMode('chat')
      await hideQuickWindow(true)
    } catch (err) {
      readyRef.current = null
      setError(err instanceof Error && err.message ? err.message : t.matterSaveFailed)
    } finally {
      setSavingMatter(false)
    }
  }, [ensureGateway, matterNotes, matterTitle, matterWhen, savingMatter, t.matterSaveFailed])

  const onChatPaste = React.useCallback(
    (e: React.ClipboardEvent<HTMLInputElement>) => {
      const filesFromList = e.clipboardData?.files
      if (filesFromList && filesFromList.length > 0) {
        e.preventDefault()
        void addFileList(filesFromList)
        return
      }
      const items = e.clipboardData?.items
      if (!items) return
      const pastedFiles: File[] = []
      for (const item of Array.from(items)) {
        if (item.kind === 'file') {
          const f = item.getAsFile()
          if (f) pastedFiles.push(f)
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault()
        void addFileList(pastedFiles)
      }
    },
    [addFileList],
  )

  const onChatKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setError(null)
        void hideQuickWindow(true)
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        toggleMode()
        return
      }
      if (e.key === 'Backspace' && text === '' && attachments.length > 0) {
        e.preventDefault()
        setAttachments((prev) => prev.slice(0, -1))
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        void submitChat(e.metaKey || e.ctrlKey)
      }
    },
    [attachments.length, submitChat, text, toggleMode],
  )

  const onMatterTitleKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setError(null)
        void hideQuickWindow(true)
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        toggleMode()
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        matterNotesRef.current?.focus()
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        void submitMatter()
      }
    },
    [submitMatter, toggleMode],
  )

  const onMatterNotesKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setError(null)
        void hideQuickWindow(true)
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        toggleMode()
        return
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        void submitMatter()
        return
      }
      if (e.key === 'ArrowUp' && (e.currentTarget.selectionStart ?? 0) === 0) {
        e.preventDefault()
        matterTitleRef.current?.focus()
      }
    },
    [submitMatter, toggleMode],
  )

  const isExpanded = mode === 'matter' || replyState !== 'idle' || attachments.length > 0
  const isNativeGlass = glassTier !== 'css'
  const canSendChat = (text.trim().length > 0 || attachments.length > 0) && !sending
  const hasMatterTitle = matterTitle.trim().length > 0

  return (
    <div
      className={cn(
        'flex h-full w-full flex-col overflow-hidden select-none',
        isExpanded ? 'rounded-[20px]' : 'rounded-full',
        isNativeGlass ? 'bg-transparent' : 'liquid-glass-sheet',
        dragging && 'ring-2 ring-inset ring-[var(--accent-primary)]/60',
      )}
      data-glass-tier={glassTier}
    >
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

      {/* Top 56px Spotlight / Quick Entry Header */}
      <div
        className="flex h-14 shrink-0 items-center gap-3 px-4"
        data-tauri-drag-region="deep"
      >
        <button
          type="button"
          onClick={toggleMode}
          aria-label={t.switchModeLabel}
          className={cn(
            'flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors duration-150 cursor-pointer press-icon',
            mode === 'matter'
              ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
              : 'hover:ring-2 hover:ring-[var(--border-subtle)]',
          )}
        >
          {mode === 'chat' ? (
            <Avatar src={whaleAvatarUrl} alt={t.avatarAlt} size="sm" className="shrink-0" />
          ) : (
            <Target className="h-4 w-4" weight="duotone" />
          )}
        </button>

        <div className="flex min-w-0 flex-1 flex-col justify-center">
          {mode === 'chat' ? (
            <Input
              ref={chatInputRef}
              variant="inline"
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                if (error) setError(null)
              }}
              onPaste={onChatPaste}
              onKeyDown={onChatKeyDown}
              disabled={sending}
              placeholder={
                dragging
                  ? t.dropHint
                  : sending
                    ? t.sending
                    : replyState === 'replied'
                      ? t.followUpPlaceholder
                      : t.placeholder
              }
              aria-label={t.placeholder}
              className="h-8 w-full text-left text-[16px] leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          ) : (
            <Input
              ref={matterTitleRef}
              variant="inline"
              value={matterTitle}
              onChange={(e) => {
                setMatterTitle(e.target.value)
                if (error) setError(null)
              }}
              onKeyDown={onMatterTitleKeyDown}
              disabled={savingMatter}
              placeholder={savingMatter ? t.matterSaving : t.matterTitlePlaceholder}
              aria-label={t.matterTitlePlaceholder}
              className="h-8 w-full text-left text-[16px] font-medium leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          )}
          {error && (
            <div className="truncate text-[11px] leading-tight text-[var(--status-danger)]">
              {error}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={toggleMode}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--bg-pill)] px-2 py-1 text-[11px] leading-none text-[var(--text-muted)] transition-colors duration-150 hover:text-[var(--text-primary)] cursor-pointer press-pill"
        >
          <span className="opacity-70">Tab</span>
          <span>{mode === 'chat' ? t.modeMatter : t.modeChat}</span>
        </button>

        {mode === 'chat' && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={sending}
              aria-label={t.attachLabel}
              onClick={() => void pickAttachments()}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer press-icon"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={!canSendChat}
              aria-label={t.sendLabel}
              onClick={() => void submitChat(false)}
              className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors duration-150',
                canSendChat
                  ? 'bg-[var(--accent-primary)] text-white cursor-pointer hover:brightness-110 press-icon'
                  : 'bg-[var(--bg-pill)] text-[var(--text-muted)] cursor-default',
              )}
            >
              <ArrowUp className="h-3.5 w-3.5" weight="bold" />
            </button>
          </div>
        )}
      </div>

      {/* Chat Pending Attachments Strip */}
      {mode === 'chat' && attachments.length > 0 && (
        <div className="flex h-[52px] shrink-0 items-center gap-2 overflow-x-auto border-t border-[var(--border-subtle)]/50 px-4 scroll-none">
          {attachments.map((item) => (
            <div
              key={item.id}
              className={cn(
                'group relative flex shrink-0 items-center',
                item.preview
                  ? 'h-9 w-9 overflow-hidden rounded-lg bg-[var(--bg-pill)]'
                  : 'h-7 max-w-[160px] gap-1.5 rounded-full bg-[var(--bg-pill)] pl-2.5 pr-1.5 text-[12px] text-[var(--text-secondary)]',
              )}
            >
              {item.preview ? (
                <img
                  src={item.preview}
                  alt={item.name}
                  className="h-full w-full object-cover"
                />
              ) : (
                <>
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="truncate">{item.name}</span>
                </>
              )}
              <button
                type="button"
                aria-label={t.removeAttachment}
                onClick={() =>
                  setAttachments((prev) => prev.filter((f) => f.id !== item.id))
                }
                className={cn(
                  'flex items-center justify-center rounded-full transition-colors duration-150 cursor-pointer',
                  item.preview
                    ? 'absolute top-0.5 right-0.5 h-4 w-4 bg-black/60 text-white hover:bg-black/80'
                    : 'h-4 w-4 shrink-0 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <X className="h-2.5 w-2.5" weight="bold" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Chat Expanded Reply Body */}
      {mode === 'chat' && replyState !== 'idle' && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--border-subtle)]/60">
          {sentPrompt && (
            <div className="shrink-0 truncate px-4 pt-2 text-[12px] text-[var(--text-muted)]">
              {sentPrompt}
            </div>
          )}

          {replyState === 'thinking' ? (
            <div className="flex flex-1 items-center justify-between px-4 py-2">
              <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
                <span className="h-2 w-2 rounded-full bg-[var(--accent-primary)] animate-pulse" />
                <span>{t.thinking}</span>
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">{t.bgReplyHint}</span>
            </div>
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto scroll-none px-4 py-2 text-[14px] leading-relaxed text-[var(--text-primary)] select-text">
                <MarkdownText text={replyText} />
              </div>
              <div className="flex h-9 shrink-0 items-center justify-end border-t border-[var(--border-subtle)]/40 px-4">
                <button
                  type="button"
                  onClick={() => {
                    stopReplyStream()
                    setReplyState('idle')
                    setReplyText('')
                    setSentPrompt('')
                    void focusMainWindowFromQuick()
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer press-pill"
                >
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  <span>{t.openInMain}</span>
                  <span className="text-[11px] text-[var(--text-muted)]">⌘↵</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Matter Quick Entry Body */}
      {mode === 'matter' && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--border-subtle)]/60">
          <textarea
            ref={matterNotesRef}
            value={matterNotes}
            onChange={(e) => setMatterNotes(e.target.value)}
            onKeyDown={onMatterNotesKeyDown}
            disabled={savingMatter}
            placeholder={t.matterNotesPlaceholder}
            rows={2}
            className="min-h-0 flex-1 resize-none bg-transparent px-4 py-2 text-[13px] leading-relaxed text-[var(--text-secondary)] placeholder:text-[var(--text-muted)] focus:outline-none scroll-none"
          />
          <div className="flex h-11 shrink-0 items-center justify-between border-t border-[var(--border-subtle)]/40 px-4">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'today', label: t.whenToday },
                  { id: 'tomorrow', label: t.whenTomorrow },
                  { id: 'anytime', label: t.whenAnytime },
                ] as const
              ).map((opt) => {
                const active = matterWhen === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMatterWhen(opt.id)}
                    className={cn(
                      'rounded-full px-2.5 py-1 text-[12px] leading-none transition-colors duration-150 cursor-pointer press-pill',
                      active
                        ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-primary)]'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              disabled={!hasMatterTitle || savingMatter}
              onClick={() => void submitMatter()}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors duration-150',
                hasMatterTitle && !savingMatter
                  ? 'bg-[var(--accent-primary)] text-white cursor-pointer hover:brightness-110 press-pill'
                  : 'bg-[var(--bg-pill)] text-[var(--text-muted)] cursor-default',
              )}
            >
              <Check className="h-3.5 w-3.5" weight="bold" />
              <span>{t.matterAdd}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
