import { detectLocale, type UiLocale } from '@/lib/locale'

export const quickLocale = detectLocale

export const quickMessages = {
  zh: {
    placeholder: '跟蓝莓鲸说一句…',
    sendLabel: '发送',
    sending: '发送中…',
    sendFailed: '发送失败',
    avatarAlt: '蓝莓鲸',
  },
  en: {
    placeholder: 'Tell Bloo something…',
    sendLabel: 'Send',
    sending: 'Sending…',
    sendFailed: 'Send failed',
    avatarAlt: 'Bloo',
  },
} satisfies Record<UiLocale, Record<string, string>>
