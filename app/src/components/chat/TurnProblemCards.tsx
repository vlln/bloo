import { X } from '@phosphor-icons/react'
import { IconAction } from '@/components/ui/button'
import { chatLocale, chatMessages, type ChatLocale } from '@/components/chat/chat-text'
import type { TurnFact } from '@/lib/gateway'

function problemTitle(problem: TurnFact, words: (typeof chatMessages)[ChatLocale]): string {
  if (problem.source === 'channel') {
    const channel = problem.channel || ''
    return words.channelUndelivered(words.channelNames[channel] || channel)
  }
  if (problem.source === 'worker') return words.workerUnfinished
  return problem.kind === 'error' || problem.kind === 'rejected' ? words.replyFailed : words.turnEndedEarly
}

/**
 * Transient problems keyed by subject (HEAD, a Worker, a channel): DSH's verdicts and
 * delivery facts verbatim — a status, not a transcript line; shown until cleared.
 */
export function TurnProblemCards({ problems, onDismiss }: { problems: Record<string, TurnFact>; onDismiss?: (key: string) => void }) {
  const words = chatMessages[chatLocale()]
  return (
    <>
      {Object.entries(problems).map(([key, problem]) => (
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
              <span className="block text-[12px] leading-relaxed text-[var(--text-secondary)] break-words">
                {problem.message || problem.code || problem.kind}
              </span>
            </div>
            {onDismiss && (
              <IconAction size="sm" label={words.dismissProblem} onClick={() => onDismiss(key)}>
                <X className="h-3.5 w-3.5" />
              </IconAction>
            )}
          </div>
        </div>
      ))}
    </>
  )
}
