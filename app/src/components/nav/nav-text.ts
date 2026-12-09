import { detectLocale, type UiLocale } from '@/lib/locale'

export const navLocale = detectLocale

export const navMessages = {
  zh: {
    primary: '主导航',
    chat: '对话',
    feed: '动态',
    goals: '目标',
    files: '文件',
    notes: '笔记',
    memory: '记忆',
    agents: '后台',
    settings: '设置',
    collapseSidebar: '收起侧边栏',
    expandSidebar: '展开侧边栏',
  },
  en: {
    primary: 'Main navigation',
    chat: 'Chat',
    feed: 'Feed',
    goals: 'Goals',
    files: 'Files',
    notes: 'Notes',
    memory: 'Memory',
    agents: 'Background',
    settings: 'Settings',
    collapseSidebar: 'Hide sidebar',
    expandSidebar: 'Show sidebar',
  },
} satisfies Record<UiLocale, Record<string, string>>
