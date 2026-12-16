import * as React from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy, ImageBroken } from '@phosphor-icons/react'
import { isTauriRuntime, openExternalTarget } from '@/lib/gateway'
import { cn } from '@/lib/utils'
import { useWhaleNav } from '@/lib/whale-nav'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'

function allowMarkdownUrl(url: string): string {
  const trimmed = url.trim()
  if (/^(?:https?|mailto|tel|whale|app|file):/i.test(trimmed)) return trimmed
  if (trimmed.startsWith('/') || trimmed.startsWith('#')) return trimmed
  return ''
}

function fileUrlToLocalPath(href: string): string {
  try {
    const parsed = new URL(href)
    if (parsed.protocol === 'file:') {
      return decodeURIComponent(parsed.pathname)
    }
  } catch {
    // Fall back to string strip when URL has unencoded characters.
  }
  const raw = href.replace(/^file:\/\//i, '')
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function WhaleAnchor({ href, children }: { href: string; children: React.ReactNode }) {
  const openWhale = useWhaleNav()
  if (!openWhale) return <>{children}</>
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
      {children}
    </a>
  )
}

function FileAnchor({ href, children }: { href: string; children: React.ReactNode }) {
  const openWhale = useWhaleNav()
  const localPath = fileUrlToLocalPath(href)
  return (
    <a
      href={href}
      title={localPath}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (openWhale) {
          openWhale(localPath)
        } else {
          void openExternalTarget(localPath)
        }
      }}
      className="text-[var(--accent-primary)] underline decoration-[var(--accent-soft)] underline-offset-2 hover:decoration-[var(--accent-primary)] cursor-pointer break-all"
    >
      {children}
    </a>
  )
}

