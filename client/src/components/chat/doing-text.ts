import type { DoingNow } from '@/lib/gateway'
import { usageLocale, type UsageLocale } from '@/components/settings/usage-list-text'

export type DoingLocale = UsageLocale
export const doingLocale = usageLocale

/** What the dot and the line agree on: she is busy, she waits on him, she is free, or nobody knows. */
export type DoingTone = 'busy' | 'waiting' | 'idle' | 'dnd' | 'offline'

export interface DoingLine {
  tone: DoingTone
  text: string
  /** The line names work that lives in the task panel, so the panel is the place to look. */
  opensTasks: boolean
}

export const doingMessages = {
  zh: {
    offline: '未连接',
    idle: '空闲中',
    dnd: '勿扰中',
    busy: '在忙',
    thinking: '在想',
    talk: '在回你',
    check: '在做例行检查',
    notice: '在处理新进展',
    trigger: (name: string) => name ? `在跑定时任务「${name}」` : '在跑定时任务',
    usage: (name: string) => `定时任务「${name}」`,
    working: (title: string) => title ? `后台在做：${title}` : '后台在做事',
    waiting: (title: string) => title ? `等你处理：${title}` : '等你处理',
    more: (extra: number) => ` 等 ${extra + 1} 件`,
    about: (label: string, subject: string) => `${label}：${subject}`,
    using: (tool: string) => `在用 ${tool}`,
    tools: {
      search: '在搜索网页', fetch: '在看网页', read: '在看文件', write: '在写文件', shell: '在跑命令',
      remember: '在记下来', recall: '在回想', notes: '在翻笔记', usage: '在看用法', tidy: '在整理',
      dispatch: '在派活', workRead: '在看后台进展', workSend: '在跟进后台的活', tasks: '在整理任务',
      deliver: '在交付', ask: '在等你回答', send: '在发消息', schedule: '在登记定时任务',
      extensions: '在调整扩展', plan: '在列计划',
    },
  },
  en: {
    offline: 'Not connected',
    idle: 'Idle',
    dnd: 'Do not disturb',
    busy: 'Busy',
    thinking: 'Thinking',
    talk: 'Replying to you',
    check: 'Doing her routine check',
    notice: 'Handling an update',
    trigger: (name: string) => name ? `Running scheduled task “${name}”` : 'Running a scheduled task',
    usage: (name: string) => `scheduled task “${name}”`,
    working: (title: string) => title ? `In the background: ${title}` : 'Working in the background',
    waiting: (title: string) => title ? `Waiting on you: ${title}` : 'Waiting on you',
    more: (extra: number) => ` +${extra} more`,
    about: (label: string, subject: string) => `${label}: ${subject}`,
    using: (tool: string) => `Using ${tool}`,
    tools: {
      search: 'Searching the web', fetch: 'Reading a web page', read: 'Reading files', write: 'Writing a file', shell: 'Running a command',
      remember: 'Saving a memory', recall: 'Recalling', notes: 'In her notes', usage: 'Checking a usage', tidy: 'Tidying up',
      dispatch: 'Handing off work', workRead: 'Checking background work', workSend: 'Following up on background work', tasks: 'Updating tasks',
      deliver: 'Delivering', ask: 'Waiting for your answer', send: 'Sending a message', schedule: 'Setting up a scheduled task',
      extensions: 'Managing extensions', plan: 'Planning',
    },
  },
} as const

type ToolKind = keyof typeof doingMessages.zh.tools

const TOOL_KIND: Record<string, ToolKind> = {
  web_search: 'search', web_fetch: 'fetch',
  read: 'read', read_image: 'read', glob: 'read', grep: 'read',
  write: 'write', edit: 'write', apply_patch: 'write', str_replace_editor: 'write',
  bash: 'shell', pwsh: 'shell', job_output: 'shell', job_list: 'shell', job_kill: 'shell',
  remember: 'remember', recall: 'recall', note: 'notes', note_today: 'notes',
  skill: 'usage', housekeeping: 'tidy',
  work_start: 'dispatch', work_read: 'workRead', work_list: 'workRead',
  work_send: 'workSend', work_update: 'workSend', work_stop: 'workSend',
  issue_create: 'tasks', issue_update: 'tasks', issue_comment: 'tasks', issue_list: 'tasks',
  issue_promise: 'tasks', issue_withdraw_promise: 'tasks', promise: 'tasks',
  deliver: 'deliver', ask_user: 'ask', ask_user_question: 'ask', send_message: 'send',
  trigger_register: 'schedule',
  capability_register: 'extensions', extension_list: 'extensions', extension_remove: 'extensions',
  extension_revoke: 'extensions', worker_driver_register: 'extensions',
  todo_write: 'plan', create_goal: 'plan', update_goal: 'plan',
}

export function toolKind(tool: string): ToolKind | null {
  if (TOOL_KIND[tool]) return TOOL_KIND[tool]
  return tool.startsWith('terminal_') ? 'shell' : null
}

/**
 * The line under her name. `now` is what the host says she is doing; the rest is what this page knows
 * by itself: whether it reaches her at all, do-not-disturb, and a message it has just sent.
 */
export function describeDoing(
  { connected, dnd = false, sending = false, busy = false, now }: {
    connected: boolean; dnd?: boolean; sending?: boolean; busy?: boolean; now?: DoingNow | null
  },
  locale: DoingLocale,
): DoingLine {
  const text = doingMessages[locale]
  const line = (tone: DoingTone, value: string, opensTasks = false): DoingLine => ({ tone, text: value, opensTasks })
  if (!connected) return line('offline', text.offline)
  const state = now?.state ?? 'idle'
  if (now && state === 'tool') {
    const kind = toolKind(now.tool ?? '')
    const label = kind ? text.tools[kind] : text.using(now.tool || '?')
    const head = now.subject ? text.about(label, now.subject) : label
    return line(kind === 'ask' ? 'waiting' : 'busy', now.cause === 'trigger' && now.usage ? `${head} · ${text.usage(now.usageName ?? now.usage)}` : head)
  }
  if (now && state === 'thinking') {
    if (now.cause === 'trigger') return line('busy', text.trigger(now.usageName ?? now.usage ?? now.trigger ?? ''))
    return line('busy', now.cause ? text[now.cause] : text.thinking)
  }
  // Her answer to a message just sent is on its way before the next poll says so.
  if (sending) return line('busy', text.talk)
  if (now && state === 'working') {
    const extra = Math.max(0, now.activeTasks - 1)
    return line('busy', `${text.working(now.task?.title ?? '')}${extra ? text.more(extra) : ''}`, true)
  }
  if (now && state === 'waiting') {
    const extra = Math.max(0, now.waitingTasks - 1)
    return line('waiting', `${text.waiting(now.task?.title ?? '')}${extra ? text.more(extra) : ''}`, true)
  }
  if (!now && busy) return line('busy', text.busy)
  return dnd ? line('dnd', text.dnd) : line('idle', text.idle)
}
