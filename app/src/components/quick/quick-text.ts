export type QuickLocale = 'zh' | 'en'

export function quickLocale(): QuickLocale {
  if (typeof navigator !== 'undefined' && /^en\b/i.test(navigator.language || '')) return 'en'
  return 'zh'
}

export const quickMessages = {
  zh: {
    placeholder: '跟蓝莓鲸说一句…',
    sendLabel: '发送',
    openLabel: '发并打开',
    sending: '发送中…',
    sendFailed: '发送失败',
    avatarAlt: '蓝莓鲸',
  },
  en: {
    placeholder: 'Tell Bloo something…',
    sendLabel: 'Send',
    openLabel: 'Send & open',
    sending: 'Sending…',
    sendFailed: 'Send failed',
    avatarAlt: 'Bloo',
  },
} as const
