import * as React from 'react'
import { ArrowUp } from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Avatar } from '@/components/ui/avatar'
import { Input } from '@/components/ui/input'
import { initGatewayDiscovery, isTauriRuntime, sendInboundMessage } from '@/lib/gateway'
import { focusMainWindowFromQuick, getGlassTier, hideQuickWindow, type GlassTier } from '@/lib/quick-hotkey'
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
  const [glassTier, setGlassTier] = React.useState<GlassTier>(
    isTauriRuntime() ? 'native-liquid' : 'css',
  )
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const readyRef = React.useRef<Promise<unknown> | null>(null)

  React.useEffect(() => {
    void getGlassTier().then(setGlassTier)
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

  const isNativeGlass = glassTier !== 'css'

  return (
    <div
      className={cn(
        'flex h-full w-full items-center gap-3 rounded-full px-4 select-none',
        isNativeGlass ? 'bg-transparent' : 'liquid-glass-sheet',
      )}
      data-glass-tier={glassTier}
      data-tauri-drag-region="deep"
    >
      <Avatar src={whaleAvatarUrl} alt={t.avatarAlt} size="sm" className="shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col justify-center">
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
          className="h-8 w-full text-left text-[16px] leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />
        {error && (
          <div className="text-[11px] leading-tight text-[var(--status-danger)] truncate">
            {error}
          </div>
        )}
      </div>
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
  )
}
