import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, TopBar, text
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  ;({ TopBar } = await vite.ssrLoadModule('/src/components/chat/TopBar.tsx'))
  text = await vite.ssrLoadModule('/src/components/chat/doing-text.ts')
})
after(async () => { await vite?.close() })

// The shapes `GET /whale/work` returns as `now` (lib/doing-now.mjs:snapshot).
const idle = { state: 'idle', activeTasks: 0, waitingTasks: 0 }
const line = (now, locale = 'zh', extra = {}) => text.describeDoing({ connected: true, now, ...extra }, locale)
const bar = (doing, props = {}) => renderToStaticMarkup(createElement(TopBar, {
  personaName: '鲸鱼娘', connected: true, coreState: 'idle', doing, pendingCount: 0, dnd: false, workMode: false, settingsOpen: false,
  dark: false, onJumpToPending() {}, onToggleDnd() {}, onToggleWorkMode() {}, onToggleSettings() {}, onToggleTheme() {}, ...props,
}))

test('her own turn reads as what she is doing, with the tool and what it is about', () => {
  const search = { state: 'tool', cause: 'talk', tool: 'web_search', subject: '东京 明天 天气', activeTasks: 0, waitingTasks: 0 }
  assert.deepEqual(line(search), { tone: 'busy', text: '在搜索网页：东京 明天 天气', opensTasks: false })
  assert.equal(line(search, 'en').text, 'Searching the web: 东京 明天 天气')
  assert.equal(line({ ...idle, state: 'tool', tool: 'bash' }).text, '在跑命令')
  assert.equal(line({ ...idle, state: 'tool', tool: 'terminal_send' }, 'en').text, 'Running a command')
  // A tool this page has no word for is still named rather than hidden.
  assert.equal(line({ ...idle, state: 'tool', tool: 'office_render' }).text, '在用 office_render')
  assert.equal(line({ ...idle, state: 'tool', tool: 'office_render' }, 'en').text, 'Using office_render')
  // Asking him something is a call in flight too, but it is him she is waiting on.
  assert.deepEqual(line({ ...idle, state: 'tool', tool: 'ask_user' }), { tone: 'waiting', text: '在等你回答', opensTasks: false })

  assert.equal(line({ ...idle, state: 'thinking', cause: 'talk' }).text, '在回你')
  assert.equal(line({ ...idle, state: 'thinking', cause: 'talk' }, 'en').text, 'Replying to you')
  assert.equal(line({ ...idle, state: 'thinking', cause: 'check' }, 'en').text, 'Doing her routine check')
  assert.equal(line({ ...idle, state: 'thinking', cause: 'notice' }).text, '在处理新进展')
  assert.equal(line({ ...idle, state: 'thinking' }).text, '在想')
})

test('a scheduled usage is named while it runs', () => {
  const run = { ...idle, state: 'thinking', cause: 'trigger', trigger: 'nightly', usage: 'nightly-cleanup' }
  assert.equal(line(run).text, '在跑用法「nightly-cleanup」')
  assert.equal(line(run, 'en').text, 'Running routine “nightly-cleanup”')
  // The host adds the name he sees in the usage list when it knows it.
  assert.equal(line({ ...run, usageName: '夜间清理' }).text, '在跑用法「夜间清理」')
  assert.equal(line({ ...run, usageName: '夜间清理', state: 'tool', tool: 'housekeeping' }, 'en').text, 'Tidying up · routine “夜间清理”')
  assert.equal(line({ ...run, usage: undefined }).text, '在跑用法「nightly」')
  assert.equal(line({ ...run, state: 'tool', tool: 'housekeeping' }).text, '在整理 · 用法「nightly-cleanup」')
  assert.equal(line({ ...run, state: 'tool', tool: 'note', subject: 'ideas.md' }, 'en').text, 'In her notes: ideas.md · routine “nightly-cleanup”')
})

