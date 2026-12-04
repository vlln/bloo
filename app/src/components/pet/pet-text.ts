import { detectLocale, type UiLocale } from '@/lib/locale'

export const petLocale = detectLocale

export const petMessages = {
  zh: { defaultPersonaName: '鲸鱼娘', bubbleHint: '点击回到主窗口', inputPlaceholder: '轻声说一句…', send: '发送' },
  en: { defaultPersonaName: 'Whale Girl', bubbleHint: 'Click to open the main window', inputPlaceholder: 'Say something…', send: 'Send' },
} satisfies Record<UiLocale, Record<string, string>>
