import { Button } from './button'
import { uiLocale, uiMessages } from './ui-text'

export interface ToastItem {
  id: string
  label: string
  onUndo?: () => void
}

export function ToastStack({
  items,
  onDismiss,
}: {
  items: ToastItem[]
  onDismiss: (id: string) => void
}) {
  const t = uiMessages[uiLocale()]
  if (items.length === 0) return null

  const visible = items.slice(-2)

  return (
    <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-40 flex flex-col items-center gap-2 pointer-events-none">
      {visible.map((item) => (
        <div
          key={item.id}
          className="liquid-glass-menu pointer-events-auto animate-fade-up flex items-center gap-3 px-3.5 py-1.5 rounded-full text-[12px] text-[var(--text-primary)]"
        >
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
