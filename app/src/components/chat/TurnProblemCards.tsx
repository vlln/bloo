import * as React from 'react'
import { CaretRight as ChevronRight, X } from '@phosphor-icons/react'
import { IconAction } from '@/components/ui/button'
import { chatLocale, chatMessages, type ChatLocale } from '@/components/chat/chat-text'
import { cn } from '@/lib/utils'
import type { TurnFact } from '@/lib/gateway'

function problemTitle(problem: TurnFact, words: (typeof chatMessages)[ChatLocale]): string {
  if (problem.source === 'channel') {
    const channel = problem.channel || ''
    return words.channelUndelivered(words.channelNames[channel] || channel)
  }
  if (problem.source === 'worker') return words.workerUnfinished
  return problem.kind === 'error' || problem.kind === 'rejected' ? words.replyFailed : words.turnEndedEarly
}

/** Translate technical backend errors into a plain one-sentence explanation; raw details stay collapsed. */
function explainTurnProblem(problem: TurnFact, words: (typeof chatMessages)[ChatLocale]): string | null {
  const raw = `${problem.code ?? ''} ${problem.message ?? ''} ${problem.kind ?? ''}`.toLowerCase()
  if (/no credential|api.?key|unauthorized|401|missing_credential|tenant token|auth/.test(raw)) {
    return words.problemAuthHint
  }
  if (/rate.?limit|429|quota|insufficient|balance/.test(raw)) {
    return words.problemQuotaHint
  }
  if (/timeout|timed out|econnrefused|unreachable|fetch failed|502|503|network/.test(raw)) {
    return words.problemNetworkHint
  }
  if (/max.?tokens|context.?length|too long/.test(raw)) {
    return words.problemLengthHint
  }
  return null
}

/**
 * Transient problems keyed by subject (HEAD, a Worker, a channel):
 * plain-language explanation upfront + collapsible technical details for debugging.
 */
export function TurnProblemCards({ problems, onDismiss }: { problems: Record<string, TurnFact>; onDismiss?: (key: string) => void }) {
  const words = chatMessages[chatLocale()]
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({})

  return (
    <>
      {Object.entries(problems).map(([key, problem]) => {
        const rawDetail = problem.message || problem.code || problem.kind
        const explanation = explainTurnProblem(problem, words)
        const isOpen = Boolean(expanded[key])
        return (
          <div key={key} role="alert" className="mt-4 mx-auto w-full max-w-[520px] animate-fade-up">
            <div className="ticket-surface flex items-start gap-3 px-4 py-3">
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[var(--status-danger)]" />
              <div className="min-w-0 flex-1 space-y-1">
                <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                  {problemTitle(problem, words)}
                </span>
                {problem.source === 'worker' && problem.title && (
                  <span className="block text-[12px] leading-snug text-[var(--text-muted)] break-words">{problem.title}</span>
                )}
                {explanation ? (
                  <>
                    <span className="block text-[12px] leading-relaxed text-[var(--text-secondary)] break-words">
                      {explanation}
                    </span>
                    {rawDetail && (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => setExpanded((cur) => ({ ...cur, [key]: !cur[key] }))}
                          aria-expanded={isOpen}
                          className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <ChevronRight
                            aria-hidden="true"
                            className={cn('h-3 w-3 transition-transform duration-150', isOpen && 'rotate-90')}
                          />
                          <span>{words.problemDetail}</span>
                        </button>
                        <div className="disclosure-grid" data-open={isOpen}>
                          <div className="disclosure-inner">
                            <pre className="mt-1.5 rounded-[8px] bg-[var(--bg-panel)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-muted)] whitespace-pre-wrap break-words">
                              {rawDetail}
                            </pre>
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <span className="block text-[12px] leading-relaxed text-[var(--text-secondary)] break-words">
                    {rawDetail}
                  </span>
                )}
              </div>
              {onDismiss && (
                <IconAction size="sm" label={words.dismissProblem} onClick={() => onDismiss(key)}>
                  <X className="h-3.5 w-3.5" />
                </IconAction>
              )}
            </div>
          </div>
        )
      })}
    </>
  )
}
