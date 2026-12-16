import * as React from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight as ExternalLink, FileText, X } from '@phosphor-icons/react'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { Button } from '@/components/ui/button'
import { FadeImage } from '@/components/ui/fade-image'
import { ScrollArea } from '@/components/ui/overlay-scrollbar'
import { Sheet, type SheetSize } from '@/components/ui/sheet'

/**
 * Unified OS 26 Liquid Glass reading/inspection overlay built on `<Sheet>`.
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
  size?: Extract<SheetSize, 'sm' | 'md'>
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
  return (
    <Sheet
      title={title}
      subtitle={subtitle}
      icon={icon ?? <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />}
      size={size}
      actions={actions}
      onClose={onClose}
    >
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
    </Sheet>
  )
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
        <FadeImage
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
