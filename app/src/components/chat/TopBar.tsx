import * as React from 'react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import type { CoreAgentState, WorkerRunItem } from '@/lib/gateway'
import type { DoingLine } from './doing-text'
import { Button } from '@/components/ui/button'
import { ChromePill, ViewTopBar } from '@/components/ui/view-top-bar'
import { cn } from '@/lib/utils'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'

interface TopBarProps {
  personaName: string
  connected: boolean
  coreState: CoreAgentState
  activity?: string
  /** Optional sanitized detail shown as hover tooltip on the subtle status line. */
  doing?: DoingLine
  pendingCount: number
  workers?: WorkerRunItem[]
  /** Open 「后台」, where Workers are seen and stopped. */
  onOpenBackground?: () => void
  inspectorOpen: boolean
  onJumpToPending: () => void
  onToggleInspector: () => void
  onRetryConnect?: () => void
}

function resolveStatusSubtitle(
  connected: boolean,
  coreState: CoreAgentState,
  activity?: string,
  doingText?: string,
): { label: string; tone: 'danger' | 'warning' | 'accent' | 'muted' } | null {
  const cw = chatMessages[chatLocale()]
  if (!connected) return { label: cw.statusOffline, tone: 'danger' }
  if (coreState === 'waiting_user') return { label: cw.statusWaiting, tone: 'warning' }
  if (coreState === 'working' || (activity && activity !== 'idle')) {
    const act = (activity || '').toLowerCase()
    if (act.includes('think') || act.includes('reason')) return { label: cw.statusThinking, tone: 'accent' }
    return { label: doingText ? cw.statusWorking : cw.statusThinking, tone: 'accent' }
  }
  if (coreState === 'dnd') return { label: cw.statusDnd, tone: 'muted' }
  return null
}

export function TopBar({
  personaName,
  connected,
  coreState,
  activity,
  doing,
  pendingCount,
  workers = [],
  onOpenBackground,
  inspectorOpen,
  onJumpToPending,
  onToggleInspector,
  onRetryConnect,
}: TopBarProps) {
  const cw = chatMessages[chatLocale()]
  const status = resolveStatusSubtitle(connected, coreState, activity, doing?.text)
  const showingInfoTooltip = connected && !doing?.text && !status?.label
  const tooltip = !connected
    ? cw.statusOfflineRetry
    : (doing?.text || status?.label || cw.assistantInfo)
  const runningWorkers = React.useMemo(
    () => workers.filter((w) => w.running || w.status === 'running'),
    [workers],
  )

  const handleIdentityClick = () => {
    if (!connected && onRetryConnect) {
      onRetryConnect()
      return
    }
    if (coreState === 'waiting_user' && pendingCount > 0) {
      onJumpToPending()
      return
    }
    onToggleInspector()
  }

  const hideDuplicateCenter = Boolean(inspectorOpen && connected && !status)

  return (
    <ViewTopBar
      center={hideDuplicateCenter ? undefined : (
        <ChromePill
          onClick={handleIdentityClick}
          aria-expanded={inspectorOpen}
          data-tooltip={tooltip}
          data-tooltip-shortcut={showingInfoTooltip ? '⌘.' : undefined}
          className="group pl-1.5 pr-3.5"
        >
          <span
            aria-hidden="true"
            className="h-6 w-6 rounded-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] overflow-hidden flex items-center justify-center shrink-0"
          >
            <img src={whaleAvatarUrl} alt="" className="avatar-soft h-full w-full object-cover" />
          </span>
          <span className="flex flex-col items-start leading-tight min-w-0">
            <span className="text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)] truncate max-w-[140px] sm:max-w-[180px]">
              {personaName}
            </span>
            {status && (
              <span
                role="status"
                data-doing={doing?.tone}
                className={cn(
                  'text-[10.5px] font-normal leading-tight truncate max-w-[140px] sm:max-w-[180px]',
                  status.tone === 'danger' && 'text-[var(--status-danger)]',
                  status.tone === 'warning' && 'text-[var(--status-warning)]',
                  status.tone === 'accent' && 'text-[var(--text-secondary)]',
                  status.tone === 'muted' && 'text-[var(--text-muted)]',
                )}
              >
                {status.label}
              </span>
            )}
          </span>
        </ChromePill>
      )}
      trailing={
        <>
          {runningWorkers.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onOpenBackground}
              className="border-transparent"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)] animate-pulse" />
              <span>{cw.activitiesRunning(runningWorkers.length)}</span>
            </Button>
          )}

          {pendingCount > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onJumpToPending}
              className="border-transparent"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]" />
              <span>{cw.pendingConfirm(pendingCount)}</span>
            </Button>
          )}
        </>
      }
    />
  )
}
