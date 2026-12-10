import * as React from 'react'
import { Check, Copy } from 'lucide-react'
import { isTauriRuntime, openExternalTarget } from '@/lib/gateway'
import { cn } from '@/lib/utils'
import { useWhaleNav } from '@/lib/whale-nav'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'

function renderExternalAnchor(key: number, href: string, label: string) {
  return (
    <a
      key={key}
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        if (!isTauriRuntime()) return
        e.preventDefault()
        e.stopPropagation()
        void openExternalTarget(href)
      }}
      className="text-[var(--accent-primary)] underline decoration-[var(--accent-soft)] underline-offset-2 hover:decoration-[var(--accent-primary)] cursor-pointer break-all"
    >
      {label}
    </a>
  )
}

function WhaleAnchor({ href, label }: { href: string; label: string }) {
  const openWhale = useWhaleNav()
  if (!openWhale) return <>{label}</>
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        openWhale(href)
      }}
      className="text-[var(--accent-primary)] underline decoration-[var(--accent-soft)] underline-offset-2 hover:decoration-[var(--accent-primary)] cursor-pointer"
    >
      {label}
    </a>
  )
}

function renderInline(text: string, quiet = false): React.ReactNode[] {
  const parts: React.ReactNode[] = []
  const regex = /(`[^`]+`|\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|~~[^~]+~~|\*(?!\s)[^*]+(?<!\s)\*|\[[^\]]+\]\((?:https?|whale|app):\/\/[^)]+\)|https?:\/\/[^\s<>()]+)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 mx-0.5 rounded-[5px] bg-[var(--bg-pill)] border border-[var(--border-hairline)] font-mono text-[12px] leading-none"
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('***') && token.endsWith('***')) {
      parts.push(
        <strong key={key++} className={quiet ? 'font-medium italic' : 'font-semibold italic text-[var(--text-primary)]'}>
          {token.slice(3, -3)}
        </strong>,
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className={quiet ? 'font-medium' : 'font-semibold text-[var(--text-primary)]'}>
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      parts.push(
        <del key={key++} className="line-through text-[var(--text-muted)]">
          {token.slice(2, -2)}
        </del>,
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      )
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(((?:https?|whale|app):\/\/[^)]+)\)$/.exec(token)
      if (linkMatch && /^(?:whale|app):/i.test(linkMatch[2])) {
        parts.push(<WhaleAnchor key={key++} href={linkMatch[2]} label={linkMatch[1]} />)
      } else if (linkMatch) {
        parts.push(renderExternalAnchor(key++, linkMatch[2], linkMatch[1]))
      } else {
        parts.push(token)
      }
    } else if (/^https?:\/\//i.test(token)) {
      const cleaned = token.replace(/[.,;:!?。，；：！？、]+$/, '')
      const trailing = token.slice(cleaned.length)
      parts.push(renderExternalAnchor(key++, cleaned, cleaned))
      if (trailing) parts.push(trailing)
    }
    lastIndex = regex.lastIndex
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }
  return parts
}

function CodeBlock({ language, code }: { language?: string; code: string }) {
  const cw = chatMessages[chatLocale()]
  const [copied, setCopied] = React.useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Ignore clipboard permission errors.
    }
  }

  return (
    <div className="my-2 w-full overflow-hidden rounded-[var(--radius-card)] glass-surface">
      <div className="px-3 py-1.5 border-b border-[var(--border-hairline)] flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
        <span className="font-mono uppercase tracking-wide">{language || 'code'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer transition-colors"
        >
          {copied ? <Check className="h-3 w-3 text-[var(--status-success)]" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? cw.copied : cw.copy}</span>
        </button>
      </div>
      <pre className="overflow-x-auto scroll-hover p-3 font-mono text-[12px] leading-relaxed text-[var(--text-primary)] m-0">
        <code>{code}</code>
      </pre>
    </div>
  )
}

type TableAlign = 'left' | 'center' | 'right'

type Block =
  | { type: 'code'; language: string; code: string }
  | { type: 'table'; headers: string[]; aligns: TableAlign[]; rows: string[][] }
  | { type: 'quote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'heading'; level: number; text: string }
  | { type: 'list_item'; depth: number; ordered?: string; checked?: boolean; text: string }
  | { type: 'blank' }
  | { type: 'paragraph'; text: string }

const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/

/** Split one GFM table row into cells, ignoring `|` inside backtick code spans or escaped `\|`. */
function splitTableRow(line: string): string[] {
  let raw = line.trim()
  if (raw.startsWith('|')) raw = raw.slice(1)
  if (raw.endsWith('|') && !raw.endsWith('\\|')) raw = raw.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  let inCode = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === '\\' && raw[i + 1] === '|' && !inCode) {
      cur += '|'
      i += 1
      continue
    }
    if (ch === '`') inCode = !inCode
    if (ch === '|' && !inCode) {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur.trim())
  return cells
}

