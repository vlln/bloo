import * as React from 'react'
import { PanelRight } from 'lucide-react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import type { CoreAgentState, WorkerRunItem } from '@/lib/gateway'
import type { DoingLine } from './doing-text'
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
}: TopBarProps) {
  const cw = chatMessages[chatLocale()]
  const status = resolveStatusSubtitle(connected, coreState, activity, doing?.text)
  const tooltip = doing?.text || status?.label || personaName
  const runningWorkers = React.useMemo(
    () => workers.filter((w) => w.running || w.status === 'running'),
    [workers],
  )

  const handleIdentityClick = () => {
    if (coreState === 'waiting_user' && pendingCount > 0) {
      onJumpToPending()
      return
    }
    onToggleInspector()
  }

  return (
    <header
      data-tauri-drag-region="deep"
      className="h-12 shrink-0 px-4 grid grid-cols-[1fr_auto_1fr] items-center select-none z-10"
    >
      <div />

      <button
        type="button"
        onClick={handleIdentityClick}
        title={tooltip}
        className="group flex items-center gap-2 rounded-full px-3 py-1 hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
      >
        <span
          aria-hidden="true"
          className="h-6 w-6 rounded-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] overflow-hidden flex items-center justify-center shrink-0"
        >
          <img src={whaleAvatarUrl} alt="" className="h-full w-full object-cover" />
        </span>
        <span className="flex flex-col items-start leading-tight min-w-0">
          <span className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)] truncate max-w-[180px]">
            {personaName}
          </span>
          {status && (
            <span
              role="status"
              data-doing={doing?.tone}
              className={cn(
                'text-[11px] font-normal leading-tight truncate max-w-[180px]',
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
      </button>

      <div className="flex items-center justify-end gap-1.5">
        {runningWorkers.length > 0 && (
          <button
            type="button"
            onClick={onOpenBackground}
            className="btn-glass-surface border border-transparent h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-transform duration-[var(--duration-press)] active:scale-[0.985] focus:outline-none"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
            <span>{cw.activitiesRunning(runningWorkers.length)}</span>
          </button>
        )}

        {pendingCount > 0 && (
          <button
            type="button"
            onClick={onJumpToPending}
            className="btn-glass-surface border border-transparent h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-transform duration-[var(--duration-press)] active:scale-[0.985] focus:outline-none"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]" />
            <span>{cw.pendingConfirm(pendingCount)}</span>
          </button>
        )}

        {!inspectorOpen && (
          <button
            type="button"
            onClick={onToggleInspector}
            aria-label={cw.assistantInfo}
            aria-pressed={false}
            title={cw.assistantInfoHint}
            className="liquid-glass-btn flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
          >
            <PanelRight className="h-4 w-4" />
          </button>
        )}
      </div>
    </header>
  )
}
