import * as React from 'react'
import { ChevronDown, Sparkles } from 'lucide-react'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'
import type { ChatMessage } from '@/components/chat/message-model'

/**
 * Passive transcript of a parallel channel conversation (owner ruling 2026-12-05):
 * the words are real but they were not spoken here. One collapsed episode marker in
 * the timeline; expanded it becomes an embedded document — left rail, quiet inset,
 * no card chrome — visually a marginalia appendix to the stream, not a bubble (not
 * spoken here) and not a ticket (her words, not the system's).
 */
function transcriptTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function TranscriptRow({ msg, personaName }: { msg: ChatMessage; personaName?: string }) {
  const [open, setOpen] = React.useState(false)
  const words = chatMessages[chatLocale()]
  const t = msg.transcript!
  const channelLabel = words.channelNames[t.channel] ?? t.channel
  const icon = t.channel === 'feed'
    ? <Sparkles className="h-3 w-3 shrink-0" />
    : t.channel === 'feishu'
      ? '✈'
      : t.channel === 'pet'
        ? '🫧'
        : '·'
  return (
    <div className="py-1 animate-fade-up">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group flex w-full items-center gap-2 px-4 text-left cursor-pointer"
      >
        <span aria-hidden="true" className="inline-flex shrink-0 items-center text-[11px] text-[var(--text-muted)]">{icon}</span>
        <span className="text-[11px] text-[var(--text-muted)] group-hover:text-[var(--text-secondary)] transition-colors">
          {channelLabel} · {words.transcriptLines(t.lines.length)}
        </span>
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
        <ChevronDown
          className={`h-3 w-3 text-[var(--text-muted)]/60 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div className="mx-4 mt-1.5 border-l-2 border-[var(--border-hairline)] pl-3 space-y-2">
          {t.lines.map((line, i) => (
            <div key={i} className="text-[12px] leading-relaxed">
              {/* Speaker identity is the transcript's primary axis: the label carries
                  a hue per voice (her = accent, him = warm neutral) so who-said-what
                  survives markdown's own emphasis — which quiet mode keeps dampened. */}
              <div className={`text-[10px] font-medium mb-0.5 ${line.who === 'her' ? 'text-[var(--accent-primary)]' : 'text-[var(--text-primary)]'}`}>
                {line.who === 'her' ? (personaName || words.transcriptHer) : words.transcriptYou}
                <span className="ml-1.5 font-normal text-[var(--text-muted)] opacity-70">{transcriptTime(line.at)}</span>
              </div>
              <MarkdownText text={line.text} quiet className="text-[12px] leading-relaxed text-[var(--text-secondary)]" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
