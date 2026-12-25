import {
  ChatCircle as MessageCircle,
  Sparkle as Sparkles,
  SquaresFour,
  Target,
} from '@phosphor-icons/react'
import { cn } from '@/lib/utils'
import { navLocale, navMessages } from './nav-text'

export type MobileTabId = 'chat' | 'feed' | 'goals' | 'more'

interface MobileTabBarProps {
  active: MobileTabId
  onSelect: (tab: MobileTabId) => void
  hasUnreadChat?: boolean
  hasUnreadFeed?: boolean
  hasPendingApproval?: boolean
  hasRunningAgents?: boolean
  connected?: boolean
}

export function MobileTabBar({
  active,
  onSelect,
  hasUnreadChat = false,
  hasUnreadFeed = false,
  hasPendingApproval = false,
  hasRunningAgents = false,
  connected = true,
}: MobileTabBarProps) {
  const t = navMessages[navLocale()]

  const tabs: Array<{
    id: MobileTabId
    label: string
    colorVar: string
    badgeTone?: 'accent' | 'warning'
    icon: React.ReactNode
  }> = [
    {
      id: 'chat',
      label: t.chat,
      colorVar: 'var(--nav-chat)',
      badgeTone: hasPendingApproval ? 'warning' : hasUnreadChat ? 'accent' : undefined,
      icon: <MessageCircle className="h-[22px] w-[22px]" weight={active === 'chat' ? 'fill' : 'regular'} />,
    },
    {
      id: 'feed',
      label: t.feed,
      colorVar: 'var(--nav-feed)',
      badgeTone: hasUnreadFeed ? 'accent' : undefined,
      icon: <Sparkles className="h-[22px] w-[22px]" weight={active === 'feed' ? 'fill' : 'regular'} />,
    },
    {
      id: 'goals',
      label: t.goals,
      colorVar: 'var(--nav-goals)',
      icon: <Target className="h-[22px] w-[22px]" weight={active === 'goals' ? 'fill' : 'regular'} />,
    },
    {
      id: 'more',
      label: t.more,
      colorVar: 'var(--accent-primary)',
      badgeTone: !connected ? 'warning' : hasRunningAgents ? 'accent' : undefined,
      icon: <SquaresFour className="h-[22px] w-[22px]" weight={active === 'more' ? 'fill' : 'regular'} />,
    },
  ]

  return (
    <nav
      aria-label={t.mobileTabs}
      className="shrink-0 w-full bg-[var(--bg-panel)] border-t border-[var(--border-hairline)] pb-[var(--safe-bottom)] select-none z-30"
    >
      <div className="grid grid-cols-4 min-h-[56px]">
        {tabs.map((tab) => {
          const selected = active === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              aria-label={tab.label}
              aria-current={selected ? 'page' : undefined}
              onClick={() => onSelect(tab.id)}
              className={cn(
                'relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors duration-150',
                selected
                  ? 'text-[var(--text-primary)] font-medium'
                  : 'text-[var(--text-secondary)] font-normal',
              )}
            >
              <span
                aria-hidden="true"
                className="relative flex items-center justify-center"
                style={selected ? { color: tab.colorVar } : undefined}
              >
                {tab.icon}
                {!selected && tab.badgeTone && (
                  <span
                    className={cn(
                      'absolute -top-0.5 -right-1 h-2 w-2 rounded-full ring-2 ring-[var(--bg-panel)]',
                      tab.badgeTone === 'warning' ? 'bg-[var(--status-warning)]' : 'bg-[var(--accent-primary)]',
                    )}
                  />
                )}
              </span>
              <span className="text-[11px] leading-tight">{tab.label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}
