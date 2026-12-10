import * as React from 'react'
import {
  Activity,
  AlertCircle,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  ExternalLink,
  FileText,
  List,
  Loader2,
  Maximize2,
  Sparkles,
  Target,
  X,
  XCircle,
} from 'lucide-react'
import type { RichCardAction, RichCardInput, RichCardRecord } from '@/lib/gateway'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { HtmlWidgetFrame } from '@/components/chat/HtmlWidgetFrame'
import { cn } from '@/lib/utils'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'

interface RichCardProps {
  card: RichCardRecord
  disabled?: boolean
  highlighted?: boolean
  onOpenTarget?: (target: string, title?: string) => void
  onSubmitAction?: (payload: {
    card_id: string
    action_id?: string
    label?: string
    values?: Record<string, unknown>
    summary?: string
  }) => Promise<{ ok: boolean; error?: string }>
}

function initialValuesOf(inputs?: RichCardInput[]): Record<string, string | string[]> {
  const map: Record<string, string | string[]> = {}
  for (const inp of inputs ?? []) {
    if (inp.default !== undefined) {
      map[inp.name] = inp.default
    } else if (inp.kind === 'multi_select') {
      map[inp.name] = []
    } else if (inp.kind === 'single_select' && inp.options?.[0]) {
      map[inp.name] = inp.options[0].value
    } else {
      map[inp.name] = ''
    }
  }
  return map
}

function basenameOf(pathStr: string): string {
  const clean = pathStr.replace(/\\/g, '/').replace(/\/+$/, '')
  return clean.split('/').pop() || pathStr
}

function CardKindIcon({ card }: { card: RichCardRecord }) {
  if (card.file) return <FileText className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
  if (card.steps?.length) return <Activity className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
  if (card.items?.length) return <List className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
  return <Sparkles className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
}

