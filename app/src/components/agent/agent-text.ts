import { detectLocale, type UiLocale } from '@/lib/locale'

export type AgentLocale = UiLocale
export const agentLocale = detectLocale

export const agentMessages = {
  zh: {
    retry: '重试',
    memoryEmpty: '暂无记忆',
  },
  en: {
    retry: 'Retry',
    memoryEmpty: 'No memories yet',
  },
} as const
