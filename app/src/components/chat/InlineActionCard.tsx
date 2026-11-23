import * as React from 'react'
import { AlertCircle, Check, CheckCircle2 } from 'lucide-react'
import type { ActionItem } from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface InlineActionCardProps {
  cardId: string
  kind?: 'approval' | 'acceptance'
  title?: string
  subtitle?: string
  actions: ActionItem[]
  resolvedLabel?: string
  highlighted?: boolean
  onAction: (actionId: string, label: string, comment?: string) => void
}

export function InlineActionCard({
  kind = 'approval',
  title,
  subtitle,
  actions,
  resolvedLabel,
  highlighted,
  onAction,
}: InlineActionCardProps) {
  const [commentOpen, setCommentOpen] = React.useState(false)
  const [comment, setComment] = React.useState('')

  const isAcceptance = kind === 'acceptance'
  const StatusIcon = isAcceptance ? CheckCircle2 : AlertCircle

  if (resolvedLabel) {
    return (
      <div
        className={cn(
          'w-full max-w-[440px] glass-surface rounded-[var(--radius-card)] px-3.5 py-2',
          'transition-all duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
          highlighted && 'animate-card-pulse',
        )}
      >
        <div className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <Check className="h-3.5 w-3.5 text-[var(--status-success)] shrink-0" />
          <span className="truncate">{resolvedLabel}</span>
        </div>
      </div>
    )
  }

  return (
    <div
      className={cn(
        'w-full max-w-[440px] glass-surface rounded-[var(--radius-card)] p-3.5',
        'transition-all duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
        highlighted && 'animate-card-pulse',
      )}
    >
      {(title || subtitle) && (
        <div className="flex items-start gap-2.5 mb-3">
          <StatusIcon
            className={cn(
              'h-4 w-4 mt-0.5 shrink-0',
              isAcceptance ? 'text-[var(--accent-primary)]' : 'text-[var(--status-warning)]',
            )}
          />
          <div className="min-w-0">
            {title && (
              <div className="text-[13px] font-semibold text-[var(--text-primary)] leading-snug">
                {title}
              </div>
            )}
            {subtitle && (
              <div className="text-[12px] text-[var(--text-secondary)] mt-0.5 truncate">
                {subtitle}
              </div>
            )}
          </div>
        </div>
      )}

      {commentOpen && (
        <div className="mb-2.5 animate-fade-up">
          <input
            type="text"
            autoFocus
            value={comment}
            placeholder="补充修改意见..."
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && comment.trim()) {
                onAction('request_changes', '提意见', comment.trim())
                setCommentOpen(false)
              } else if (e.key === 'Escape') {
                setCommentOpen(false)
              }
            }}
            className={cn(
              'w-full h-8 px-2.5 rounded-[var(--radius-control)] text-[12px] outline-none',
              'bg-[var(--bg-pill)] border border-[var(--border-hairline)] text-[var(--text-primary)]',
              'focus:border-[var(--accent-primary)]',
            )}
          />
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        {actions.map((act) => {
          const isFeedbackAction =
            isAcceptance && (act.id === 'request_changes' || act.id === 'revise')
          return (
            <Button
              key={act.id}
              size="sm"
              variant={
                act.style === 'primary'
                  ? 'primary'
                  : act.style === 'danger'
                    ? 'danger'
                    : 'secondary'
              }
              onClick={() => {
                if (isFeedbackAction && !commentOpen) {
                  setCommentOpen(true)
                  return
                }
                onAction(act.id, act.label, comment.trim() || undefined)
              }}
            >
              {isFeedbackAction && commentOpen ? '提交' : act.label}
            </Button>
          )
        })}
      </div>
    </div>
  )
}
