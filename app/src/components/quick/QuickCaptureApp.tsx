import * as React from 'react'
import { ArrowUp } from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Avatar } from '@/components/ui/avatar'
import { Input } from '@/components/ui/input'
import { initGatewayDiscovery, isTauriRuntime, sendInboundMessage } from '@/lib/gateway'
import { focusMainWindowFromQuick, hideQuickWindow } from '@/lib/quick-hotkey'
import { applyThemeSelection, readDarkTheme, readLightTheme } from '@/lib/theme'
import { readUiPrefs } from '@/lib/ui-prefs'
import { cn } from '@/lib/utils'
import { quickLocale, quickMessages } from './quick-text'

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
  const [text, setText] = React.useState('')
  const [sending, setSending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const readyRef = React.useRef<Promise<unknown> | null>(null)

  const ensureGateway = React.useCallback(() => {
    if (!readyRef.current) {
      readyRef.current = initGatewayDiscovery().catch((err) => {
        readyRef.current = null
        throw err
      })
    }
    return readyRef.current
  }, [])

  React.useEffect(() => {
    syncSurfaceTheme()
    void ensureGateway().catch(() => {})
    inputRef.current?.focus()

    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onScheme = () => syncSurfaceTheme()
    mq.addEventListener?.('change', onScheme)
    window.addEventListener('storage', onScheme)

    if (!isTauriRuntime()) {
      return () => {
        mq.removeEventListener?.('change', onScheme)
        window.removeEventListener('storage', onScheme)
      }
    }

    let unlisten: (() => void) | null = null
    let cancelled = false
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      const stop = await listen('quick://open', () => {
        syncSurfaceTheme()
        void ensureGateway().catch(() => {})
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
      mq.removeEventListener?.('change', onScheme)
      window.removeEventListener('storage', onScheme)
    }
  }, [ensureGateway])

  const submit = React.useCallback(
    async (openMain: boolean) => {
      const trimmed = text.trim()
      if (!trimmed || sending) return
      setSending(true)
      setError(null)
      try {
        await ensureGateway()
        await sendInboundMessage({ text: trimmed })
        setText('')
        if (openMain) {
          await focusMainWindowFromQuick()
        } else {
          await hideQuickWindow(true)
        }
      } catch (err) {
        readyRef.current = null
        setError(err instanceof Error && err.message ? err.message : t.sendFailed)
      } finally {
        setSending(false)
      }
    },
    [ensureGateway, sending, t.sendFailed, text],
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

  const hasText = text.trim().length > 0

  return (
    <div className="flex h-full w-full items-start justify-center px-4 pt-3 pb-5 select-none">
      <div
        className="liquid-glass-sheet flex w-full flex-col rounded-[24px] px-3.5 py-2.5"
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
            className="h-9 flex-1 text-left text-[15px] leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <button
            type="button"
            disabled={!hasText || sending}
            aria-label={t.sendLabel}
            onClick={() => void submit(false)}
            className={cn(
              'flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors duration-150',
              hasText && !sending
                ? 'bg-[var(--accent-primary)] text-white cursor-pointer hover:brightness-110 press-icon'
                : 'bg-[var(--bg-pill)] text-[var(--text-muted)] cursor-default',
            )}
          >
            <ArrowUp className="h-3.5 w-3.5" weight="bold" />
          </button>
        </div>
        {error && (
          <div className="mt-1 pl-10 text-[12px] text-[var(--status-danger)] truncate">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
