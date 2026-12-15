import * as React from 'react'
import { CaretRight, FolderOpen, Sparkle as Sparkles } from '@phosphor-icons/react'
import { readSkill, type SkillContentResponse } from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { Button } from '@/components/ui/button'
import { ReadingModal } from '@/components/ui/reading-modal'
import { skillsLocale, skillsMessages } from './skills-text'

function extractHumanSummary(data: SkillContentResponse | null): string {
  if (!data) return ''
  const content = data.content || ''
  const heading = content.match(/^#\s+(.+)$/m)?.[1]?.trim()
  if (heading) return heading
  if (data.description) {
    const firstSentence = data.description.split(/[：:。.\n]/)[0]?.trim()
    if (firstSentence) return firstSentence
  }
  return ''
}

/** Human View for a skill: concise title/summary first, raw SKILL.md prompt tucked behind a disclosure toggle. */
export function SkillPreviewModal({
  name,
  onClose,
  onRevealFolder,
}: {
  name: string
  onClose: () => void
  onRevealFolder: (dir: string) => void
}) {
  const t = skillsMessages[skillsLocale()]
  const [data, setData] = React.useState<SkillContentResponse | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [showSource, setShowSource] = React.useState(false)

  React.useEffect(() => {
    const controller = new AbortController()
    setData(null)
    setError(null)
    setShowSource(false)
    void readSkill(name, controller.signal)
      .then((res) => { if (!controller.signal.aborted) setData(res) })
      .catch((err) => {
        if (controller.signal.aborted) return
        console.debug('skill read failed', err)
        setError(humanizeError(err))
      })
    return () => controller.abort()
  }, [name])

  const dir = data?.path ? data.path.replace(/\/[^/]+$/, '') : ''
  const summary = extractHumanSummary(data)

  return (
    <ReadingModal
      title={data?.name || name}
      icon={<Sparkles className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />}
      loading={!data && !error}
      loadingText={t.loading}
      error={error}
      body={data ? (
        <div className="space-y-4">
          {summary && (
            <p className="text-[15px] font-medium leading-relaxed text-[var(--text-primary)]">{summary}</p>
          )}
          {data.content ? (
            <div className="border-t border-[var(--border-hairline)] pt-3">
              <button
                type="button"
                aria-expanded={showSource}
                onClick={() => setShowSource((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <CaretRight className={`h-3.5 w-3.5 transition-transform duration-150 ${showSource ? 'rotate-90' : ''}`} />
                <span>{showSource ? t.hideSource : t.viewSource}</span>
              </button>
              {showSource && (
                <div className="mt-3 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]/50 p-4 text-[13px] leading-relaxed text-[var(--text-body)] animate-fade-up">
                  <MarkdownText text={data.content} />
                </div>
              )}
            </div>
          ) : (
            <p className="text-[13px] text-[var(--text-muted)]">{t.empty}</p>
          )}
        </div>
      ) : undefined}
      emptyText={t.empty}
      actions={dir ? (
        <Button size="sm" variant="secondary" onClick={() => onRevealFolder(dir)}>
          <FolderOpen className="h-3.5 w-3.5" />
          {t.reveal}
        </Button>
      ) : undefined}
      onClose={onClose}
    />
  )
}
