import * as React from 'react'
import { ChevronDown, MessageCircle, Send, Smile, Sparkles } from 'lucide-react'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'
import type { ChatMessage } from '@/components/chat/message-model'

/**
 * Passive transcript of a parallel channel conversation (owner ruling 2026-12-05):
 * the words are real but they were not spoken here. One collapsed episode marker in
 * the timeline; expanded it becomes a bounded embedded marginalia inset — left rail,
 * quiet scroll container, no card chrome — not a bubble and not a system ticket.
 */
function transcriptTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function ChannelIcon({ channel }: { channel: string }) {
  if (channel === 'feed') return <Sparkles className="h-3.5 w-3.5 shrink-0" />
  if (channel === 'feishu') return <Send className="h-3.5 w-3.5 shrink-0" />
  if (channel === 'pet') return <Smile className="h-3.5 w-3.5 shrink-0" />
  return <MessageCircle className="h-3.5 w-3.5 shrink-0" />
}

export function TranscriptRow({ msg, personaName }: { msg: ChatMessage; personaName?: string }) {
  const [open, setOpen] = React.useState(false)
  const words = chatMessages[chatLocale()]
  const t = msg.transcript!
  const channelLabel = words.channelNames[t.channel] ?? t.channel
  return (
    <div className="py-1 animate-fade-up">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group/transcript flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)] cursor-pointer"
      >
        <span aria-hidden="true" className="inline-flex shrink-0 items-center text-[var(--text-muted)] group-hover/transcript:text-[var(--text-secondary)] transition-colors">
          <ChannelIcon channel={t.channel} />
        </span>
        <span className="text-[12px] font-medium text-[var(--text-muted)] group-hover/transcript:text-[var(--text-secondary)] transition-colors">
          {channelLabel} · {words.transcriptLines(t.lines.length)}
        </span>
        <span className="h-px flex-1 bg-[var(--border-hairline)]" />
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      <div className="disclosure-grid" data-open={open ? 'true' : 'false'}>
        <div className="overflow-hidden">
          <div className="scroll-hover mx-3 mt-1.5 max-h-[360px] overflow-y-auto border-l-2 border-[var(--border-hairline)] pl-3.5 pr-2 py-1 space-y-2.5">
            {t.lines.map((line, i) => (
              <div key={i} className="text-[12.5px] leading-relaxed">
                <div className={`flex items-baseline gap-1.5 text-[11.5px] font-medium mb-0.5 ${line.who === 'her' ? 'text-[var(--accent-primary)]' : 'text-[var(--text-primary)]'}`}>
                  <span>{line.who === 'her' ? (personaName || words.transcriptHer) : words.transcriptYou}</span>
                  <span className="text-[11px] font-normal tabular-nums text-[var(--text-muted)]">{transcriptTime(line.at)}</span>
                </div>
                <MarkdownText text={line.text} quiet className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
