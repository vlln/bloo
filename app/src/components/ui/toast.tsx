import { Button } from './button'
import { uiLocale, uiMessages } from './ui-text'

export type ToastTone = 'neutral' | 'danger'

export interface ToastItem {
  id: string
  label: string
  tone?: ToastTone
  onUndo?: () => void
}

export function ToastStack({
  items,
  onDismiss,
  rightOffset = 0,
}: {
  items: ToastItem[]
  onDismiss: (id: string) => void
  /** Optional right inset (e.g. open chat inspector width) so toasts stay centered over the active canvas. */
  rightOffset?: number
}) {
  const t = uiMessages[uiLocale()]
  if (items.length === 0) return null

  const visible = items.slice(-2)

  return (
    <div
      style={rightOffset > 0 ? { right: rightOffset } : undefined}
      className="pointer-events-none absolute inset-x-0 bottom-24 z-40 flex flex-col items-center gap-2"
    >
      {visible.map((item) => (
        <div
          key={item.id}
          role={item.tone === 'danger' ? 'alert' : 'status'}
          className="liquid-glass pointer-events-auto animate-fade-up flex h-8 items-center gap-2 px-3.5 rounded-full bg-[var(--sheet-bg)] text-[12px] font-medium text-[var(--text-primary)] select-none"
        >
          {item.tone === 'danger' && (
            <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-danger)]" />
          )}
          <span>{item.label}</span>
          {item.onUndo && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[12px] font-semibold text-[var(--accent-primary)]"
              onClick={() => {
                item.onUndo?.()
                onDismiss(item.id)
              }}
            >
              {t.undo}
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}
