import { detectLocale, type UiLocale } from '@/lib/locale'

export type GoalsLocale = UiLocale
export const goalsLocale = detectLocale

export const goalsMessages = {
  zh: {
    retry: '重试',
    loading: '正在读取…',
    emptyTitle: '暂无目标',
    toastDone: '已标为完成',
    toastReopen: '已重新打开',
    toastStatusFailed: '状态更新失败',
    toastSchedulePaused: '已暂停定时任务',
    toastScheduleResumed: '已恢复定时任务',
    toastScheduleToggleFailed: '定时状态更新失败',
    toastScheduleDeleted: '已删除定时任务',
    toastScheduleDeleteFailed: '删除定时任务失败',
    selectHint: '选择左侧目标查看详情',
  },
  en: {
    retry: 'Retry',
    loading: 'Loading…',
    emptyTitle: 'No goals yet',
    toastDone: 'Marked as done',
    toastReopen: 'Reopened',
    toastStatusFailed: 'Could not update status',
    toastSchedulePaused: 'Schedule paused',
    toastScheduleResumed: 'Schedule resumed',
    toastScheduleToggleFailed: 'Could not update schedule',
    toastScheduleDeleted: 'Schedule deleted',
    toastScheduleDeleteFailed: 'Could not delete schedule',
    selectHint: 'Pick a goal on the left to see details',
  },
} as const
