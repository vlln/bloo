import * as React from 'react'
import { isWhaleUri, parseWhaleUri, useWhaleNav } from '@/lib/whale-nav'
import { MentionKindIcon, type MentionRef } from '@/components/chat/PromptComposer'

// `@[title](handle)` or, for handles with spaces/parens, CommonMark `@[title](<handle>)`.
const MENTION = /@\[([^\]]+)\]\((?:<([^>]+)>|([^)\s]+))\)/g

function kindOf(target: string): MentionRef['kind'] {
  if (!isWhaleUri(target)) return /(^|\/)SKILL\.md$/.test(target) ? 'skill' : 'file'
  const kind = parseWhaleUri(target)?.kind
  return kind === 'goal' || kind === 'worker' || kind === 'skill' ? kind : 'file'
}

/** Plain user text with inline `@[title](handle)` mentions rendered as chips that open the referenced object. */
export function MentionText({ text }: { text: string }) {
  const open = useWhaleNav()
  const parts: React.ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(MENTION)) {
    const [token, label, bracketed, bare] = match
    const target = bracketed ?? bare
    if (match.index > last) parts.push(text.slice(last, match.index))
    parts.push(
      <button
        key={`${match.index}-${target}`}
        type="button"
        data-tooltip={target}
        onClick={() => open?.(target)}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded-full text-[0.92em] font-medium bg-[var(--accent-soft)] text-[var(--accent-primary)] hover:underline cursor-pointer align-baseline"
      >
        <MentionKindIcon kind={kindOf(target)} className="h-3 w-3 text-current" />
        {label}
      </button>,
    )
    last = match.index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}