test('between her turns it names the background work, then what waits on him, and points at the task panel', () => {
  const working = { state: 'working', task: { id: 't1', title: '整理发布说明' }, activeTasks: 3, waitingTasks: 1 }
  assert.deepEqual(line(working), { tone: 'busy', text: '后台在做：整理发布说明 等 3 件', opensTasks: true })
  assert.equal(line(working, 'en').text, 'In the background: 整理发布说明 +2 more')
  assert.equal(line({ ...working, activeTasks: 1 }).text, '后台在做：整理发布说明')
  const waiting = { state: 'waiting', task: { id: 't3', title: '订会议室' }, activeTasks: 0, waitingTasks: 1 }
  assert.deepEqual(line(waiting), { tone: 'waiting', text: '等你处理：订会议室', opensTasks: true })
  assert.equal(line({ ...waiting, waitingTasks: 2 }, 'en').text, 'Waiting on you: 订会议室 +1 more')
  assert.equal(line({ state: 'working', activeTasks: 1, waitingTasks: 0 }, 'en').text, 'Working in the background')
})

test('what the page knows by itself: no connection, do-not-disturb, a message just sent, a host without the line', () => {
  assert.deepEqual(text.describeDoing({ connected: false, now: { ...idle, state: 'thinking', cause: 'talk' } }, 'zh'), { tone: 'offline', text: '未连接', opensTasks: false })
  assert.equal(text.describeDoing({ connected: false }, 'en').text, 'Not connected')
  assert.deepEqual(line(idle), { tone: 'idle', text: '空闲中', opensTasks: false })
  assert.equal(line(idle, 'en').text, 'Idle')
  assert.deepEqual(line(idle, 'zh', { dnd: true }), { tone: 'dnd', text: '勿扰中', opensTasks: false })
  // Do-not-disturb silences her notices; it does not hide that she is working.
  assert.equal(line({ ...idle, state: 'thinking', cause: 'talk' }, 'en', { dnd: true }).text, 'Replying to you')
  assert.equal(line(idle, 'zh', { sending: true }).text, '在回你')
  assert.equal(line({ state: 'working', task: { title: 'x' }, activeTasks: 1, waitingTasks: 0 }, 'zh', { sending: true }).text, '在回你')
  // An older host sends no `now`: fall back to the presence it does send.
  assert.equal(line(undefined, 'en', { busy: true }).text, 'Busy')
  assert.equal(line(null, 'zh').text, '空闲中')
})

test('Chinese and English say the same things', () => {
  const keys = (value, prefix = '') => Object.entries(value).flatMap(([key, item]) =>
    item && typeof item === 'object' ? keys(item, `${prefix}${key}.`) : [`${prefix}${key}`])
  assert.deepEqual(keys(text.doingMessages.en), keys(text.doingMessages.zh))
  assert.equal(text.doingLocale('en-US'), 'en')
  assert.equal(text.doingLocale('zh-CN'), 'zh')
  for (const tool of ['remember', 'recall', 'note', 'skill', 'housekeeping', 'work_start', 'work_read', 'issue_create', 'deliver', 'trigger_register', 'web_search', 'read', 'edit']) {
    assert.ok(text.toolKind(tool), tool)
  }
})

test('the line sits next to her name as a compact status pill with full tooltip, and opens the task panel only when needed', () => {
  const plain = bar(line({ ...idle, state: 'tool', tool: 'web_search', subject: '东京天气' }), { coreState: 'working', activity: 'browsing' })
  assert.match(plain, /鲸鱼娘<\/span><span data-doing="busy" role="status" title="在搜索网页：东京天气"[^>]*>.*搜索中.*<\/span>/)
  const task = bar(line({ state: 'working', task: { id: 't1', title: '整理发布说明' }, activeTasks: 1, waitingTasks: 0 }, 'en'), { coreState: 'working' })
  assert.match(task, /鲸鱼娘<\/span><button type="button" data-doing="busy" role="status" title="In the background: 整理发布说明"[^>]*>.*处理中.*<\/button>/)
  // With the panel already open there is nothing to open.
  assert.match(bar(line({ state: 'waiting', task: { title: '订会议室' }, activeTasks: 0, waitingTasks: 1 }), { workMode: true, coreState: 'waiting_user' }), /<span data-doing="waiting" role="status" title="等你处理：订会议室"[^>]*>.*等你确认.*<\/span>/)
  assert.doesNotMatch(bar(undefined), /data-doing/)
})