export function RichCard({
  card,
  disabled = false,
  highlighted = false,
  onOpenTarget,
  onSubmitAction,
}: RichCardProps) {
  const cw = chatMessages[chatLocale()]
  const [values, setValues] = React.useState<Record<string, string | string[]>>(() =>
    initialValuesOf(card.inputs),
  )
  const [submittingId, setSubmittingId] = React.useState<string | null>(null)
  const [errorText, setErrorText] = React.useState<string | null>(null)
  const [expandedHtml, setExpandedHtml] = React.useState(false)

  const settled = card.status === 'resolved' || card.status === 'cancelled' || card.status === 'expired'
  const isHtmlWidget = card.mode === 'html' && Boolean(card.html)
  const isGoalReceipt = card.card_id.startsWith('rcpt_goal_')
  const isScheduleReceipt = card.card_id.startsWith('rcpt_schedule_')

  if (isGoalReceipt || isScheduleReceipt) {
    const openAction = card.actions?.find((a) => a.kind === 'open' && a.target)
    const detail = card.summary && card.summary !== card.title ? card.summary : ''
    return (
      <button
        type="button"
        onClick={() => { if (openAction?.target) onOpenTarget?.(openAction.target, card.title) }}
        className={cn(
          'inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer',
          highlighted && 'ring-2 ring-[var(--accent-primary)]/40',
        )}
      >
        {isScheduleReceipt
          ? <CalendarClock className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
          : <Target className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />}
        <span className="font-medium truncate">{card.title}</span>
        {detail && <span className="text-[11px] text-[var(--text-muted)] truncate max-w-[220px]">{detail}</span>}
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
      </button>
    )
  }

  React.useEffect(() => {
    if (!expandedHtml) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setExpandedHtml(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expandedHtml])

  const handleAction = async (action: RichCardAction) => {
    if (action.kind === 'open') {
      const target = action.target || card.file?.path || ''
      if (target) onOpenTarget?.(target, card.title)
      return
    }
    if (disabled || settled || submittingId) return
    setSubmittingId(action.id)
    setErrorText(null)
    try {
      const mergedValues: Record<string, unknown> = {
        ...(card.inputs?.length ? values : {}),
        ...(action.payload ?? {}),
      }
      const res = await onSubmitAction?.({
        card_id: card.card_id,
        action_id: action.id,
        label: action.label,
        ...(Object.keys(mergedValues).length ? { values: mergedValues } : {}),
      })
      if (res && !res.ok) {
        setErrorText(res.error || cw.submitFailed)
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : cw.submitFailed)
    } finally {
      setSubmittingId(null)
    }
  }

  // Settled 5-state-machine collapsed view: keeps timeline compact & traceable.
  if (settled) {
    const label =
      card.resolved_summary
      || (card.status === 'cancelled' ? cw.cardCancelled : card.status === 'expired' ? cw.cardExpired : cw.cardHandled)
    return (
      <div
        className={cn(
          'w-full max-w-[560px] ticket-surface px-4 py-3 text-[13px]',
          highlighted && 'animate-card-pulse',
        )}
        data-card-id={card.card_id}
        data-card-status={card.status}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
            <span className="truncate font-medium text-[var(--text-primary)]">{card.title}</span>
          </div>
          <Badge tone="neutral" className="shrink-0">
            {card.status === 'cancelled' ? cw.cardCancelled : card.status === 'expired' ? cw.cardExpired : cw.cardCompleted}
          </Badge>
        </div>
        <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">{label}</p>
      </div>
    )
  }

  // When an action button already opens the card's single file, avoid rendering a duplicate nested file box.
  const hasFileOpenAction = Boolean(
    card.file && card.actions?.some((a) => a.kind === 'open' && (!a.target || a.target === card.file?.path)),
  )
  // Pure choice cards (submit-only actions, no text/select inputs) render as clean full-width option rows.
  const isPureChoiceCard = Boolean(
    !card.inputs?.length
    && !card.file
    && card.actions
    && card.actions.length >= 2
    && card.actions.every((a) => a.kind === 'submit'),
  )
  const fileLeafName = card.file ? basenameOf(card.file.path) : ''

  return (
    <div
      className={cn(
        'w-full max-w-[560px] ticket-surface px-4 py-3.5 flex flex-col gap-3 animate-fade-up',
        highlighted && 'animate-card-pulse',
      )}
      data-card-id={card.card_id}
      data-card-status={card.status}
    >
      {/* Header: title + compact metadata on one breathable block (no heavy divider) */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <CardKindIcon card={card} />
          <div className="truncate text-[13px] font-semibold leading-snug text-[var(--text-primary)]">
            {card.title}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {card.fields && card.fields.length === 1 && (
            <span className="text-[12px] text-[var(--text-muted)]">{card.fields[0].value}</span>
          )}
          {card.status === 'pending' && (
            <Badge tone="accent" className="shrink-0">
              {cw.cardPending}
            </Badge>
          )}
          {isHtmlWidget && (
            <button
              type="button"
              onClick={() => setExpandedHtml(true)}
              aria-label={cw.cardExpand}
              title={cw.cardExpand}
              className="h-7 w-7 rounded-[8px] inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer focus:outline-none"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Summary & optional Markdown */}
      {card.summary && (
        <p className="text-[13px] leading-[1.6] text-[var(--text-secondary)]">{card.summary}</p>
      )}

      {/* Track B: Sandboxed HTML Widget */}
      {isHtmlWidget && card.html && (
        <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-1.5 overflow-hidden">
          <HtmlWidgetFrame
            cardId={card.card_id}
            title={card.title}
            html={card.html}
            initialHeight={card.height}
            state={card.state}
            disabled={disabled || settled}
            onOpenTarget={onOpenTarget}
            onSubmitAction={onSubmitAction}
            onError={setErrorText}
          />
        </div>
      )}

      {card.fields && card.fields.length > 1 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
          {card.fields.map((f, idx) => (
            <div key={`${f.label}-${idx}`} className="flex items-center gap-1.5">
              <span className="text-[var(--text-muted)]">{f.label}</span>
              <span className="font-medium text-[var(--text-primary)]">{f.value}</span>
            </div>
          ))}
        </div>
      )}

      {card.markdown && (
        <div className="text-[13px] leading-[1.6] text-[var(--text-primary)]">
          <MarkdownText text={card.markdown} />
        </div>
      )}

      {/* List / Digest items */}
      {card.items && card.items.length > 0 && (
        <div className="flex flex-col divide-y divide-[var(--border-hairline)]">
          {card.items.map((item, idx) => (
            <div
              key={`${item.title}-${idx}`}
              className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-1">
                {item.url ? (
                  <button
                    type="button"
                    onClick={() => onOpenTarget?.(item.url!, item.title)}
                    className="inline-flex items-center gap-1 text-left text-[13px] font-medium text-[var(--text-primary)] hover:text-[var(--accent-primary)] transition-colors cursor-pointer"
                  >
                    <span>{item.title}</span>
                    <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                  </button>
                ) : (
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">{item.title}</div>
                )}
                {item.subtitle && (
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                    {item.subtitle}
                  </p>
                )}
              </div>
              {item.action && (
                <Button
                  size="sm"
                  variant={item.action.style === 'primary' ? 'primary' : 'secondary'}
                  disabled={disabled || Boolean(submittingId)}
                  onClick={() => void handleAction(item.action!)}
                >
                  {item.action.label}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Progress steps */}
      {card.steps && card.steps.length > 0 && (
        <div className="flex flex-col gap-2">
          {card.steps.map((step, idx) => (
            <div key={`${step.label}-${idx}`} className="flex items-start gap-2.5 text-[13px]">
              <div className="mt-0.5 shrink-0">
                {step.state === 'done' ? (
                  <CheckCircle2 className="h-4 w-4 text-[var(--status-success)]" />
                ) : step.state === 'running' ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--text-secondary)]" />
                ) : step.state === 'failed' ? (
                  <XCircle className="h-4 w-4 text-[var(--status-danger)]" />
                ) : (
                  <Circle className="h-4 w-4 text-[var(--text-muted)]" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    'font-medium',
                    step.state === 'pending' ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]',
                  )}
                >
                  {step.label}
                </div>
                {step.detail && (
                  <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">{step.detail}</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Standalone file link only when no footer action already opens it */}
      {card.file && !hasFileOpenAction && (
        <button
          type="button"
          onClick={() => onOpenTarget?.(card.file!.path, card.file!.name || card.title)}
          className="flex w-full items-center justify-between gap-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
        >
          <div className="flex min-w-0 items-center gap-2">
            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
            <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
              {fileLeafName}
            </span>
          </div>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        </button>
      )}

      {/* Lightweight form inputs */}
      {card.inputs && card.inputs.length > 0 && (
        <div className="flex flex-col gap-3">
          {card.inputs.map((inp) => {
            const current = values[inp.name]
            if (inp.kind === 'text') {
              return (
                <label key={inp.name} className="flex flex-col gap-1.5 text-[12px]">
                  <span className="font-medium text-[var(--text-secondary)]">{inp.label}</span>
                  <input
                    type="text"
                    value={typeof current === 'string' ? current : ''}
                    placeholder={inp.placeholder || cw.cardInputPlaceholder}
                    disabled={disabled || Boolean(submittingId)}
                    onChange={(e) => setValues((prev) => ({ ...prev, [inp.name]: e.target.value }))}
                    className="w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-pill)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </label>
              )
            }
            const isMulti = inp.kind === 'multi_select'
            const selectedSet = new Set(Array.isArray(current) ? current : current ? [current] : [])
            return (
              <div key={inp.name} className="flex flex-col gap-1.5">
                <span className="text-[12px] font-medium text-[var(--text-secondary)]">{inp.label}</span>
                <div className="flex flex-wrap gap-1.5">
                  {(inp.options ?? []).map((opt) => {
                    const active = selectedSet.has(opt.value)
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={disabled || Boolean(submittingId)}
                        onClick={() => {
                          setValues((prev) => {
                            if (!isMulti) return { ...prev, [inp.name]: opt.value }
                            const cur = Array.isArray(prev[inp.name]) ? (prev[inp.name] as string[]) : []
                            const next = cur.includes(opt.value)
                              ? cur.filter((v) => v !== opt.value)
                              : [...cur, opt.value]
                            return { ...prev, [inp.name]: next }
                          })
                        }}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-[9px] border px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer',
                          active
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {active && <Check className="h-3 w-3 text-[var(--accent-primary)]" />}
                        <span>{opt.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {errorText && (
        <div className="flex items-center gap-1.5 rounded-[9px] border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 px-3 py-2 text-[12px] text-[var(--status-danger)]">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{errorText}</span>
        </div>
      )}

      {/* Actions: full-width choice rows for pure decision cards; compact single footer row otherwise */}
      {card.actions && card.actions.length > 0 && (
        isPureChoiceCard ? (
          <div className="flex flex-col gap-2 pt-0.5">
            {card.actions.map((act) => (
              <button
                key={act.id}
                type="button"
                disabled={disabled || Boolean(submittingId)}
                onClick={() => void handleAction(act)}
                className={cn(
                  'w-full rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)]/50 px-3.5 py-2.5 text-left text-[13px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--accent-soft)]/40 disabled:opacity-50 cursor-pointer',
                  submittingId === act.id && 'border-[var(--accent-primary)] bg-[var(--accent-soft)]/50',
                )}
              >
                {submittingId === act.id ? cw.cardSubmitting : act.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 pt-0.5">
            <span className="min-w-0 truncate font-mono text-[11px] text-[var(--text-muted)]">
              {hasFileOpenAction ? fileLeafName : ''}
            </span>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {card.actions.map((act) => (
                <Button
                  key={act.id}
                  size="sm"
                  variant={
                    act.style === 'primary'
                      ? 'primary'
                      : act.style === 'danger'
                        ? 'destructive'
                        : 'secondary'
                  }
                  disabled={(act.kind !== 'open' && disabled) || Boolean(submittingId)}
                  onClick={() => void handleAction(act)}
                >
                  {submittingId === act.id ? cw.cardSubmitting : act.label}
                </Button>
              ))}
            </div>
          </div>
        )
      )}

      {expandedHtml && isHtmlWidget && card.html && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={card.title}
          onClick={() => setExpandedHtml(false)}
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-center justify-center p-6"
        >
          <div
            onClick={(ev) => ev.stopPropagation()}
            className="w-[92vw] max-w-[900px] h-[80vh] rounded-[16px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-[var(--shadow-float)] flex flex-col overflow-hidden"
          >
            <div className="h-12 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <CardKindIcon card={card} />
                <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">{card.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setExpandedHtml(false)}
                aria-label={cw.cardCollapse}
                className="h-7 w-7 rounded-[8px] inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer focus:outline-none"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 p-3">
              <HtmlWidgetFrame
                cardId={card.card_id}
                title={card.title}
                html={card.html}
                initialHeight={card.height}
                state={card.state}
                expanded
                disabled={disabled || settled}
                onOpenTarget={onOpenTarget}
                onSubmitAction={onSubmitAction}
                onError={setErrorText}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