function parseTableAligns(line: string): TableAlign[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    return 'left'
  })
}

function indentWidth(leading: string): number {
  let cols = 0
  for (const ch of leading) cols += ch === '\t' ? 2 : 1
  return cols
}

function parseMarkdownBlocks(text: string): Block[] {
  const out: Block[] = []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // 1. Fenced code block (``` or ~~~)
    const fence = /^\s{0,3}(`{3,}|~{3,})([a-zA-Z0-9_-]*)\s*$/.exec(line)
    if (fence) {
      const marker = fence[1]
      const lang = fence[2] || ''
      const closeRe = new RegExp(`^\\s{0,3}${marker[0]}{${marker.length},}\\s*$`)
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i])
        i += 1
      }
      out.push({ type: 'code', language: lang, code: codeLines.join('\n') })
      i += 1
      continue
    }

    // 2. GFM Table: header row containing `|` followed by a valid separator row
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      lines[i + 1].includes('|') &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line)
      const aligns = parseTableAligns(lines[i + 1])
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      out.push({ type: 'table', headers, aligns, rows })
      continue
    }

    // 3. Blank line
    if (!line.trim()) {
      out.push({ type: 'blank' })
      i += 1
      continue
    }

    // 4. Horizontal rule
    if (/^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      out.push({ type: 'hr' })
      i += 1
      continue
    }

    // 5. Headings H1-H6
    const hMatch = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/.exec(line)
    if (hMatch) {
      out.push({ type: 'heading', level: hMatch[1].length, text: hMatch[2] })
      i += 1
      continue
    }

    // 6. Blockquote (group consecutive `>` lines)
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''))
        i += 1
      }
      out.push({ type: 'quote', lines: quoteLines })
      continue
    }

    // 7. Unordered / task list item (including indented nested bullets)
    const ulMatch = /^([ \t]*)[-*+]\s+(.*)$/.exec(line)
    if (ulMatch) {
      const depth = Math.min(6, Math.floor(indentWidth(ulMatch[1]) / 2))
      const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(ulMatch[2])
      if (taskMatch) {
        out.push({
          type: 'list_item',
          depth,
          checked: taskMatch[1].toLowerCase() === 'x',
          text: taskMatch[2],
        })
      } else {
        out.push({ type: 'list_item', depth, text: ulMatch[2] })
      }
      i += 1
      continue
    }

    // 8. Ordered list item (including indented nested items)
    const olMatch = /^([ \t]*)(\d+)[.)]\s+(.*)$/.exec(line)
    if (olMatch) {
      const depth = Math.min(6, Math.floor(indentWidth(olMatch[1]) / 2))
      out.push({ type: 'list_item', depth, ordered: olMatch[2], text: olMatch[3] })
      i += 1
      continue
    }

    out.push({ type: 'paragraph', text: line })
    i += 1
  }

  return out
}

const HEADING_CLASS: Record<number, string> = {
  1: 'text-[18px] font-semibold text-[var(--text-primary)] pt-2 pb-0.5',
  2: 'text-[16px] font-semibold text-[var(--text-primary)] pt-2 pb-0.5',
  3: 'text-[15px] font-semibold text-[var(--text-primary)] pt-1.5',
  4: 'text-[14px] font-semibold text-[var(--text-primary)] pt-1',
  5: 'text-[13px] font-semibold text-[var(--text-secondary)] pt-1',
  6: 'text-[12px] font-semibold text-[var(--text-secondary)] pt-1',
}

const ALIGN_CLASS: Record<TableAlign, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
}

function BulletMarker({ depth }: { depth: number }) {
  if (depth === 0) {
    return <span className="mt-2 h-1.5 w-1.5 rounded-full bg-[var(--text-secondary)] shrink-0" />
  }
  if (depth === 1) {
    return <span className="mt-2 h-1.5 w-1.5 rounded-full border border-[var(--text-secondary)] shrink-0" />
  }
  return <span className="mt-2 h-1.5 w-1.5 rounded-[1px] bg-[var(--text-muted)] shrink-0" />
}

export function MarkdownText({ text, className, quiet = false }: { text: string; className?: string; quiet?: boolean }) {
  const blocks = React.useMemo(() => parseMarkdownBlocks(text), [text])

  return (
    <div className={cn('text-[14px] leading-[1.6] text-[var(--text-primary)] space-y-1 break-words', className)}>
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return <CodeBlock key={idx} language={block.language} code={block.code} />
        }
        if (block.type === 'table') {
          const colCount = Math.max(block.headers.length, block.aligns.length)
          return (
            <div key={idx} className="my-2 overflow-x-auto scroll-hover rounded-[var(--radius-card)] border border-[var(--border-hairline)]">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="bg-[var(--bg-pill)]/70 border-b border-[var(--border-hairline)]">
                    {Array.from({ length: colCount }, (_, c) => (
                      <th
                        key={c}
                        className={cn(
                          'px-3 py-2 font-semibold text-[var(--text-primary)] whitespace-nowrap',
                          ALIGN_CLASS[block.aligns[c] ?? 'left'],
                        )}
                      >
                        {renderInline(block.headers[c] ?? '', quiet)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[var(--bg-pill)]/30 transition-colors">
                      {Array.from({ length: colCount }, (_, c) => (
                        <td
                          key={c}
                          className={cn(
                            'px-3 py-2 text-[var(--text-primary)] align-top',
                            ALIGN_CLASS[block.aligns[c] ?? 'left'],
                          )}
                        >
                          {renderInline(row[c] ?? '', quiet)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (block.type === 'hr') {
          return <hr key={idx} className="my-3 border-0 border-t border-[var(--border-hairline)]" />
        }
        if (block.type === 'blank') {
          return <div key={idx} className="h-1.5" />
        }
        if (block.type === 'heading') {
          if (quiet) {
            return <p key={idx} className="pt-1">{renderInline(block.text, true)}</p>
          }
          const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
          return <Tag key={idx} className={HEADING_CLASS[block.level]}>{renderInline(block.text, quiet)}</Tag>
        }
        if (block.type === 'quote') {
          return (
            <blockquote
              key={idx}
              className="my-1.5 pl-3 border-l-2 border-[var(--accent-primary)] text-[var(--text-secondary)] space-y-1"
            >
              {block.lines.map((qLine, qIdx) => (
                qLine.trim()
                  ? <p key={qIdx}>{renderInline(qLine, quiet)}</p>
                  : <div key={qIdx} className="h-1" />
              ))}
            </blockquote>
          )
        }
        if (block.type === 'list_item') {
          const padLeft = block.depth * 18 + 4
          return (
            <div key={idx} className="flex items-start gap-2" style={{ paddingLeft: `${padLeft}px` }}>
              {typeof block.checked === 'boolean' ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-1 h-3.5 w-3.5 rounded-[4px] border flex items-center justify-center shrink-0',
                    block.checked
                      ? 'bg-[var(--accent-primary)] border-[var(--accent-primary)] text-white'
                      : 'border-[var(--border-subtle)] bg-transparent',
                  )}
                >
                  {block.checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                </span>
              ) : block.ordered ? (
                <span className="min-w-[1.25rem] text-right font-mono text-[12px] text-[var(--text-secondary)] mt-0.5 shrink-0">
                  {block.ordered}.
                </span>
              ) : (
                <BulletMarker depth={block.depth} />
              )}
              <span className={cn('min-w-0 flex-1', block.checked && 'text-[var(--text-secondary)] line-through')}>
                {renderInline(block.text, quiet)}
              </span>
            </div>
          )
        }
        return <p key={idx}>{renderInline(block.text, quiet)}</p>
      })}
    </div>
  )
}
