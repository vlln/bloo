import { detectLocale, type UiLocale } from '@/lib/locale'

export const stateLocale = detectLocale

export const stateMessages = {
  zh: {
    offlineTitle: '本地服务已离线',
    offlineDescription: '等待恢复连接',
    retry: '重试',
    feedback: '反馈问题',
    loading: '加载中…',
    crashTitle: '界面出现异常',
    crashDescription: '重新加载以恢复',
    reloadApp: '重新加载',
  },
  en: {
    offlineTitle: 'Local service offline',
    offlineDescription: 'Waiting to reconnect',
    retry: 'Retry',
    feedback: 'Feedback',
    loading: 'Loading…',
    crashTitle: 'Something went wrong',
    crashDescription: 'Reload the window to recover',
    reloadApp: 'Reload',
  },
} satisfies Record<UiLocale, Record<string, string>>
