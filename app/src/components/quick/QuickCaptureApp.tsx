import * as React from 'react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Avatar } from '@/components/ui/avatar'
import { Input } from '@/components/ui/input'
import { isTauriRuntime, sendInboundMessage } from '@/lib/gateway'
import { focusMainWindowFromQuick, hideQuickWindow } from '@/lib/quick-hotkey'
import { applyThemeSelection, readDarkTheme, readLightTheme } from '@/lib/theme'
import { readUiPrefs } from '@/lib/ui-prefs'
import { quickLocale, quickMessages } from './quick-text'

function syncSurfaceTheme() {
  const prefs = readUiPrefs()
  const systemDark = typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  const isDark = prefs.colorMode === 'dark' || (prefs.colorMode === 'system' && systemDark)
  applyThemeSelection(isDark, readLightTheme(), readDarkTheme())
}

export function QuickCaptureApp() {
  const t = quickMessages[quickLocale()]
  const [text, setText] = React.useState('')
  const [sending, setSending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const inputRef = React.useRef<HTMLInputElement | null>(null)

  React.useEffect(() => {
    syncSurfaceTheme()
    inputRef.current?.focus()
    if (!isTauriRuntime()) return
    let unlisten: (() => void) | null = null
    let cancelled = false
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      const stop = await listen('quick://open', () => {
        syncSurfaceTheme()
        setError(null)
        requestAnimationFrame(() => {
          inputRef.current?.focus()
          inputRef.current?.select()
        })
      })
      if (cancelled) stop()
      else unlisten = stop
    })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  const submit = React.useCallback(
    async (openMain: boolean) => {
      const trimmed = text.trim()
      if (!trimmed || sending) return
      setSending(true)
      setError(null)
      try {
        await sendInboundMessage({ text: trimmed })
        setText('')
        if (openMain) {
          await focusMainWindowFromQuick()
        } else {
          await hideQuickWindow(true)
        }
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : t.sendFailed)
      } finally {
        setSending(false)
      }
    },
    [sending, t.sendFailed, text],
  )

  const onKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setError(null)
        void hideQuickWindow(true)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        void submit(e.metaKey || e.ctrlKey)
      }
    },
    [submit],
  )

  return (
    <div className="flex h-full w-full items-start justify-center p-2 select-none">
      <div
        className="flex w-full flex-col rounded-[var(--radius-sheet)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-[var(--shadow-elevated)]"
        data-tauri-drag-region="deep"
      >
        <div className="flex items-center gap-3">
          <Avatar src={whaleAvatarUrl} alt={t.avatarAlt} size="sm" className="shrink-0" />
          <Input
            ref={inputRef}
            variant="inline"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              if (error) setError(null)
            }}
            onKeyDown={onKeyDown}
            disabled={sending}
            placeholder={sending ? t.sending : t.placeholder}
            aria-label={t.placeholder}
            className="h-9 flex-1 text-[15px] leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-1.5 py-0.5">
              <kbd className="font-mono">↵</kbd>
              <span>{t.sendLabel}</span>
            </span>
            <span className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-1.5 py-0.5">
              <kbd className="font-mono">⌘↵</kbd>
              <span>{t.openLabel}</span>
            </span>
          </div>
        </div>
        {error && (
          <div className="mt-1 pl-9 text-[12px] text-[var(--status-danger)] truncate">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
