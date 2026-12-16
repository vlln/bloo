import * as React from 'react'
import { createPortal } from 'react-dom'
import { ArrowSquareOut as ExternalLink, FileText, X } from '@phosphor-icons/react'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/overlay-scrollbar'
import { cn } from '@/lib/utils'

/**
 * Unified OS 26 Liquid Glass reading/inspection overlay (portal-mounted to document.body):
 * - `sm` (max-w-[460px] max-h-[80vh]): compact auto-height quick inspection
 * - `md` (max-w-[680px] h-[80vh]): full document reading (default)
 */
export function ReadingModal({
  title,
  subtitle,
  icon,
  size = 'md',
  loading,
  loadingText,
  error,
  errorAction,
  content,
  markdown = false,
  body,
  emptyText,
  actions,
  onClose,
}: {
  title: string
  subtitle?: string
  icon?: React.ReactNode
  size?: 'sm' | 'md'
  loading: boolean
  loadingText: string
  error?: string | null
  errorAction?: React.ReactNode
  content?: string
  markdown?: boolean
  /** Optional custom rich body (e.g. image/file renderer) replacing plain content rendering */
  body?: React.ReactNode
  emptyText?: string
  actions?: React.ReactNode
  onClose: () => void
}) {
  const backdropPressRef = React.useRef(false)
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const modal = (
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
      className="fixed inset-0 z-50 bg-[var(--sheet-backdrop)] backdrop-blur-[3px] flex items-center justify-center p-5 animate-backdrop-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'w-full liquid-glass-sheet flex flex-col overflow-hidden animate-sheet-in',
          size === 'sm' ? 'max-w-[460px] max-h-[80vh]' : 'max-w-[680px] h-[80vh]',
        )}
      >
        <div className="h-[52px] shrink-0 px-5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            {icon ?? <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />}
            {/* 截断纪律同 mention 候选行：标题 shrink-0 完整优先，副标题 min-w-0
                承担全部收缩。比例收缩（哪怕 1:100）在窄容器里照样压碎两字标题。 */}
            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate shrink-0">{title}</span>
            {subtitle && <span className="text-[11px] text-[var(--text-muted)] truncate min-w-0">{subtitle}</span>}
          </div>
          {actions && (
            <div className="flex items-center gap-1.5 shrink-0">
              {actions}
            </div>
          )}
        </div>

        <ScrollArea viewportClassName="p-5">
          {loading ? (
            <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">{loadingText}</div>
          ) : error ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
              {errorAction}
            </div>
          ) : body ? (
            body
          ) : content ? (
            markdown ? (
              <div className="text-[14px] leading-relaxed text-[var(--text-primary)]">
                <MarkdownText text={content} />
              </div>
            ) : (
              <pre className="text-[12px] leading-relaxed font-mono text-[var(--text-primary)] whitespace-pre-wrap break-words">{content}</pre>
            )
          ) : (
            <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">{emptyText}</div>
          )}
        </ScrollArea>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal
}

/** Shared frameless image lightbox used across Chat and Files previews. */
export function ImageLightbox({
  src,
  alt = '',
  closeLabel,
  openLabel,
  onOpenExternal,
  onClose,
}: {
  src?: string | null
  alt?: string
  closeLabel: string
  openLabel?: string
  onOpenExternal?: () => void
  onClose: () => void
}) {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const lightbox = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt || closeLabel}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6 animate-backdrop-in"
    >
      <div
        className="absolute top-4 right-4 flex items-center gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        {src && onOpenExternal && openLabel && (
          <Button
            variant="chrome"
            aria-label={openLabel}
            tooltip={openLabel}
            onClick={onOpenExternal}
          >
            <ExternalLink className="h-4 w-4" />
          </Button>
        )}
        <Button
          variant="chrome"
          aria-label={closeLabel}
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      {src && (
        <img
          src={src}
          alt={alt}
          onClick={(e) => e.stopPropagation()}
          className="max-h-[86vh] max-w-[90vw] rounded-[var(--radius-card)] shadow-2xl object-contain animate-sheet-in"
        />
      )}
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(lightbox, document.body) : lightbox
}
