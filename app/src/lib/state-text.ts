import { detectLocale, type UiLocale } from '@/lib/locale'

export const stateLocale = detectLocale

export const stateMessages = {
  zh: {
    offlineTitle: '本地服务已离线',
    offlineDescription: '正在等待服务恢复连接',
    retry: '重试',
    feedback: '反馈问题',
    loading: '加载中…',
    crashTitle: '界面出现异常',
    crashDescription: '可以重新加载窗口恢复使用',
    reloadApp: '重新加载',
  },
  en: {
    offlineTitle: 'Local service offline',
    offlineDescription: 'Waiting for the local service to reconnect',
    retry: 'Retry',
    feedback: 'Feedback',
    loading: 'Loading…',
    crashTitle: 'Something went wrong',
    crashDescription: 'Reload the window to recover',
    reloadApp: 'Reload',
  },
} satisfies Record<UiLocale, Record<string, string>>
