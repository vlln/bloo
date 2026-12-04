import { detectLocale, type UiLocale } from '@/lib/locale'

export const uiLocale = detectLocale

/** Generic control words for the business-free primitives in components/ui/. */
export const uiMessages = {
  zh: {
    close: '关闭', undo: '撤销', selectPlaceholder: '请选择', copy: '复制', copied: '已复制',
    artifactTitle: '产物预览', artifactLoading: '正在读取产物…', artifactEmpty: '文件内容为空',
    artifactUnavailable: '无法在应用内预览该文件', openWithSystem: '使用系统默认程序打开', openExternal: '外部打开',
  },
  en: {
    close: 'Close', undo: 'Undo', selectPlaceholder: 'Choose…', copy: 'Copy', copied: 'Copied',
    artifactTitle: 'Preview', artifactLoading: 'Loading file…', artifactEmpty: 'The file is empty',
    artifactUnavailable: 'This file cannot be previewed in the app', openWithSystem: 'Open with the default app', openExternal: 'Open externally',
  },
} satisfies Record<UiLocale, Record<string, string>>
