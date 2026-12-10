import * as React from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  AlertCircle,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  FileText,
  List,
  Loader2,
  Sparkles,
  Target,
  X,
  XCircle,
} from 'lucide-react'
import type { RichCardAction, RichCardInput, RichCardRecord } from '@/lib/gateway'
import { Button, IconAction } from '@/components/ui/button'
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

function extractSettledDetails(
  card: RichCardRecord,
  fallbackLabel: string,
): { summary: string; entries: Array<{ label: string; value: string }> } {
  const payload = card.resolved_payload as
    | { label?: string; values?: Record<string, unknown> }
    | undefined
  if (payload && typeof payload === 'object') {
    const label = typeof payload.label === 'string' ? payload.label.trim() : ''
    const inputByName = new Map((card.inputs ?? []).map((inp) => [inp.name, inp]))
    const rawValues = payload.values && typeof payload.values === 'object' ? payload.values : null
    const entries: Array<{ label: string; value: string }> = []
    if (rawValues && inputByName.size > 0) {
      for (const [k, v] of Object.entries(rawValues)) {
        if (!inputByName.has(k)) continue
        const inp = inputByName.get(k)
        const fieldLabel = inp?.label || k
        const optionLabelOf = (rawVal: unknown) => {
          const s = String(rawVal ?? '').trim()
          if (!s) return ''
          const match = inp?.options?.find((opt) => opt.value === s)
          return match?.label || s
        }
        const formatted = Array.isArray(v)
          ? v.map(optionLabelOf).filter(Boolean).join('、')
          : optionLabelOf(v)
        if (formatted) entries.push({ label: fieldLabel, value: formatted })
      }
    }
    if (entries.length > 0) {
      return {
        summary: entries.map((e) => e.value).join(' · '),
        entries,
      }
    }
    if (label) return { summary: label, entries: [] }
  }
  const raw = (card.resolved_summary || '').replace(/^[✓✔]\s*/, '').trim()
  return { summary: raw || fallbackLabel, entries: [] }
}

function CardKindIcon({ card, className = 'h-4 w-4 text-[var(--text-secondary)] shrink-0' }: { card: RichCardRecord; className?: string }) {
  if (card.file) return <FileText className={className} />
  if (card.steps?.length) return <Activity className={className} />
  if (card.items?.length) return <List className={className} />
  return <Sparkles className={className} />
}

