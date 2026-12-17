import * as React from 'react'
import { isWhaleUri, parseWhaleUri, useWhaleNav } from '@/lib/whale-nav'
import { MentionKindIcon, type MentionRef } from '@/components/chat/PromptComposer'

// `@[title](handle)`, CommonMark `@[title](<handle>)`, or bare `[title](whale://...)` links.
const MENTION = /@\[([^\]]+)\]\((?:<([^>]+)>|([^)\s]+))\)|\[([^\]]+)\]\((whale:\/\/[^)\s]+)\)/g

function kindOf(target: string): MentionRef['kind'] {
  if (!isWhaleUri(target)) return /(^|\/)SKILL\.md$/.test(target) ? 'skill' : 'file'
  const kind = parseWhaleUri(target)?.kind
  if (kind === 'goal' || kind === 'matter') return 'goal'
  if (kind === 'feed') return 'feed'
  if (kind === 'memory') return 'memory'
  if (kind === 'notes') return 'note'
  if (kind === 'worker' || kind === 'agent') return 'worker'
  if (kind === 'skill') return 'skill'
  return 'file'
}

function renderInlineMentions(
  text: string,
  open: ((target: string) => void) | null | undefined,
  keyPrefix = '',
): React.ReactNode {
  const parts: React.ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(MENTION)) {
    const [token, mLabel, mBracketed, mBare, wLabel, wUri] = match
    const label = mLabel ?? wLabel
    const target = mBracketed ?? mBare ?? wUri
    if (match.index > last) parts.push(text.slice(last, match.index))
    parts.push(
      <button
        key={`${keyPrefix}${match.index}-${target}`}
        type="button"
        data-tooltip={target}
        onClick={() => open?.(target)}
        className="inline-flex items-center gap-1 px-2 py-0.5 mx-0.5 rounded-[10px] text-left text-[0.92em] font-medium bg-[var(--accent-soft)] text-[var(--accent-primary)] hover:underline cursor-pointer align-baseline"
      >
        <MentionKindIcon kind={kindOf(target)} className="h-3 w-3 text-current" />
        {label}
      </button>,
    )
    last = match.index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts.length === 1 ? parts[0] : <>{parts}</>
}

const BLOCKQUOTE_LINE = /^>\s?(.*)$/

/** User text with Markdown `> ` blockquotes and inline `@[title](handle)` mention chips. */
export function MentionText({ text }: { text: string }) {
  const open = useWhaleNav()
  if (!/^>\s?/m.test(text)) {
    return <>{renderInlineMentions(text, open)}</>
  }

  const blocks: Array<{ kind: 'quote' | 'text'; lines: string[] }> = []
  for (const line of text.split('\n')) {
    const m = BLOCKQUOTE_LINE.exec(line)
    if (m) {
      const prev = blocks[blocks.length - 1]
      if (prev && prev.kind === 'quote') prev.lines.push(m[1])
      else blocks.push({ kind: 'quote', lines: [m[1]] })
    } else {
      const prev = blocks[blocks.length - 1]
      if (prev && prev.kind === 'text') prev.lines.push(line)
      else blocks.push({ kind: 'text', lines: [line] })
    }
  }

  return (
    <div className="space-y-1">
      {blocks.map((block, idx) => {
        if (block.kind === 'quote') {
          return (
            <blockquote
              key={`q-${idx}`}
              className="my-0.5 border-l-2 border-[var(--accent-primary)]/60 pl-2.5 text-[13px] text-[var(--text-secondary)] whitespace-pre-wrap"
            >
              {renderInlineMentions(block.lines.join('\n'), open, `q${idx}-`)}
            </blockquote>
          )
        }
        const joined = block.lines.join('\n').replace(/^\n+|\n+$/g, '')
        if (!joined) return null
        return (
          <div key={`t-${idx}`} className="whitespace-pre-wrap">
            {renderInlineMentions(joined, open, `t${idx}-`)}
          </div>
        )
      })}
    </div>
  )
}
