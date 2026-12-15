import * as React from 'react'
import { createPortal } from 'react-dom'
import { ArrowSquareOut, CaretRight, Check, Copy, DownloadSimple, X } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import {
  fetchFeedbackBundle,
  type FeedbackBundleResponse,
  type FeedbackTier,
} from '@/lib/feedback-api'
import { openExternalTarget } from '@/lib/gateway'
import { feedbackLocale, feedbackMessages } from './feedback-text'

export interface FeedbackModalProps {
  open: boolean
  route?: string
  errorCode?: string
  anchorMsgId?: string
  onClose: () => void
  onToast?: (label: string) => void
}

export function FeedbackModal({
  open,
  route,
  errorCode,
  anchorMsgId,
  onClose,
  onToast,
}: FeedbackModalProps) {
  const t = feedbackMessages[feedbackLocale()]
  const [tier, setTier] = React.useState<FeedbackTier>(1)
  const [userNote, setUserNote] = React.useState('')
  const [loading, setLoading] = React.useState(false)
  const [result, setResult] = React.useState<FeedbackBundleResponse | null>(null)
  const [draftMarkdown, setDraftMarkdown] = React.useState('')
  const [previewOpen, setPreviewOpen] = React.useState(false)
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  React.useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true)
    const timer = window.setTimeout(() => {
      void fetchFeedbackBundle(
        {
          tier,
          turns: 12,
          anchorMsgId,
          route,
          errorCode,
          userNote: userNote.trim() || undefined,
        },
        controller.signal,
      )
        .then((res) => {
          if (controller.signal.aborted) return
          setResult(res)
          setDraftMarkdown(res.markdown)
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, 150)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [open, tier, route, errorCode, anchorMsgId, userNote])

  if (!open || typeof document === 'undefined') return null

  const tierHint = tier === 0 ? t.tier0Hint : tier === 2 ? t.tier2Hint : t.tier1Hint

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(draftMarkdown)
      setCopied(true)
      onToast?.(t.copied)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard permission errors.
    }
  }

  const handleExportJson = () => {
    if (!result?.bundle) return
    const payload = { ...result.bundle, editedMarkdown: draftMarkdown }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `bloo-feedback-t${tier}-${Date.now()}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  const handleOpenIssue = () => {
    if (!result?.issueUrl) return
    const sep = result.issueUrl.includes('?') ? '&' : '?'
    const bodyParam = encodeURIComponent(draftMarkdown.slice(0, 4000))
    void openExternalTarget(`${result.issueUrl}${sep}body=${bodyParam}`)
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--sheet-backdrop)] p-4 animate-backdrop-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t.title}
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass-sheet flex w-full max-w-[520px] max-h-[82vh] flex-col overflow-hidden rounded-[20px] animate-sheet-in"
      >
        <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-5">
          <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">{t.title}</h2>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t.close}
            tooltip={t.close}
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-none space-y-4 px-5 py-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">{t.tierLabel}</span>
              <SegmentedControl
                aria-label={t.tierLabel}
                value={String(tier)}
                options={[
                  { value: '0', label: t.tier0 },
                  { value: '1', label: t.tier1 },
                  { value: '2', label: t.tier2 },
                ]}
                onValueChange={(next) => setTier(Number(next) as FeedbackTier)}
              />
            </div>
            <p className="text-[12px] text-[var(--text-muted)]">{tierHint}</p>
            {result?.offlineFallback && (
              <p className="text-[12px] text-[var(--status-warning)]">{t.offlineNotice}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="feedback-note" className="block text-[12.5px] font-medium text-[var(--text-secondary)]">
              {t.noteLabel}
            </label>
            <textarea
              id="feedback-note"
              rows={2}
              value={userNote}
              onChange={(e) => setUserNote(e.target.value)}
              placeholder={t.notePlaceholder}
              className="w-full resize-none rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-primary)]"
            />
          </div>

          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => setPreviewOpen((v) => !v)}
              aria-expanded={previewOpen}
              className="flex w-full items-center justify-between rounded-[10px] px-1 py-1 text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <CaretRight className={`h-3.5 w-3.5 transition-transform duration-150 ${previewOpen ? 'rotate-90' : ''}`} />
                <span>{t.previewLabel}</span>
              </span>
              {loading && (
                <span role="status" className="text-[11.5px] text-[var(--text-muted)]">{t.loading}</span>
              )}
            </button>
            {previewOpen && (
              <textarea
                id="feedback-preview"
                rows={9}
                value={draftMarkdown}
                onChange={(e) => setDraftMarkdown(e.target.value)}
                spellCheck={false}
                className="w-full scroll-hover rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--text-body)] outline-none focus:border-[var(--accent-primary)] animate-fade-up"
              />
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-hairline)] px-5 py-3">
          <Button size="sm" variant="secondary" onClick={handleExportJson} disabled={!result?.bundle}>
            <DownloadSimple className="h-3.5 w-3.5" />
            {t.exportJson}
          </Button>
          {result?.issueUrl && (
            <Button size="sm" variant="secondary" onClick={handleOpenIssue} disabled={!draftMarkdown}>
              <ArrowSquareOut className="h-3.5 w-3.5" />
              {t.openIssue}
            </Button>
          )}
          <Button size="sm" variant="solid" onClick={() => void handleCopy()} disabled={!draftMarkdown}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? t.copied : t.copyMarkdown}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
