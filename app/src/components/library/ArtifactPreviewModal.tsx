import * as React from 'react'
import { ArrowUpRight, Check, Copy } from '@phosphor-icons/react'
import { readArtifactContent, type ArtifactContentResponse } from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import { readMatterRefContent } from '@/lib/matters-api'
import { IconAction } from '@/components/ui/button'
import { ReadingModal } from '@/components/ui/reading-modal'
import { uiLocale, uiMessages } from '@/components/ui/ui-text'

interface ArtifactPreviewModalProps {
  path: string
  title?: string
  source?: 'artifact' | 'matter'
  onClose: () => void
  onOpenExternal: (path: string) => void
}

export function ArtifactPreviewModal({
  path,
  title,
  source = 'artifact',
  onClose,
  onOpenExternal,
}: ArtifactPreviewModalProps) {
  const t = uiMessages[uiLocale()]
  const [data, setData] = React.useState<ArtifactContentResponse | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    const loader = source === 'matter'
      ? () => readMatterRefContent(path, controller.signal).catch(() => readArtifactContent(path, controller.signal))
      : () => readArtifactContent(path, controller.signal)
    void loader()
      .then((res) => {
        if (!controller.signal.aborted) setData(res)
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          console.debug('artifact read failed', err)
          setError(humanizeError(err))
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
      title={data?.title || title || path.split('/').pop() || t.artifactTitle}
      loading={loading}
      loadingText={t.artifactLoading}
      error={error}
      content={data?.content ?? ''}
      markdown={/\.(md|markdown|mdx)$/i.test(path)}
      emptyText={t.artifactEmpty}
      actions={!error ? (
        <>
          {data?.content && (
            <IconAction size="md" label={copied ? t.copied : t.copy} onClick={() => void handleCopy()}>
              {copied ? <Check className="h-4 w-4 text-[var(--status-success)]" /> : <Copy className="h-4 w-4" />}
            </IconAction>
          )}
          <IconAction size="md" label={t.openExternal} onClick={() => onOpenExternal(path)}>
            <ArrowUpRight className="h-4 w-4" />
          </IconAction>
        </>
      ) : undefined}
      onClose={onClose}
    />
  )
}
