import * as React from 'react'
import { Check, Copy, ExternalLink, FileText, X } from 'lucide-react'
import { readArtifactContent, type ArtifactContentResponse } from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { MarkdownText } from '@/components/chat/MarkdownText'

interface ArtifactPreviewModalProps {
  path: string
  title?: string
  onClose: () => void
  onOpenExternal: (path: string) => void
}

export function ArtifactPreviewModal({
  path,
  title,
  onClose,
  onOpenExternal,
}: ArtifactPreviewModalProps) {
  const [data, setData] = React.useState<ArtifactContentResponse | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void readArtifactContent(path, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setData(res)
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : '无法在应用内预览该文件')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [path])

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const displayTitle = data?.title || title || path.split('/').pop() || '产物预览'
  const isMarkdown = /\.(md|markdown|mdx)$/i.test(path)

  const handleCopy = async () => {
    if (!data?.content) return
    try {
      await navigator.clipboard.writeText(data.content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Ignore clipboard permission errors.
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-5 animate-fade-up"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[680px] max-h-[80vh] glass-elevated rounded-[14px] flex flex-col overflow-hidden"
      >
        <div className="h-12 shrink-0 px-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
              {displayTitle}
            </span>
            {data?.goal_title && (
              <span className="text-[11px] text-[var(--text-muted)] truncate">
                · {data.goal_title}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {data?.content && (
              <Button size="sm" variant="ghost" onClick={() => void handleCopy()}>
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--status-success)]" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? '已复制' : '复制'}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => onOpenExternal(path)}>
              <ExternalLink className="h-3.5 w-3.5" />
              外部打开
            </Button>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="scroll-hover flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">正在读取产物…</div>
          ) : error ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
              <Button size="sm" variant="secondary" onClick={() => onOpenExternal(path)}>
                <ExternalLink className="h-3.5 w-3.5" />
                使用系统默认程序打开
              </Button>
            </div>
          ) : data?.content ? (
            isMarkdown ? (
              <div className="text-[14px] leading-relaxed text-[var(--text-primary)]">
                <MarkdownText text={data.content} />
              </div>
            ) : (
              <pre className="text-[12.5px] leading-relaxed font-mono text-[var(--text-primary)] whitespace-pre-wrap break-words">
                {data.content}
              </pre>
            )
          ) : (
            <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">文件内容为空</div>
          )}
        </div>
      </div>
    </div>
  )
}
