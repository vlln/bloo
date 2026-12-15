import { detectLocale, type UiLocale } from '@/lib/locale'

export const petLocale = detectLocale

export const petMessages = {
  zh: { defaultPersonaName: '蓝莓鲸', inputPlaceholder: '说点什么…', send: '发送' },
  en: { defaultPersonaName: 'Bloo', inputPlaceholder: 'Say something…', send: 'Send' },
} satisfies Record<UiLocale, Record<string, string>>
