import { BookOpen, Brain, Files, ChatCircle as MessageCircle, SidebarSimple as PanelLeft, GearSix as Settings, Sparkle as Sparkles, Target } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { navLocale, navMessages } from './nav-text'

export type PrimaryView = 'chat' | 'feed' | 'goals' | 'files' | 'notes' | 'memory' | 'agents' | 'settings'

interface PrimaryNavProps {
  active: PrimaryView
  onSelect: (view: PrimaryView) => void
  collapsed?: boolean
  onToggleCollapse?: () => void
  /** Compact viewport (<680px): hide docked sidebar and present it as an overlay drawer when opened. */
  compact?: boolean
  overlayOpen?: boolean
  onCloseOverlay?: () => void
  hasUnreadChat?: boolean
  hasUnreadFeed?: boolean
  feedUnreadCount?: number
  hasPendingApproval?: boolean
  /** A Worker is running: a dot on 「后台」. */
  hasRunningAgents?: boolean
  /** Live gateway connection state: drives the single peripheral status dot. */
  connected?: boolean
  /** Mounted external note library: show 「笔记」 as an independent L1 nav item. */
  hasNotes?: boolean
  isTauri?: boolean
}

export function PrimaryNav({
  active,
  onSelect,
  collapsed = false,
  onToggleCollapse,
  compact = false,
  overlayOpen = false,
  onCloseOverlay,
  hasUnreadChat = false,
  hasUnreadFeed = false,
  feedUnreadCount = 0,
  hasPendingApproval = false,
  hasRunningAgents = false,
  connected = true,
  hasNotes = false,
  isTauri = false,
}: PrimaryNavProps) {
  const t = navMessages[navLocale()]

  const handleSelect = (view: PrimaryView) => {
    onSelect(view)
    if (compact) onCloseOverlay?.()
  }

  const navRow = (
    view: PrimaryView,
    label: string,
    shortcut: string,
    icon: React.ReactNode,
    iconColorVar: string,
    opts?: { badgeCount?: number; badgeTone?: 'accent' | 'warning' },
  ) => {
    const selected = active === view
    return (
      <button
        type="button"
        aria-label={label}
        aria-current={selected ? 'page' : undefined}
        data-tooltip={label}
        data-tooltip-shortcut={shortcut}
        onClick={() => handleSelect(view)}
        className={cn(
          'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] text-[13.5px] transition-colors duration-150 focus:outline-none cursor-pointer',
          selected
            ? 'bg-[var(--bg-pill)] text-[var(--text-primary)] font-semibold'
            : 'text-[var(--text-body)] font-medium hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex h-[18px] w-[18px] shrink-0 items-center justify-center transition-colors',
            !selected && 'text-[var(--text-secondary)]',
          )}
          style={selected ? { color: iconColorVar } : undefined}
        >
          {icon}
        </span>
        <span className="flex-1 truncate text-left">{label}</span>
        {!selected && opts?.badgeCount && opts.badgeCount > 0 ? (
          <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[var(--status-danger)] text-white text-[11px] font-semibold leading-[18px] text-center tabular-nums">
            {opts.badgeCount > 99 ? '99+' : opts.badgeCount}
          </span>
        ) : !selected && opts?.badgeTone ? (
          <span
            aria-hidden="true"
            className={cn(
              'h-2 w-2 rounded-full',
              opts.badgeTone === 'warning' ? 'bg-[var(--status-warning)]' : 'bg-[var(--accent-primary)]',
            )}
          />
        ) : null}
      </button>
    )
  }

  const showExpandButton = compact ? !overlayOpen : collapsed

  const navContent = (inOverlay: boolean) => (
    <nav
      aria-label={t.primary}
      onClick={inOverlay ? (e) => e.stopPropagation() : undefined}
      className={cn(
        'shrink-0 h-full flex flex-col justify-between bg-[var(--bg-panel)] border-r border-[var(--border-subtle)] select-none z-20 overflow-hidden',
        inOverlay
          ? 'w-[208px] max-w-[78vw] shadow-[var(--shadow-elevated)] animate-drawer-in-left'
          : cn(
              'transition-[width,opacity] duration-200 ease-[var(--ease-panel)]',
              collapsed ? 'w-0 border-r-0 opacity-0 pointer-events-none' : 'w-[192px] opacity-100',
            ),
      )}
    >
      <div className="flex flex-col min-h-0 flex-1">
        {/* Top macOS traffic-light safe area + Liquid Glass sidebar toggle */}
        <div
          data-tauri-drag-region="deep"
          className={cn(
            'h-[52px] shrink-0 flex items-center justify-end px-3',
            isTauri ? 'pl-[76px]' : 'pl-3',
          )}
        >
          {onToggleCollapse && (
            <Button
              variant="chrome"
              aria-label={t.collapseSidebar}
              tooltip={t.collapseSidebar}
              onClick={inOverlay ? () => onCloseOverlay?.() : onToggleCollapse}
            >
              <PanelLeft className="h-4 w-4" />
            </Button>
          )}
        </div>

        {/* Grouped navigation items: Core 3 (Chat / Feed / Goals) clearly separated from library items */}
        <div className="flex-1 overflow-y-auto scroll-none px-2.5 pt-1 pb-3 flex flex-col">
          <div className="flex flex-col gap-0.5">
            {navRow(
              'chat',
              t.chat,
              '⌘1',
              <MessageCircle className="h-[17px] w-[17px]" weight={active === 'chat' ? 'fill' : 'duotone'} />,
              'var(--nav-chat)',
              { badgeTone: hasPendingApproval ? 'warning' : hasUnreadChat ? 'accent' : undefined },
            )}
            {navRow(
              'feed',
              t.feed,
              '⌘2',
              <Sparkles className="h-[17px] w-[17px]" weight={active === 'feed' ? 'fill' : 'duotone'} />,
              'var(--nav-feed)',
              { badgeCount: feedUnreadCount, badgeTone: hasUnreadFeed ? 'accent' : undefined },
            )}
            {navRow('goals', t.goals, '⌘3', <Target className="h-[17px] w-[17px]" weight={active === 'goals' ? 'fill' : 'duotone'} />, 'var(--nav-goals)')}
          </div>

          <div className="my-4 mx-2 border-t border-[var(--border-hairline)]" />

          <div className="flex flex-col gap-0.5">
            {navRow('files', t.files, '⌘4', <Files className="h-[17px] w-[17px]" weight={active === 'files' ? 'fill' : 'duotone'} />, 'var(--nav-files)')}
            {hasNotes && navRow('notes', t.notes, '⌘5', <BookOpen className="h-[17px] w-[17px]" weight={active === 'notes' ? 'fill' : 'duotone'} />, 'var(--nav-notes)')}
            {navRow('memory', t.memory, hasNotes ? '⌘6' : '⌘5', <Brain className="h-[17px] w-[17px]" weight={active === 'memory' ? 'fill' : 'duotone'} />, 'var(--nav-memory)')}
          </div>
        </div>
      </div>

      {/* Footer pinned: Background status + Settings (Things 3 / Apple sidebar bottom) */}
      <div className="h-11 shrink-0 px-2.5 flex items-center justify-between gap-1">
        <button
          type="button"
          aria-label={t.agents}
          data-tooltip={t.agents}
          data-tooltip-shortcut="⌘6"
          aria-current={active === 'agents' ? 'page' : undefined}
          onClick={() => handleSelect('agents')}
          className={cn(
            'flex items-center gap-2 px-2.5 py-1.5 rounded-[10px] text-[12.5px] transition-colors cursor-pointer',
            active === 'agents'
              ? 'bg-[var(--bg-pill)] text-[var(--text-primary)] font-semibold'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'h-2 w-2 rounded-full',
              !connected
                ? 'bg-[var(--status-danger)]'
                : hasRunningAgents
                  ? 'bg-[var(--accent-primary)] animate-pulse'
                  : 'bg-[var(--status-success)]',
            )}
          />
          <span>{t.agents}</span>
        </button>

        <button
          type="button"
          aria-label={t.settings}
          data-tooltip={t.settings}
          data-tooltip-shortcut="⌘,"
          aria-current={active === 'settings' ? 'page' : undefined}
          onClick={() => handleSelect('settings')}
          className={cn(
            'flex h-8 w-8 items-center justify-center rounded-[10px] transition-colors cursor-pointer',
            active === 'settings'
              ? 'bg-[var(--bg-pill)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
          )}
        >
          <Settings className="h-4 w-4" weight={active === 'settings' ? 'fill' : 'regular'} />
        </button>
      </div>
    </nav>
  )

  return (
    <>
      {showExpandButton && onToggleCollapse && (
        <div
          data-tauri-drag-region="deep"
          className={cn(
            'fixed top-2 z-30 flex items-center',
            isTauri ? 'left-[78px]' : 'left-3',
          )}
        >
          <Button
            variant="chrome"
            aria-label={t.expandSidebar}
            tooltip={t.expandSidebar}
            onClick={onToggleCollapse}
          >
            <PanelLeft className="h-4 w-4" />
          </Button>
        </div>
      )}

      {!compact && navContent(false)}

      {compact && overlayOpen && (
        <div
          onClick={() => onCloseOverlay?.()}
          className="fixed inset-0 z-40 bg-black/20 backdrop-blur-[1px] flex justify-start animate-backdrop-in"
        >
          {navContent(true)}
        </div>
      )}
    </>
  )
}