function MarkdownImage({ src, alt }: { src: string; alt: string }) {
  const cw = chatMessages[chatLocale()]
  const [failed, setFailed] = React.useState(false)
  if (!src || failed) {
    return (
      <span className="my-1.5 inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2.5 py-1.5 text-[12px] text-[var(--text-muted)]">
        <ImageBroken className="h-4 w-4 shrink-0" />
        <span>{alt || cw.imageLoadFailed}</span>
      </span>
    )
  }
  return (
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className="my-1.5 max-h-[240px] max-w-full rounded-[10px] object-contain"
    />
  )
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

const HEADING_CLASS: Record<number, string> = {
  1: 'text-[17px] font-bold text-[var(--text-primary)] pt-2 pb-0.5 leading-snug',
  2: 'text-[15.5px] font-bold text-[var(--text-primary)] pt-2 pb-0.5 leading-snug',
  3: 'text-[14px] font-semibold text-[var(--text-primary)] pt-1.5 leading-snug',
  4: 'text-[14px] font-semibold text-[var(--text-primary)] pt-1 leading-snug',
  5: 'text-[13px] font-semibold text-[var(--text-secondary)] pt-1 leading-snug',
  6: 'text-[12px] font-semibold text-[var(--text-secondary)] pt-1 leading-snug',
}

function alignClass(style?: React.CSSProperties): string {
  if (style?.textAlign === 'center') return 'text-center'
  if (style?.textAlign === 'right') return 'text-right'
  return 'text-left'
}

function buildComponents(quiet: boolean): Components {
  const heading = (level: number) =>
    function Heading({ children }: { children?: React.ReactNode }) {
      if (quiet) return <p className="pt-1">{children}</p>
      const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      return <Tag className={HEADING_CLASS[level]}>{children}</Tag>
    }

  return {
    h1: heading(1),
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    h5: heading(5),
    h6: heading(6),
    p: ({ children }) => <p className="my-0">{children}</p>,
    strong: ({ children }) => (
      <strong className={quiet ? 'font-medium' : 'font-semibold text-[var(--text-primary)]'}>
        {children}
      </strong>
    ),
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => <del className="line-through text-[var(--text-muted)]">{children}</del>,
    hr: () => <hr className="my-3 border-0 border-t border-[var(--border-hairline)]" />,
    blockquote: ({ children }) => (
      <blockquote className="my-1.5 pl-3 border-l-2 border-[var(--accent-primary)] text-[var(--text-secondary)] space-y-1">
        {children}
      </blockquote>
    ),
    a: ({ href = '', children }) => {
      if (/^(?:whale|app):/i.test(href)) {
        return <WhaleAnchor href={href}>{children}</WhaleAnchor>
      }
      if (/^file:/i.test(href)) {
        return <FileAnchor href={href}>{children}</FileAnchor>
      }
      return (
        <a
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
          {children}
        </a>
      )
    },
    img: ({ src = '', alt = '' }) => <MarkdownImage src={src} alt={alt} />,
    pre: ({ children }) => {
      const child = React.Children.only(children) as React.ReactElement<{ className?: string; children?: React.ReactNode }>
      const match = /language-([\w-]+)/.exec(child?.props?.className || '')
      const raw = String(child?.props?.children ?? '').replace(/\n$/, '')
      return <CodeBlock language={match?.[1]} code={raw} />
    },
    code: ({ className, children, ...props }) => (
      <code
        className={cn(
          'px-1.5 py-0.5 mx-0.5 rounded-[5px] bg-[var(--bg-pill)] border border-[var(--border-hairline)] font-mono text-[12px] leading-none',
          className,
        )}
        {...props}
      >
        {children}
      </code>
    ),
    ul: ({ className, children }) => (
      <ul className={cn('my-1 space-y-1', className?.includes('contains-task-list') ? 'list-none pl-1' : 'list-disc pl-5')}>
        {children}
      </ul>
    ),
    ol: ({ children }) => <ol className="my-1 list-decimal pl-5 space-y-1">{children}</ol>,
    li: ({ className, children }) => (
      <li className={cn('leading-relaxed', className?.includes('task-list-item') && 'list-none flex items-start gap-2')}>
        {children}
      </li>
    ),
    input: ({ type, checked }) => {
      if (type !== 'checkbox') return null
      return (
        <span
          aria-hidden="true"
          className={cn(
            'mt-1 h-3.5 w-3.5 rounded-[4px] border-[1.25px] inline-flex items-center justify-center shrink-0',
            checked
              ? 'bg-[var(--accent-primary)] border-[var(--accent-primary)] text-white'
              : 'border-[var(--border-subtle)] bg-transparent',
          )}
        >
          {checked && <Check className="h-2.5 w-2.5" weight="bold" />}
        </span>
      )
    },
    table: ({ children }) => (
      <div className="my-2 w-full overflow-x-auto scroll-hover rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]/50">
        <table className="w-full border-collapse text-[12px] leading-relaxed">{children}</table>
      </div>
    ),
    thead: ({ children }) => (
      <thead className="bg-[var(--bg-pill)]/60 border-b border-[var(--border-hairline)]">{children}</thead>
    ),
    tbody: ({ children }) => <tbody className="divide-y divide-[var(--border-hairline)]">{children}</tbody>,
    tr: ({ children }) => <tr className="hover:bg-[var(--bg-pill)]/30 transition-colors">{children}</tr>,
    th: ({ style, children }) => (
      <th className={cn('px-3 py-2 font-semibold text-[var(--text-primary)] whitespace-nowrap', alignClass(style))}>
        {children}
      </th>
    ),
    td: ({ style, children }) => (
      <td className={cn('px-3 py-2 text-[var(--text-primary)] align-top', alignClass(style))}>
        {children}
      </td>
    ),
  }
}

const REMARK_PLUGINS = [remarkGfm]

export function MarkdownText({
  text,
  className,
  quiet = false,
}: {
  text: string
  className?: string
  quiet?: boolean
}) {
  const components = React.useMemo(() => buildComponents(quiet), [quiet])
  return (
    <div className={cn('space-y-1.5 break-words', className)}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} urlTransform={allowMarkdownUrl} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
}