function CardKindTile({ card }: { card: RichCardRecord }) {
  return (
    <span className="h-10 w-10 shrink-0 rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent-primary)] flex items-center justify-center">
      <CardKindIcon card={card} className="h-5 w-5 shrink-0" />
    </span>
  )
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
  const [formSheetOpen, setFormSheetOpen] = React.useState(false)
  const [settledExpanded, setSettledExpanded] = React.useState(false)
  const backdropPressRef = React.useRef(false)

  const settled = card.status === 'resolved' || card.status === 'cancelled' || card.status === 'expired'
  const isHtmlWidget = card.mode === 'html' && Boolean(card.html)
  const isGoalReceipt = card.card_id.startsWith('rcpt_goal_')
  const isScheduleReceipt = card.card_id.startsWith('rcpt_schedule_')

  React.useEffect(() => {
    if (!expandedHtml && !formSheetOpen) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setExpandedHtml(false)
        setFormSheetOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expandedHtml, formSheetOpen])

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
      } else {
        setFormSheetOpen(false)
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : cw.submitFailed)
    } finally {
      setSubmittingId(null)
    }
  }

  // Settled 5-state-machine Apple notification-style compact white card: 2-line summary + tap to disclose full choices.
  if (settled) {
    const fallback =
      card.status === 'cancelled'
        ? cw.cardCancelled
        : card.status === 'expired'
          ? cw.cardExpired
          : cw.cardHandled
    const { summary, entries } = extractSettledDetails(card, fallback)
    const canExpand = entries.length > 0 || Boolean(card.summary && card.summary !== summary)
    const headerContent = (
      <>
        <span className="h-9 w-9 shrink-0 rounded-[10px] bg-[var(--bg-pill)] text-[var(--text-secondary)] flex items-center justify-center">
          <CheckCircle2 className="h-[18px] w-[18px] shrink-0" />
        </span>
        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
          <span className="truncate text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]">
            {card.title}
          </span>
          {summary && (
            <span className="truncate text-[12px] leading-snug text-[var(--text-secondary)]">
              {summary}
            </span>
          )}
        </div>
        {canExpand && (
          <span className="h-7 w-7 shrink-0 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] transition-colors group-hover/card:bg-[var(--bg-pill)] group-hover/card:text-[var(--text-primary)]">
            <ChevronDown className={cn('h-4 w-4 transition-transform duration-150', settledExpanded && 'rotate-180')} />
          </span>
        )}
      </>
    )
    return (
      <div
        className={cn(
          'w-full max-w-[340px] ticket-surface overflow-hidden',
          highlighted && 'animate-card-pulse',
        )}
        data-card-id={card.card_id}
        data-card-status={card.status}
      >
        {canExpand ? (
          <button
            type="button"
            aria-expanded={settledExpanded}
            onClick={() => setSettledExpanded((prev) => !prev)}
            className="group/card w-full px-3.5 py-3 text-left flex items-center gap-3 transition-colors hover:bg-[var(--bg-surface-hover)]/45 cursor-pointer"
          >
            {headerContent}
          </button>
        ) : (
          <div className="w-full px-3.5 py-3 flex items-center gap-3">{headerContent}</div>
        )}
        {canExpand && (
          <div className="disclosure-grid" data-open={settledExpanded ? 'true' : 'false'}>
            <div className="overflow-hidden">
              <div className="ticket-divider px-3.5 py-2.5 flex flex-col gap-1.5 text-[12px]">
                {entries.length > 0 ? (
                  entries.map((entry, idx) => (
                    <div key={`${entry.label}-${idx}`} className="flex items-baseline justify-between gap-3">
                      <span className="shrink-0 text-[var(--text-muted)]">{entry.label}</span>
                      <span className="min-w-0 text-right text-[var(--text-primary)] break-words">{entry.value}</span>
                    </div>
                  ))
                ) : (
                  <>
                    {card.summary && <p className="text-[var(--text-secondary)] leading-relaxed">{card.summary}</p>}
                    {summary && <p className="font-medium text-[var(--text-primary)] leading-relaxed">{summary}</p>}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  // COMPAT: hide redundant legacy `view_in_files` action on historical artifact cards persisted
  // before v0.12.0 removed duplicate actions in `buildArtifactCard`. Remove at v1.0.0.
  const hasOpenArtifact = Boolean(card.actions?.some((a) => a.id === 'open_artifact'))
  const visibleActions = (card.actions ?? []).filter((a) => !(hasOpenArtifact && a.id === 'view_in_files'))
  // When an action button already opens the card's single file, avoid rendering a duplicate nested file box.
  const hasFileOpenAction = Boolean(
    card.file && visibleActions.some((a) => a.kind === 'open' && (!a.target || a.target === card.file?.path)),
  )
  const fileLeafName = card.file ? basenameOf(card.file.path) : ''
  const singleField = card.fields && card.fields.length === 1 ? card.fields[0] : null

  // Pattern 1: Apple Messages Rich Link / Deliverable card — whole card is the tap target, no bottom button.
  const isWholeCardOpenLink = Boolean(
    !isHtmlWidget
    && !card.inputs?.length
    && !card.steps?.length
    && !card.items?.length
    && !card.markdown
    && visibleActions.length === 1
    && visibleActions[0].kind === 'open',
  )
  if (isWholeCardOpenLink) {
    const primaryOpen = visibleActions[0]
    const subtitle = singleField?.value || card.summary || ''
    return (
      <button
        type="button"
        onClick={() => void handleAction(primaryOpen)}
        className={cn(
          'group/card w-full max-w-[340px] ticket-surface px-3.5 py-3 text-left flex items-center gap-3 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]/45 cursor-pointer animate-fade-up',
          highlighted && 'animate-card-pulse',
        )}
        data-card-id={card.card_id}
        data-card-status={card.status}
      >
        <CardKindTile card={card} />
        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
          <span className="truncate text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]">
            {card.title}
          </span>
          {subtitle && (
            <span className="truncate text-[12px] leading-snug text-[var(--text-secondary)]">
              {subtitle}
            </span>
          )}
        </div>
        <span className="h-7 w-7 shrink-0 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] transition-colors group-hover/card:bg-[var(--bg-pill)] group-hover/card:text-[var(--text-primary)]">
          <ChevronRight className="h-4 w-4 transition-transform duration-150 group-hover/card:translate-x-0.5" />
        </span>
      </button>
    )
  }

  // Reusable Things 3 open-paper Form renderer: quiet neutral section title + hairline + left-aligned controls + underline text input.
  const renderGroupedInputs = () => {
    if (!card.inputs?.length) return null
    return (
      <div className="flex flex-col gap-3.5">
        {card.inputs.map((inp) => {
          const current = values[inp.name]
          if (inp.kind === 'text') {
            return (
              <label key={inp.name} className="flex flex-col gap-1">
                <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  {inp.label}
                </span>
                <input
                  type="text"
                  value={typeof current === 'string' ? current : ''}
                  placeholder={inp.placeholder || cw.cardInputPlaceholder}
                  disabled={disabled || Boolean(submittingId)}
                  onChange={(e) => setValues((prev) => ({ ...prev, [inp.name]: e.target.value }))}
                  className="w-full bg-transparent border-0 border-b border-[var(--border-subtle)] rounded-none px-0.5 py-1.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </label>
            )
          }
          const isMulti = inp.kind === 'multi_select'
          const selectedSet = new Set(Array.isArray(current) ? current : current ? [current] : [])
          return (
            <div key={inp.name} className="flex flex-col">
              <span className="pb-1 border-b border-[var(--border-hairline)] text-[11.5px] font-semibold text-[var(--text-secondary)]">
                {inp.label}
              </span>
              <div className="pt-1 flex flex-col gap-0.5">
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
                        'w-[calc(100%+16px)] -mx-2 px-2 py-1.5 rounded-[8px] flex items-center gap-2.5 text-left text-[13px] transition-colors cursor-pointer hover:bg-[var(--bg-surface-hover)]',
                        active ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {isMulti ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'h-4 w-4 shrink-0 rounded-[4px] border inline-flex items-center justify-center transition-colors',
                            active
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                              : 'border-[var(--border-strong)] bg-[var(--bg-surface)]',
                          )}
                        >
                          {active && <Check className="h-3 w-3 stroke-[2.75]" />}
                        </span>
                      ) : (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'h-4 w-4 shrink-0 rounded-full border inline-flex items-center justify-center transition-colors',
                            active
                              ? 'border-[var(--accent-primary)] bg-[var(--bg-surface)]'
                              : 'border-[var(--border-strong)] bg-[var(--bg-surface)]',
                          )}
                        >
                          {active && <span className="h-2 w-2 rounded-full bg-[var(--accent-primary)]" />}
                        </span>
                      )}
                      <span className="min-w-0 truncate">{opt.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  // macOS / Things 3 action order: when there are 2 actions and one is primary, place secondary on the left and primary on the right.
  const orderedFooterActions =
    visibleActions.length === 2 && visibleActions[0].style === 'primary' && visibleActions[1].style !== 'primary'
      ? [visibleActions[1], visibleActions[0]]
      : visibleActions

  // Pattern 2: Only extra-long forms (4+ fields) offload to a Liquid Glass Sheet; 1-3 fields complete in-place like WWDC25 Interactive Snippets.
  const isSheetFormCard = Boolean(!isHtmlWidget && (card.inputs?.length ?? 0) >= 4)
  if (isSheetFormCard) {
    const fieldSummary = card.summary || (card.inputs ?? []).map((inp) => inp.label).join(' · ')
    return (
      <>
        <button
          type="button"
          onClick={() => setFormSheetOpen(true)}
          className={cn(
            'group/card w-full max-w-[340px] ticket-surface px-3.5 py-3 text-left flex items-center gap-3 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]/45 cursor-pointer animate-fade-up',
            highlighted && 'animate-card-pulse',
          )}
          data-card-id={card.card_id}
          data-card-status={card.status}
        >
          <CardKindTile card={card} />
          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
            <span className="truncate text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]">
              {card.title}
            </span>
            {fieldSummary && (
              <span className="truncate text-[12px] leading-snug text-[var(--text-secondary)]">
                {fieldSummary}
              </span>
            )}
          </div>
          <span className="h-7 w-7 shrink-0 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] transition-colors group-hover/card:bg-[var(--bg-pill)] group-hover/card:text-[var(--text-primary)]">
            <ChevronRight className="h-4 w-4 transition-transform duration-150 group-hover/card:translate-x-0.5" />
          </span>
        </button>

        {formSheetOpen && typeof document !== 'undefined' && createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={card.title}
            onMouseDown={(ev) => {
              backdropPressRef.current = ev.target === ev.currentTarget
            }}
            onClick={(ev) => {
              if (ev.target === ev.currentTarget && backdropPressRef.current) setFormSheetOpen(false)
              backdropPressRef.current = false
            }}
            className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-5 animate-backdrop-in"
          >
            <div
              onClick={(ev) => ev.stopPropagation()}
              className="w-full max-w-[420px] max-h-[82vh] rounded-[16px] liquid-glass-sheet flex flex-col overflow-hidden animate-sheet-in"
            >
              <div className="h-[52px] px-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
                <div className="flex min-w-0 items-center gap-2">
                  <CardKindIcon card={card} />
                  <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">{card.title}</span>
                </div>
                <IconAction size="md" label={cw.cardCollapse} onClick={() => setFormSheetOpen(false)}>
                  <X className="h-4 w-4" />
                </IconAction>
              </div>
              <div className="scroll-hover flex-1 min-h-0 overflow-y-auto px-4 py-4 flex flex-col gap-3.5">
                {card.summary && (
                  <p className="text-[12.5px] leading-[1.6] text-[var(--text-secondary)]">{card.summary}</p>
                )}
                {card.markdown && (
                  <div className="text-[13px] leading-[1.6] text-[var(--text-primary)]">
                    <MarkdownText text={card.markdown} />
                  </div>
                )}
                {renderGroupedInputs()}
                {errorText && (
                  <div className="flex items-center gap-1.5 rounded-[8px] border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 px-3 py-2 text-[12px] text-[var(--status-danger)]">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{errorText}</span>
                  </div>
                )}
              </div>
              {orderedFooterActions.length > 0 && (
                <div
                  className={cn(
                    'px-4 py-3 border-t border-[var(--border-hairline)] shrink-0',
                    orderedFooterActions.length === 2 ? 'grid grid-cols-2 gap-2' : 'flex flex-col gap-2',
                  )}
                >
                  {orderedFooterActions.map((act) => (
                    <Button
                      key={act.id}
                      size="sm"
                      variant={
                        act.style === 'primary'
                          ? 'solid'
                          : act.style === 'danger'
                            ? 'destructive'
                            : 'secondary'
                      }
                      className="w-full h-9 rounded-full"
                      disabled={(act.kind !== 'open' && disabled) || Boolean(submittingId)}
                      onClick={() => void handleAction(act)}
                    >
                      {submittingId === act.id ? cw.cardSubmitting : act.label}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
      </>
    )
  }

  // Pattern 3: Siri / WWDC25 Interactive Snippet (unified 40×40 tile + 2-line header + inline body/controls) & HTML Widget (~460px canvas).
  const headerSubtitle = singleField?.value || card.summary || ''
  const hasStructuredBody = Boolean(
    (card.fields && card.fields.length > 1)
    || card.markdown
    || (card.items && card.items.length > 0)
    || (card.steps && card.steps.length > 0)
    || (card.file && !hasFileOpenAction)
    || (card.inputs && card.inputs.length > 0)
    || errorText,
  )
  const hasFooter = visibleActions.length > 0

  return (
    <div
      className={cn(
        'w-full ticket-surface overflow-hidden animate-fade-up',
        isHtmlWidget ? 'max-w-[460px]' : 'max-w-[360px]',
        highlighted && 'animate-card-pulse',
      )}
      data-card-id={card.card_id}
      data-card-status={card.status}
    >
      {/* Unified WWDC25 Snippet header: 40×40 tinted icon tile + strict 2-line title/subtitle; whole header clickable for HTML expand */}
      {isHtmlWidget ? (
        <button
          type="button"
          onClick={() => setExpandedHtml(true)}
          aria-label={cw.cardExpand}
          title={cw.cardExpand}
          className="group/card w-full flex items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-[var(--bg-surface-hover)]/45 cursor-pointer"
        >
          <CardKindTile card={card} />
          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
            <div className="truncate text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]">
              {card.title}
            </div>
            {headerSubtitle && (
              <div className="truncate text-[12px] leading-snug text-[var(--text-secondary)]">
                {headerSubtitle}
              </div>
            )}
          </div>
          <span className="h-7 w-7 shrink-0 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] transition-colors group-hover/card:bg-[var(--bg-pill)] group-hover/card:text-[var(--text-primary)]">
            <ChevronRight className="h-4 w-4 transition-transform duration-150 group-hover/card:translate-x-0.5" />
          </span>
        </button>
      ) : (
        <div className="flex items-center gap-3 px-3.5 py-3">
          <CardKindTile card={card} />
          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
            <div className="truncate text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]">
              {card.title}
            </div>
            {headerSubtitle && (
              <div className="truncate text-[12px] leading-snug text-[var(--text-secondary)]">
                {headerSubtitle}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Structured body */}
      {hasStructuredBody && (
        <div className={cn('px-3.5 flex flex-col gap-3', hasFooter ? 'pb-2.5' : 'pb-3.5')}>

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
              className="flex w-full items-center justify-between gap-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              <div className="flex min-w-0 items-center gap-2">
                <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                  {fileLeafName}
                </span>
              </div>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            </button>
          )}

          {/* Inline Things 3 open-paper Form */}
          {renderGroupedInputs()}

          {errorText && (
            <div className="flex items-center gap-1.5 rounded-[8px] border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 px-3 py-2 text-[12px] text-[var(--status-danger)]">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{errorText}</span>
            </div>
          )}
        </div>
      )}

      {/* Track B: Sandboxed HTML Widget mounted directly on the ticket canvas (no nested border box) */}
      {isHtmlWidget && card.html && (
        <div className="ticket-divider px-4 py-3 overflow-hidden">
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

      {/* Snippet footer: 1 action full-width, 2 actions side-by-side (secondary left, solid primary right) */}
      {hasFooter && (
        <div
          className={cn(
            'px-3.5 pb-3.5 pt-1',
            orderedFooterActions.length === 2 ? 'grid grid-cols-2 gap-2' : 'flex flex-col gap-1.5',
          )}
        >
          {orderedFooterActions.map((act) => (
            <Button
              key={act.id}
              size="sm"
              variant={
                act.style === 'primary'
                  ? 'solid'
                  : act.style === 'danger'
                    ? 'destructive'
                    : 'secondary'
              }
              className="w-full h-9 rounded-full"
              disabled={(act.kind !== 'open' && disabled) || Boolean(submittingId)}
              onClick={() => void handleAction(act)}
            >
              {submittingId === act.id ? cw.cardSubmitting : act.label}
            </Button>
          ))}
        </div>
      )}

      {expandedHtml && isHtmlWidget && card.html && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={card.title}
          onMouseDown={(ev) => {
            backdropPressRef.current = ev.target === ev.currentTarget
          }}
          onClick={(ev) => {
            if (ev.target === ev.currentTarget && backdropPressRef.current) setExpandedHtml(false)
            backdropPressRef.current = false
          }}
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-6 animate-backdrop-in"
        >
          <div
            onClick={(ev) => ev.stopPropagation()}
            className="w-[92vw] max-w-[900px] h-[80vh] rounded-[16px] liquid-glass-sheet flex flex-col overflow-hidden animate-sheet-in"
          >
            <div className="h-[52px] px-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <CardKindIcon card={card} />
                <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">{card.title}</span>
              </div>
              <IconAction size="md" label={cw.cardCollapse} onClick={() => setExpandedHtml(false)}>
                <X className="h-4 w-4" />
              </IconAction>
            </div>
            <div className="flex-1 min-h-0 p-4">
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
        </div>,
        document.body,
      )}
    </div>
  )
}
