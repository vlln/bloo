import * as React from 'react'
import { FolderOpen, Sparkle as Sparkles } from '@phosphor-icons/react'
import { readSkill, type SkillContentResponse } from '@/lib/gateway'
import { humanizeError } from '@/lib/humanize-error'
import { Button } from '@/components/ui/button'
import { ReadingModal } from '@/components/ui/reading-modal'
import { skillsLocale, skillsMessages } from './skills-text'

/** Read-only view of a loaded skill's SKILL.md; editing stays with her skill workflow (rollback-able). */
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

  React.useEffect(() => {
    const controller = new AbortController()
    setData(null)
    setError(null)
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
  return (
    <ReadingModal
      title={data?.name || name}
      subtitle={data?.description}
      icon={<Sparkles className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />}
      loading={!data && !error}
      loadingText={t.loading}
      error={error}
      content={data?.content ?? ''}
      markdown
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
