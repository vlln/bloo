import * as React from 'react'
import { CaretRight as ChevronRight, ChatCircle as MessageCircle, PaperPlaneRight as Send, Smiley as Smile, Sparkle as Sparkles } from '@phosphor-icons/react'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { Timeline, TimelineItem } from '@/components/ui/timeline'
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
      <div
        className={`rounded-[12px] border transition-colors duration-150 ${
          open
            ? 'bg-[var(--bg-panel)]/55 border-[var(--border-hairline)]'
            : 'bg-transparent border-transparent'
        }`}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className={`group/transcript flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors cursor-pointer ${
            open
              ? 'rounded-t-[12px] hover:bg-[var(--bg-hover)]'
              : 'rounded-[10px] bg-[var(--bg-pill)]/55 hover:bg-[var(--bg-hover)]'
          }`}
        >
          <span aria-hidden="true" className="inline-flex shrink-0 items-center text-[var(--text-muted)] group-hover/transcript:text-[var(--text-secondary)] transition-colors">
            <ChannelIcon channel={t.channel} />
          </span>
          <span className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--text-secondary)] group-hover/transcript:text-[var(--text-primary)] transition-colors">
            <span>{channelLabel}</span>
            <span className="text-[var(--text-muted)] tabular-nums">{words.transcriptLines(t.lines.length)}</span>
          </span>
          <span className="flex-1" />
          <ChevronRight
            className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] group-hover/transcript:text-[var(--text-secondary)] transition-transform duration-[var(--duration-panel)] ease-[var(--ease-panel)] ${open ? 'rotate-90' : ''}`}
            aria-hidden="true"
          />
        </button>
        <div className="disclosure-grid" data-open={open ? 'true' : 'false'}>
          <div className="overflow-hidden">
            <Timeline className="scroll-none scroll-edge-fade max-h-[360px] overflow-y-auto border-t border-[var(--border-hairline)] px-3.5 py-2.5">
              {t.lines.map((line, i) => (
                <TimelineItem
                  key={i}
                  hasNext={i < t.lines.length - 1}
                  title={line.who === 'her' ? (personaName || words.transcriptHer) : words.transcriptYou}
                  titleTone={line.who === 'her' ? 'accent' : 'default'}
                  time={transcriptTime(line.at)}
                >
                  <MarkdownText text={line.text} quiet className="text-[12px] leading-relaxed text-[var(--text-secondary)]" />
                </TimelineItem>
              ))}
            </Timeline>
          </div>
        </div>
      </div>
    </div>
  )
}
