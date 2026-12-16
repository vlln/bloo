import type { LocalPanel } from '@/components/chat/slash-commands'

export function LocalPanelCard({ panel }: { panel: LocalPanel }) {
  return (
    <section
      aria-label={panel.title}
      className="my-2 w-full max-w-[420px] ticket-surface px-4 py-3.5 animate-fade-up"
    >
      <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">{panel.title}</h3>
      {panel.rows.length === 0 ? null : (
        <dl className="mt-2 divide-y divide-[var(--border-hairline)]">
          {panel.rows.map((row, i) => (
            <div key={i} className="flex items-baseline justify-between gap-4 py-1.5 first:pt-0.5 last:pb-0 text-[13px]">
              <dt className="text-[var(--text-secondary)] truncate">{row.label}</dt>
              <dd className="text-[var(--text-primary)] text-right truncate tabular-nums">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}
