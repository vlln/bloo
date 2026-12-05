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
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\((?:https?|whale|app):\/\/[^)]+\)|https?:\/\/[^\s<>()]+)/g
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
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className={quiet ? 'font-medium' : 'font-semibold text-[var(--text-primary)]'}>
          {token.slice(2, -2)}
        </strong>,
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
      <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-[var(--text-primary)] m-0">
        <code>{code}</code>
      </pre>
    </div>
  )
}

export function MarkdownText({ text, className, quiet = false }: { text: string; className?: string; quiet?: boolean }) {
  const blocks = React.useMemo(() => {
    const out: Array<{ type: 'text'; lines: string[] } | { type: 'code'; language: string; code: string }> = []
    const lines = text.split('\n')
    let i = 0
    let textBuf: string[] = []

    const flushText = () => {
      if (textBuf.length > 0) {
        out.push({ type: 'text', lines: textBuf })
        textBuf = []
      }
    }

    while (i < lines.length) {
      const line = lines[i]
      const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(line)
      if (fence) {
        flushText()
        const lang = fence[1] || ''
        const codeLines: string[] = []
        i += 1
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i])
          i += 1
        }
        out.push({ type: 'code', language: lang, code: codeLines.join('\n') })
        i += 1
        continue
      }
      textBuf.push(line)
      i += 1
    }
    flushText()
    return out
  }, [text])

  return (
    <div className={cn('text-[14px] leading-[1.6] text-[var(--text-primary)] space-y-1.5 break-words', className)}>
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return <CodeBlock key={idx} language={block.language} code={block.code} />
        }
        return (
          <div key={idx} className="space-y-1">
            {block.lines.map((line, lIdx) => {
              if (!line.trim()) return <div key={lIdx} className="h-1.5" />
              const hMatch = /^(#{1,3})\s+(.+)$/.exec(line)
              if (hMatch) {
                return quiet ? (
                  <p key={lIdx} className="pt-1">{renderInline(hMatch[2], true)}</p>
                ) : (
                  <p key={lIdx} className="font-semibold text-[var(--text-primary)] pt-1">
                    {renderInline(hMatch[2], quiet)}
                  </p>
                )
              }
              const listMatch = /^[-*]\s+(.+)$/.exec(line)
              if (listMatch) {
                return (
                  <div key={lIdx} className="flex items-start gap-2 pl-1">
                    <span className="mt-2 h-1.5 w-1.5 rounded-full bg-[var(--text-secondary)] shrink-0" />
                    <span>{renderInline(listMatch[1], quiet)}</span>
                  </div>
                )
              }
              const quoteMatch = /^>\s?(.*)$/.exec(line)
              if (quoteMatch) {
                return (
                  <div
                    key={lIdx}
                    className="pl-3 border-l-2 border-[var(--accent-primary)] text-[var(--text-secondary)]"
                  >
                    {renderInline(quoteMatch[1], quiet)}
                  </div>
                )
              }
              return <p key={lIdx}>{renderInline(line, quiet)}</p>
            })}
          </div>
        )
      })}
    </div>
  )
}
