import { detectLocale } from '@/lib/locale'

export const navLocale = detectLocale

export const navMessages = {
  zh: {
    primary: '主导航',
    chat: '对话',
    feed: '动态',
    goals: '事项',
    files: '资料',
    notes: '笔记',
    memory: '记忆',
    agents: '后台',
    settings: '设置',
    collapseSidebar: '收起侧边栏',
    expandSidebar: '展开侧边栏',
    returnTo: (label: string) => `返回${label}`,
    returnToHint: (label: string) => `返回${label} (⌘[)`,
  },
  en: {
    primary: 'Main navigation',
    chat: 'Chat',
    feed: 'Feed',
    goals: 'Matters',
    files: 'Resources',
    notes: 'Notes',
    memory: 'Memory',
    agents: 'Background',
    settings: 'Settings',
    collapseSidebar: 'Hide sidebar',
    expandSidebar: 'Show sidebar',
    returnTo: (label: string) => `Back to ${label}`,
    returnToHint: (label: string) => `Back to ${label} (⌘[)`,
  },
} as const
