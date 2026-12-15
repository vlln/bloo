import { detectLocale, type UiLocale } from '@/lib/locale'

export const skillsLocale = detectLocale

export const skillsMessages = {
  zh: { loading: '正在读取技能…', empty: '这个技能没有正文', reveal: '在 Finder 中显示', viewSource: '查看源文件', hideSource: '收起源文件' },
  en: { loading: 'Loading skill…', empty: 'This skill has no body', reveal: 'Show in Finder', viewSource: 'View source', hideSource: 'Hide source' },
} satisfies Record<UiLocale, Record<string, string>>
