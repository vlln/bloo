import { detectLocale, type UiLocale } from '@/lib/locale'

export type AgentLocale = UiLocale
export const agentLocale = detectLocale

export const agentMessages = {
  zh: {
    tabIdentity: '身份', tabWorld: '世界', tabValues: '价值', tabSoul: '风格',
    justNow: '刚刚', minutesAgo: (n: number) => `${n} 分钟前`, hoursAgo: (n: number) => `${n} 小时前`,
    monthDay: (m: number, d: number) => `${m}月${d}日`,
    personaTab: (tab: string) => `人设 · ${tab}`, personaSaved: '已保存人设',
    title: '助手信息', offline: '离线', collapse: '收起助手信息', collapseHint: '收起 (⌘.)',
    defaultSummary: '常驻个人助手', persona: '人设', running: '正在执行', runningWorkers: (n: number) => `${n} 个执行器运行中`,
    memory: '记忆', openLibrary: '查看全部记忆', viewAll: '全部', lastConsolidated: (when: string) => `最近整理 ${when}`,
    recentFiles: '近期文件', openFiles: '查看全部文件', personaEditor: '助手人设', personaFiles: '人设文件', unsaved: '未保存',
    cancel: '取消', saving: '保存中', save: '保存', edit: '编辑', close: '关闭',
    discardPrompt: '有尚未保存的修改，确定放弃？', keepEditing: '继续编辑', discard: '放弃修改',
    loading: '正在读取…', empty: '内容为空',
    retry: '重试',
    memoryEmpty: '暂无记忆',
  },
  en: {
    tabIdentity: 'Identity', tabWorld: 'World', tabValues: 'Values', tabSoul: 'Style',
    justNow: 'Just now', minutesAgo: (n: number) => `${n} min ago`, hoursAgo: (n: number) => `${n} h ago`,
    monthDay: (m: number, d: number) => `${m}/${d}`,
    personaTab: (tab: string) => `Persona · ${tab}`, personaSaved: 'Persona saved',
    title: 'Assistant', offline: 'Offline', collapse: 'Hide assistant panel', collapseHint: 'Hide (⌘.)',
    defaultSummary: 'Persistent personal assistant', persona: 'Persona', running: 'Running now', runningWorkers: (n: number) => (n === 1 ? '1 worker running' : `${n} workers running`),
    memory: 'Memory', openLibrary: 'Open all memory', viewAll: 'All', lastConsolidated: (when: string) => `Last tidied ${when}`,
    recentFiles: 'Recent files', openFiles: 'Open all files', personaEditor: 'Persona', personaFiles: 'Persona files', unsaved: 'Unsaved',
    cancel: 'Cancel', saving: 'Saving', save: 'Save', edit: 'Edit', close: 'Close',
    discardPrompt: 'Discard unsaved changes?', keepEditing: 'Keep editing', discard: 'Discard',
    loading: 'Loading…', empty: 'Empty',
    retry: 'Retry',
    memoryEmpty: 'No memories yet',
  },
} as const
