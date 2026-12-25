import * as React from 'react'
import {
  CaretRight as ChevronRight,
  StopCircle as CircleStop,
  Eraser,
  Key as KeyRound,
  SpinnerGap as LoaderCircle,
  Notebook as NotebookPen,
  PaperPlaneRight as Send,
  ShieldWarning as ShieldAlert,
  ArrowUUpLeft as Undo2,
} from '@phosphor-icons/react'
import type { ConfirmationCard } from '@/lib/gateway'
import { StatusDot } from '@/components/ui/status-dot'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { isOpenConfirmation, type ConfirmationState } from './confirmation-flow'
import { confirmationMessages, describeConfirmation, type ConfirmationKind } from './confirmation-text'

const KIND_ICON: Record<ConfirmationKind, React.ComponentType<{ className?: string }>> = {
  capability: KeyRound,
  work_stop: CircleStop,
  send_message: Send,
  promise_withdraw: Undo2,
  memory_revoke: Eraser,
  memory: NotebookPen,
  generic: ShieldAlert,
}

const RISK_TONE = { low: 'success', medium: 'warning', high: 'danger' } as const
const RISK_TEXT = {
  low: 'text-[var(--status-success)] font-medium',
  medium: 'text-[var(--status-warning)] font-medium',
  high: 'text-[var(--status-danger)] font-medium',
} as const

export function HostConfirmationCard({ state, assistant, at, disabled, highlighted, embedded, onDecide }: {
  state: ConfirmationState<ConfirmationCard>
  /** Persona name used in the request sentence. */
  assistant?: string
  /** Formatted time the card arrived. */
  at?: string
  disabled?: boolean
  highlighted?: boolean
  /** Inside a merged message container: the container owns the glass frame and radius. */
  embedded?: boolean
  onDecide: (approve: boolean) => void
}) {
  const lang = typeof document !== 'undefined' && document.documentElement.lang
    ? document.documentElement.lang
    : typeof navigator !== 'undefined'
      ? navigator.language
      : 'zh'
  const locale = lang.toLowerCase().startsWith('en') ? 'en' : 'zh'
  const messages = confirmationMessages[locale]
  const { card, status, error } = state
  const info = describeConfirmation(card, locale, assistant)
  const Icon = KIND_ICON[info.kind]
  const open = isOpenConfirmation(state)
  const submitting = status === 'approving' || status === 'rejecting'
  const decided = status === 'approved' ? { label: messages['confirmation.approved'], tone: 'success' as const }
    : status === 'rejected' ? { label: messages['confirmation.rejected'], tone: 'neutral' as const }
      : status === 'gone' ? { label: messages['confirmation.gone'], tone: 'neutral' as const } : null
  const rows: Array<[string, React.ReactNode, boolean?]> = [
    [messages['confirmation.field.allows'], info.allows],
    [messages['confirmation.field.risk'], <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <StatusDot tone={RISK_TONE[info.risk.level]} className={RISK_TEXT[info.risk.level]}>{info.risk.label}</StatusDot>{info.risk.text}
    </span>],
    [messages['confirmation.field.scope'], info.scope],
    [messages['confirmation.field.expiry'], info.expiry],
    ...info.facts.map(([label, value]) => [label, value, true] as [string, React.ReactNode, boolean]),
  ]

  return (
    <article
      aria-label={`${info.title}${decided ? `（${decided.label}）` : ''}`}
      data-confirmation-status={status}
      className={cn(
        'w-full overflow-hidden',
        embedded ? '' : 'max-w-[540px] ticket-surface',
        'transition-[border-color,box-shadow] duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
        open && !embedded && 'border-[var(--border-ticket)]',
        highlighted && !embedded && 'animate-card-pulse',
      )}
    >
      <header className="flex items-center gap-2.5 px-4 pt-3.5">
        <span className={cn(
          'h-8 w-8 shrink-0 rounded-[8px] flex items-center justify-center border border-[var(--border-hairline)]',
          open ? 'bg-[var(--bg-pill)] text-[var(--text-body)]' : 'bg-[var(--bg-pill)] text-[var(--text-secondary)]',
        )}>
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold leading-tight text-[var(--text-primary)]">{info.title}</h3>
          {at && <p className="mt-0.5 text-[11px] tabular-nums text-[var(--text-muted)]">{at}</p>}
        </div>
        {decided
          ? <StatusDot tone={decided.tone}>{decided.label}</StatusDot>
          : <StatusDot tone="warning">{messages['confirmation.badge']}</StatusDot>}
      </header>

      <div className="px-4 pt-3 pb-3.5 space-y-3">
        <p className="text-[13px] leading-[1.6] text-[var(--text-body)] break-words">{info.request}</p>
        {info.quote && (
          <blockquote className="rounded-[8px] border border-dashed border-[var(--border-ticket)] bg-[var(--bg-pill)] px-3 py-2 text-[12px] leading-[1.6] text-[var(--text-body)] whitespace-pre-wrap break-words">
            {info.quote}
          </blockquote>
        )}
        <dl className={cn('grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-[12px] leading-[1.55]', !open && 'opacity-80')}>
          {rows.map(([label, value, mono]) => (
            <div key={label} className="contents">
              <dt className="whitespace-nowrap text-[var(--text-secondary)]">{label}</dt>
              <dd className={cn('min-w-0 break-words text-[var(--text-body)]', mono && 'font-mono text-[12px]')}>{value}</dd>
            </div>
          ))}
        </dl>
        <details className="group/raw text-[12px] text-[var(--text-secondary)]">
          <summary className="inline-flex cursor-pointer list-none select-none items-center gap-1 rounded-full px-2 py-0.5 -ml-2 [&::-webkit-details-marker]:hidden hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
            <ChevronRight aria-hidden="true" className="h-3 w-3 transition-transform group-open/raw:rotate-90" />
            {messages['confirmation.details']}
          </summary>
          <pre className="scroll-none mt-1.5 max-h-36 overflow-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-3 py-2 font-mono text-[11px] leading-[1.5] whitespace-pre-wrap break-all">{card.detail}</pre>
        </details>
      </div>

      <footer className="ticket-divider px-4 py-2.5 bg-[var(--bg-pill)]/40">
        {open ? (
          <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
            <p role={error ? 'alert' : undefined} className={cn('mr-auto min-w-0 text-[11.5px] leading-snug',
              error ? 'text-[var(--status-danger)]' : 'text-[var(--text-secondary)]')}>
              {error ? `${messages['confirmation.retry']}：${error}` : submitting ? messages['confirmation.submitting'] : messages['confirmation.timeout']}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="secondary" className="min-w-[72px]" disabled={disabled || submitting} onClick={() => onDecide(false)}>
                {status === 'rejecting' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                {messages['confirmation.reject']}
              </Button>
              <Button variant="primary" className="min-w-[72px]" disabled={disabled || submitting} onClick={() => onDecide(true)}>
                {status === 'approving' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                {messages['confirmation.approve']}
              </Button>
            </div>
          </div>
        ) : decided && (
          <p role="status" className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
            <StatusDot tone={decided.tone} />
            <span>
              {decided.label}
              {state.decidedAt && <span className="ml-2 tabular-nums">{new Date(state.decidedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
              {status === 'gone' && <span className="ml-2">{messages['confirmation.goneHint']}</span>}
            </span>
          </p>
        )}
      </footer>
    </article>
  )
}
