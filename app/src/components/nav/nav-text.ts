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
    collapseSidebar: '侧边栏',
    expandSidebar: '侧边栏',
    back: '返回',
    more: '更多',
    mobileTabs: '底部导航',
    dndLabel: '勿扰模式',
    online: '在线',
    offline: '离线',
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
    collapseSidebar: 'Sidebar',
    expandSidebar: 'Sidebar',
    back: 'Back',
    more: 'More',
    mobileTabs: 'Bottom navigation',
    dndLabel: 'Do not disturb',
    online: 'Online',
    offline: 'Offline',
  },
} as const
