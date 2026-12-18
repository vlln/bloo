import { detectLocale, type UiLocale } from '@/lib/locale'

export const petLocale = detectLocale

export const petMessages = {
  zh: {
    defaultPersonaName: '蓝莓鲸', inputPlaceholder: '说点什么…', send: '发送',
    loadingFailed: '桌宠加载失败', retry: '重试', cancel: '取消', sending: '正在发送…',
    textFailed: '消息未确认', filesFailed: '文件未确认', sent: '已收到', open: '打开主窗口',
    restored: '上次投递待确认', storageError: '待发内容未能保存',
    fileCount: '共 {n} 个文件', queued: '另有 {n} 项排队', cancelFile: '取消这份', cancelBatch: '取消这批',
    dndPending: '正在同步勿扰设置…', dndFailed: '勿扰设置未确认', dndOn: '勿扰已开启', dndOff: '勿扰已关闭',
    hitRetry: '点击区域更新失败，请移开鼠标再试',
  },
  en: {
    defaultPersonaName: 'Bloo', inputPlaceholder: 'Say something…', send: 'Send',
    loadingFailed: 'Could not load Bloo', retry: 'Retry', cancel: 'Cancel', sending: 'Sending…',
    textFailed: 'Message unconfirmed', filesFailed: 'Files unconfirmed', sent: 'Received', open: 'Open main window',
    restored: 'Pending from last session', storageError: 'Could not save queue',
    fileCount: '{n} files', queued: '{n} queued', cancelFile: 'Cancel file', cancelBatch: 'Cancel batch',
    dndPending: 'Syncing Do Not Disturb…', dndFailed: 'Do Not Disturb unconfirmed', dndOn: 'Do Not Disturb on', dndOff: 'Do Not Disturb off',
    hitRetry: 'Click area update failed. Move the pointer away and back to retry.',
  },
} satisfies Record<UiLocale, Record<string, string>>
