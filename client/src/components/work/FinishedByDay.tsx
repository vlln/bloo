import * as React from 'react'
import { ChevronDown } from 'lucide-react'
import type { TaskSummary } from '@/lib/gateway'
import { cn } from '@/lib/utils'
import { finishedLocale, finishedMessages, groupFinished, type FinishedDay, type FinishedLocale } from './finished-text'

interface FinishedByDayProps {
  tasks: TaskSummary[]
  /** The task's full card, shown under its line when he opens it. */
  renderCard: (task: TaskSummary) => React.ReactNode
  locale?: FinishedLocale
  now?: Date
  /** For the first paint in tests: which line is open, and whether the older days are. */
  initialOpen?: string
  initialEarlier?: boolean
}

/** What she finished, by day: today and yesterday in sight, older days one click away. */
export function FinishedByDay({ tasks, renderCard, locale = finishedLocale(), now, initialOpen, initialEarlier = false }: FinishedByDayProps) {
  const [openId, setOpenId] = React.useState<string | null>(initialOpen ?? null)
  const [showEarlier, setShowEarlier] = React.useState(initialEarlier)
  const text = finishedMessages[locale]
  const view = groupFinished(tasks, now, locale)
  if (!view.total) return null
  const earlierCount = view.earlier.reduce((sum, day) => sum + day.items.length, 0)

  const day = (group: FinishedDay) => (
    <div key={group.key} data-day={group.key}>
      <h3 className="px-1 flex items-baseline gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
        <span>{group.label}</span>
        {group.items.length > 0 && <span className="font-normal text-[var(--text-muted)]">{text.count(group.items.length)}</span>}
      </h3>
      {group.items.length === 0 ? (
        <p className="mt-1 px-1 text-[12px] text-[var(--text-muted)]">{text.nothingToday}</p>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {group.items.map((item) => {
            const open = openId === item.id
            return (
              <li key={item.id} data-finished-item={item.id} className="min-w-0">
                <button
                  type="button"
                  aria-expanded={open}
                  title={open ? text.close : text.open}
                  onClick={() => setOpenId(open ? null : item.id)}
                  className={cn('w-full min-w-0 flex items-start gap-2 rounded-[10px] px-1.5 py-1.5 text-left cursor-pointer transition-colors',
                    open ? 'bg-[var(--bg-pill)]' : 'hover:bg-[var(--bg-pill)]/75')}
                >
                  <time dateTime={new Date(item.at).toISOString()}
                    className="shrink-0 pt-px text-[11px] tabular-nums text-[var(--text-muted)]">{item.time}</time>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] leading-snug text-[var(--text-primary)] line-clamp-2 break-words">{item.text}</span>
                    {item.title && (
                      <span className="mt-0.5 block text-[11px] text-[var(--text-secondary)] truncate">{item.title}</span>
                    )}
                  </span>
                  <ChevronDown className={cn('h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--text-muted)] transition-transform', open && 'rotate-180')} />
                </button>
                {open && <div className="mt-1 mb-1.5">{renderCard(item.task)}</div>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )

  return (
    <section data-finished className="pt-1 space-y-2.5 min-w-0">
      <h2 className="px-1 flex items-baseline gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
        {text.heading}
        <span className="text-[11px] font-normal text-[var(--text-secondary)]">{text.count(view.total)}</span>
      </h2>
      {view.recent.map(day)}
      {earlierCount > 0 && (
        <button
          type="button"
          data-finished-earlier
          aria-expanded={showEarlier}
          onClick={() => setShowEarlier(!showEarlier)}
          className="px-2 py-0.5 rounded-full text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          {showEarlier ? text.hideEarlier : text.earlier(earlierCount)}
        </button>
      )}
      {showEarlier && view.earlier.map(day)}
    </section>
  )
}
