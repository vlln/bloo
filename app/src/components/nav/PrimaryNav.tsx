import { BookText, Bot, Brain, Files, MessageCircle, Settings, Sparkles, Target } from 'lucide-react'
import { cn } from '@/lib/utils'
import { navLocale, navMessages } from './nav-text'

export type PrimaryView = 'chat' | 'feed' | 'goals' | 'files' | 'notes' | 'memory' | 'agents' | 'settings'

interface PrimaryNavProps {
  active: PrimaryView
  onSelect: (view: PrimaryView) => void
  hasUnreadChat?: boolean
  hasUnreadFeed?: boolean
  hasPendingApproval?: boolean
  /** A Worker is running: a dot on 「后台」. */
  hasRunningAgents?: boolean
  /** 「笔记」 is shown only while a note library is mounted. */
  showNotes?: boolean
  isTauri?: boolean
}

export function PrimaryNav({
  active,
  onSelect,
  hasUnreadChat = false,
  hasUnreadFeed = false,
  hasPendingApproval = false,
  hasRunningAgents = false,
  showNotes = false,
  isTauri = false,
}: PrimaryNavProps) {
  const t = navMessages[navLocale()]
  const navBtn = (view: PrimaryView, label: string, shortcut: string, icon: React.ReactNode, badgeTone?: 'accent' | 'warning') => {
    const selected = active === view
    return (
      <button
        type="button"
        aria-label={label}
        aria-current={selected ? 'page' : undefined}
        title={`${label} (${shortcut})`}
        onClick={() => onSelect(view)}
        className={cn(
          'relative flex h-10 w-10 items-center justify-center rounded-[12px] border transition-colors duration-150 focus:outline-none cursor-pointer',
          selected
            ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-[var(--shadow-control)]'
            : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)]',
        )}
      >
        {icon}
        {!selected && badgeTone && (
          <span
            aria-hidden="true"
            className={cn(
              'absolute top-1.5 right-1.5 h-2 w-2 rounded-full ring-2 ring-[var(--bg-canvas)]',
              badgeTone === 'warning' ? 'bg-[var(--status-warning)]' : 'bg-[var(--accent-primary)]',
            )}
          />
        )}
      </button>
    )
  }

  return (
    <nav
      aria-label={t.primary}
      data-tauri-drag-region="deep"
      className={cn(
        'w-[60px] shrink-0 h-full flex flex-col items-center justify-between pb-2 select-none z-20',
        isTauri ? 'pt-9' : 'pt-2',
      )}
    >
      <div className="flex flex-col items-center gap-2">
        {navBtn(
          'chat',
          t.chat,
          '⌘1',
          <MessageCircle className="h-[18px] w-[18px]" />,
          hasPendingApproval ? 'warning' : hasUnreadChat ? 'accent' : undefined,
        )}
        {navBtn('feed', t.feed, '⌘2', <Sparkles className="h-[18px] w-[18px]" />, hasUnreadFeed ? 'accent' : undefined)}
        {navBtn('goals', t.goals, '⌘3', <Target className="h-[18px] w-[18px]" />)}
        {navBtn('files', t.files, '⌘4', <Files className="h-[18px] w-[18px]" />)}
        {showNotes && navBtn('notes', t.notes, '⌘5', <BookText className="h-[18px] w-[18px]" />)}
        {navBtn('memory', t.memory, '⌘6', <Brain className="h-[18px] w-[18px]" />)}
        {navBtn('agents', t.agents, '⌘7', <Bot className="h-[18px] w-[18px]" />, hasRunningAgents ? 'accent' : undefined)}
      </div>

      <div className="flex flex-col items-center gap-2">
        {navBtn('settings', t.settings, '⌘,', <Settings className="h-[18px] w-[18px]" />)}
      </div>
    </nav>
  )
}
