import { useCallback, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { PaperPlaneRight as Send } from '@phosphor-icons/react'
import { focusMainWindow, isTauriRuntime, openPetContextMenu } from '../../lib/pet-gateway'
import type { Pet } from './engine/pet.js'
import { usePetCanvas } from './use-pet-canvas'
import { usePetGateway } from './use-pet-gateway'
import { usePetPresence } from './use-pet-presence'
import { usePetOutbox } from './use-pet-outbox'
import { usePetSpeech, usePetWhisper } from './use-pet-whisper'
import { applyThemeSelection, readDarkTheme, readLightTheme } from '../../lib/theme'
import { readUiPrefs } from '../../lib/ui-prefs'
import { petLocale, petMessages } from './pet-text'

export function PetSurfaceApp() {
  const t = petMessages[petLocale()]
  const [gazeEnabled, setGazeEnabled] = useState(() => {
    try { return window.localStorage.getItem('whale.pet.gaze') !== 'off' } catch { return true }
  })
  const [dragOver, setDragOver] = useState(false)

  const petRef = useRef<Pet | null>(null)
  const reqIdRef = useRef(1)
  const nextId = useCallback(() => reqIdRef.current++, [])
  const composingRef = useRef(false)
  const compositionEndAtRef = useRef(0)

  const { whisper, showWhisper, clearWhisper, handleBubbleClick } = usePetWhisper()
  const {
    presence, presenceRef, receivePresence, changeDnd,
    dndNotice, dndError, clearError, confirmedDnd, retryDnd,
  } = usePetPresence(petRef, nextId, t.defaultPersonaName, clearWhisper)
  const reportGeometry = usePetGateway({ petRef, presenceRef, receivePresence, nextId, showWhisper })
  const {
    quickText, setQuickText, textPending, enqueueText, enqueueFiles,
    delivery, queued, failed, received, restored, storageError, retryDelivery, cancelDelivery,
  } = usePetOutbox(petRef, nextId)
  const files = delivery?.kind === 'file_drop' ? delivery.payload.files : []
  const fileName = files[0]?.split(/[\\/]/).pop()

  useEffect(() => {
    const syncTheme = () => {
      const mode = readUiPrefs().colorMode
      const sysDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
      const isDark = mode === 'dark' || (mode === 'system' && sysDark)
      document.documentElement.classList.toggle('dark', isDark)
      applyThemeSelection(isDark, readLightTheme(), readDarkTheme())
    }
    syncTheme()
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', syncTheme)
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'whale.pet.gaze') setGazeEnabled(ev.newValue !== 'off')
      if (!ev.key || ev.key.startsWith('whale.theme') || ev.key === 'whale.ui.prefs') syncTheme()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      mq?.removeEventListener?.('change', syncTheme)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  // 原生右键菜单动作（勿扰 / 注视开关）。
  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<{ id: string }>('pet://menu-action', (event) => {
      if (disposed) return
      if (event.payload?.id === 'pet:toggle_dnd') {
        changeDnd(!presenceRef.current.dnd)
      } else if (event.payload?.id === 'pet:toggle_gaze') {
        setGazeEnabled((prev) => {
          const next = !prev
          try { window.localStorage.setItem('whale.pet.gaze', next ? 'on' : 'off') } catch {}
          return next
        })
      }
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [changeDnd, presenceRef])

  const {
    canvasRef, bubbleRef, pillRef, statusRef, retryRef,
    cursorHit, canvasReady, loadFailed, hitFailed, retry, pointerHandlers,
  } = usePetCanvas(petRef, presenceRef, gazeEnabled, reportGeometry)

  const showingStatus = Boolean(delivery || received || dndNotice || dndError || hitFailed)
  usePetSpeech(petRef, showingStatus || loadFailed || !canvasReady ? null : whisper)

  const handleDropFiles = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files || []).map((f) => f.name).filter(Boolean)
    if (!isTauriRuntime()) enqueueFiles(files)
  }

  const handleQuickUtterance = (e: React.FormEvent) => {
    e.preventDefault()
    if (composingRef.current || Date.now() - compositionEndAtRef.current < 80) return
    enqueueText()
  }

  if (loadFailed) return (
    <div className="grid h-screen place-items-center" role="alert">
      <button
        ref={retryRef}
        type="button"
        className="liquid-glass-menu rounded-xl p-3 text-xs text-[var(--text-primary)]"
        onClick={retry}
      >
        {t.loadingFailed}<br />{t.retry}
      </button>
    </div>
  )

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDropFiles}
      onContextMenu={(e) => {
        e.preventDefault()
        void openPetContextMenu(Boolean(presence.dnd), gazeEnabled)
      }}
      className="relative h-screen w-screen overflow-hidden bg-transparent select-none"
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-4 z-30 rounded-3xl border-2 border-dashed border-[#4e8fd9]/70 bg-[#e8f2fc]/35 backdrop-blur-xs" />
      )}

      {/* 3D VRM 身体画布：占满 252×336 参考视口，像素级穿透 */}
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="button"
        aria-label={t.open}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            void focusMainWindow()
          }
        }}
        {...pointerHandlers}
        className="block h-full w-full"
      />

      {/* Liquid Glass Whisper Bubble */}
      {showingStatus ? (
        <div
          ref={statusRef}
          role={failed || dndError || hitFailed ? 'alert' : 'status'}
          aria-atomic="true"
          className="liquid-glass-menu absolute top-2 left-1/2 z-20 w-[calc(100%-16px)] max-w-48 -translate-x-1/2 rounded-xl p-2 text-center text-xs text-[var(--text-primary)]"
        >
          {fileName && <div className="truncate font-medium" title={fileName}>{fileName}</div>}
          {files.length > 1 && <div>{t.fileCount.replace('{n}', String(files.length))}</div>}
          {queued > 0 && <div>{t.queued.replace('{n}', String(queued))}</div>}
          {restored || failed ? (
            <>
              {restored ? t.restored : delivery.kind === 'file_drop' ? t.filesFailed : t.textFailed}
              <div className="flex justify-center gap-2">
                <button type="button" className="p-1" onClick={retryDelivery}>{t.retry}</button>
                <button type="button" className="p-1" onClick={cancelDelivery}>{files.length > 1 ? t.cancelBatch : files.length ? t.cancelFile : t.cancel}</button>
              </div>
            </>
          ) : delivery ? t.sending : received ? t.sent : null}
          {delivery && storageError && <div>{t.storageError}</div>}
          {hitFailed && <div>{t.hitRetry}</div>}
          {dndError ? (
            <div>
              {t.dndFailed}
              <div className="flex justify-center gap-2">
                <button type="button" className="p-1" onClick={retryDnd}>{t.retry}</button>
                <button type="button" className="p-1" onClick={clearError}>{t.cancel}</button>
              </div>
            </div>
          ) : dndNotice && (
            <div>{dndNotice === 'pending' ? t.dndPending : confirmedDnd ? t.dndOn : t.dndOff}</div>
          )}
        </div>
      ) : whisper && (
        <button
          aria-live="polite"
          ref={bubbleRef}
          type="button"
          onClick={handleBubbleClick}
          className="liquid-glass-menu absolute top-1.5 left-1/2 z-20 w-[calc(100%-10px)] max-w-[200px] -translate-x-1/2 cursor-pointer rounded-[14px] px-2.5 py-1.5 text-left text-[11.5px] leading-snug text-[var(--text-primary)] transition hover:brightness-[1.03]"
        >
          <p className="line-clamp-2">{whisper.text}</p>
        </button>
      )}

      {/* Hover quick-say pill */}
      <form
        ref={pillRef}
        data-visible={Boolean(cursorHit || quickText)}
        onSubmit={handleQuickUtterance}
        className={`liquid-glass-menu absolute bottom-1.5 left-1/2 z-20 flex w-[calc(100%-12px)] max-w-[184px] -translate-x-1/2 items-center gap-1.5 rounded-full py-1 pl-2.5 pr-1 transition-opacity duration-200 focus-within:pointer-events-auto focus-within:opacity-100 focus-within:ring-2 ${
          cursorHit || quickText ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <input
          type="text"
          readOnly={textPending}
          aria-label={t.inputPlaceholder}
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
            compositionEndAtRef.current = Date.now()
          }}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              (e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current || Date.now() - compositionEndAtRef.current < 80)
            ) {
              e.preventDefault()
            }
          }}
          placeholder={t.inputPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={textPending || !quickText.trim()}
          aria-label={t.send}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-white transition hover:brightness-110 cursor-pointer"
        >
          <Send className="h-2.5 w-2.5" />
        </button>
      </form>
    </div>
  )
}
