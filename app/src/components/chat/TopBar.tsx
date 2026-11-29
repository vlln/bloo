import { PanelRight } from 'lucide-react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import type { CoreAgentState } from '@/lib/gateway'
import type { DoingLine } from './doing-text'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface TopBarProps {
  personaName: string
  connected: boolean
  coreState: CoreAgentState
  activity?: string
  /** Optional sanitized detail shown as hover tooltip on the subtle status line. */
  doing?: DoingLine
  pendingCount: number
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
  if (!connected) return { label: '已离线', tone: 'danger' }
  if (coreState === 'waiting_user') return { label: '等你确认', tone: 'warning' }
  if (coreState === 'working' || (activity && activity !== 'idle')) {
    const act = (activity || '').toLowerCase()
    if (act.includes('think') || act.includes('reason')) return { label: '思考中', tone: 'accent' }
    return { label: doingText ? '努力工作中' : '思考中', tone: 'accent' }
  }
  if (coreState === 'dnd') return { label: '勿扰中', tone: 'muted' }
  return null
}

export function TopBar({
  personaName,
  connected,
  coreState,
  activity,
  doing,
  pendingCount,
  inspectorOpen,
  onJumpToPending,
  onToggleInspector,
}: TopBarProps) {
  const status = resolveStatusSubtitle(connected, coreState, activity, doing?.text)
  const tooltip = doing?.text || status?.label || personaName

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
      className="h-12 shrink-0 px-4 grid grid-cols-[1fr_auto_1fr] items-center select-none border-b border-[var(--border-hairline)]/60 bg-[var(--bg-canvas)]/70 backdrop-blur-md z-10"
    >
      <div />

      <button
        type="button"
        onClick={handleIdentityClick}
        title={tooltip}
        className="group flex items-center gap-2 rounded-full px-2.5 py-1 hover:bg-[var(--bg-pill)]/70 transition-colors cursor-pointer"
      >
        <span
          aria-hidden="true"
          className="h-7 w-7 rounded-full bg-[var(--accent-soft)] border border-[var(--border-hairline)] overflow-hidden flex items-center justify-center shrink-0"
        >
          <img src={whaleAvatarUrl} alt="" className="h-full w-full object-cover" />
        </span>
        <span className="flex flex-col items-start leading-tight min-w-0">
          <span className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)] truncate max-w-[180px]">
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
        {pendingCount > 0 && (
          <button
            type="button"
            onClick={onJumpToPending}
            className="btn-glass-surface h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-transform duration-[var(--duration-press)] active:scale-[0.985]"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]" />
            <span>{pendingCount} 待确认</span>
          </button>
        )}

        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleInspector}
          aria-label="助手信息"
          aria-pressed={inspectorOpen}
          title="助手信息 (⌘.)"
          className={cn(inspectorOpen && 'glass-surface text-[var(--accent-primary)]')}
        >
          <PanelRight className="h-4 w-4" />
        </Button>
      </div>
    </header>
  )
}
