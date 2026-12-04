import { detectLocale, type UiLocale } from '@/lib/locale'

export const navLocale = detectLocale

export const navMessages = {
  zh: { primary: '主导航', chat: '对话', goals: '目标', library: '资源库', settings: '设置' },
  en: { primary: 'Main navigation', chat: 'Chat', goals: 'Goals', library: 'Library', settings: 'Settings' },
} satisfies Record<UiLocale, Record<string, string>>
