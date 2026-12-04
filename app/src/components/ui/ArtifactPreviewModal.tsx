import * as React from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { readArtifactContent, type ArtifactContentResponse } from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { ReadingModal } from '@/components/ui/reading-modal'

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
    <ReadingModal
      title={data?.title || title || path.split('/').pop() || '产物预览'}
      subtitle={data?.goal_title}
      loading={loading}
      loadingText="正在读取产物…"
      error={error}
      errorAction={(
        <Button size="sm" variant="secondary" onClick={() => onOpenExternal(path)}>
          <ExternalLink className="h-3.5 w-3.5" />
          使用系统默认程序打开
        </Button>
      )}
      content={data?.content ?? ''}
      markdown={/\.(md|markdown|mdx)$/i.test(path)}
      emptyText="文件内容为空"
      actions={(
        <>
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
        </>
      )}
      onClose={onClose}
    />
  )
}
