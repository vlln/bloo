import type { LocalPanel } from '@/components/chat/slash-commands'

export function LocalPanelCard({ panel }: { panel: LocalPanel }) {
  return (
    <section
      aria-label={panel.title}
      className="my-2 max-w-[520px] rounded-[12px] border border-dashed border-[var(--border-subtle)] px-3.5 py-2.5 animate-fade-up"
    >
      <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">{panel.title}</h3>
      {panel.rows.length === 0 ? null : (
        <dl className="mt-1.5 space-y-1">
          {panel.rows.map((row, i) => (
            <div key={i} className="flex items-baseline justify-between gap-3 text-[12px]">
              <dt className="text-[var(--text-secondary)] truncate">{row.label}</dt>
              <dd className="text-[var(--text-primary)] text-right truncate">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}
