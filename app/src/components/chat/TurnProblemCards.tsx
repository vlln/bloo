import { Button } from '@/components/ui/button'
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
        <div key={key} role="alert" className="mt-4 mx-auto w-fit max-w-[85%] animate-fade-up">
          <div className="flex items-start gap-2 rounded-[12px] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2">
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-danger)]" />
            <div className="min-w-0 flex-1">
              <span className="block text-[11.5px] font-medium text-[var(--status-danger)]">
                {problemTitle(problem, words)}
              </span>
              {problem.source === 'worker' && problem.title && (
                <span className="block text-[11px] leading-snug text-[var(--text-muted)] break-words">{problem.title}</span>
              )}
              <span className="block text-[11px] leading-snug text-[var(--text-secondary)] break-words">
                {problem.message || problem.code || problem.kind}
              </span>
            </div>
            {onDismiss && (
              <Button size="sm" variant="ghost" onClick={() => onDismiss(key)}>{words.dismissProblem}</Button>
            )}
          </div>
        </div>
      ))}
    </>
  )
}
