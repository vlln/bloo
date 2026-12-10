import * as React from 'react'
import { FileText, X } from 'lucide-react'
import { IconAction } from '@/components/ui/button'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { uiLocale, uiMessages } from './ui-text'

/** The single read-only document overlay (680px): deliverables, skills. Callers own loading and actions. */
export function ReadingModal({
  title,
  subtitle,
  icon,
  loading,
  loadingText,
  error,
  errorAction,
  content,
  markdown,
  emptyText,
  actions,
  onClose,
}: {
  title: string
  subtitle?: string
  icon?: React.ReactNode
  loading: boolean
  loadingText: string
  error?: string | null
  errorAction?: React.ReactNode
  content: string
  markdown: boolean
  emptyText: string
  actions?: React.ReactNode
  onClose: () => void
}) {
  const t = uiMessages[uiLocale()]
  const backdropPressRef = React.useRef(false)
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      // Backdrop dismissal requires the press to both start and end on the backdrop —
      // a text-selection drag escaping the frame is not a close request.
      onMouseDown={(e) => {
        backdropPressRef.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropPressRef.current) onClose()
        backdropPressRef.current = false
      }}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-5 animate-backdrop-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[680px] max-h-[80vh] glass-elevated rounded-[14px] flex flex-col overflow-hidden animate-sheet-in"
      >
        <div className="h-12 shrink-0 px-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            {icon ?? <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />}
            {/* 截断纪律同 mention 候选行：标题 shrink-0 完整优先，副标题 min-w-0
                承担全部收缩。比例收缩（哪怕 1:100）在窄容器里照样压碎两字标题。 */}
            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate shrink-0">{title}</span>
            {subtitle && <span className="text-[11px] text-[var(--text-muted)] truncate min-w-0">· {subtitle}</span>}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {actions}
            <IconAction size="md" label={t.close} onClick={onClose}>
              <X className="h-4 w-4" />
            </IconAction>
          </div>
        </div>

        <div className="scroll-hover flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{loadingText}</div>
          ) : error ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
              {errorAction}
            </div>
          ) : content ? (
            markdown ? (
              <div className="text-[14px] leading-relaxed text-[var(--text-primary)]">
                <MarkdownText text={content} />
              </div>
            ) : (
              <pre className="text-[12.5px] leading-relaxed font-mono text-[var(--text-primary)] whitespace-pre-wrap break-words">{content}</pre>
            )
          ) : (
            <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">{emptyText}</div>
          )}
        </div>
      </div>
    </div>
  )
}
