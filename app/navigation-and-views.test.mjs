import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite
let App
let PrimaryNav
let AgentInfoPanel
let GoalsView
let formatScheduleRrule
let resolveGoalSelection
let SettingsView
let MessageStream
let groupMessages
let shouldShowTimeDivider
let SetupScreen
let TopBar
let RichCard
let buildWidgetSrcDoc
let isAllowedWidgetOpenUri
let clampWidgetHeight

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true } })
  ;({ App } = await vite.ssrLoadModule('/src/App.tsx'))
  ;({ PrimaryNav } = await vite.ssrLoadModule('/src/components/nav/PrimaryNav.tsx'))
  ;({ AgentInfoPanel } = await vite.ssrLoadModule('/src/components/agent/AgentInfoPanel.tsx'))
  ;({ GoalsView, formatScheduleRrule, resolveGoalSelection } = await vite.ssrLoadModule('/src/components/goals/GoalsView.tsx'))
  ;({ SettingsView } = await vite.ssrLoadModule('/src/components/settings/SettingsView.tsx'))
  ;({ MessageStream, groupMessages, shouldShowTimeDivider } = await vite.ssrLoadModule('/src/components/chat/MessageStream.tsx'))
  ;({ SetupScreen } = await vite.ssrLoadModule('/src/components/setup/SetupScreen.tsx'))
  ;({ TopBar } = await vite.ssrLoadModule('/src/components/chat/TopBar.tsx'))
  ;({ RichCard } = await vite.ssrLoadModule('/src/components/chat/RichCard.tsx'))
  ;({ buildWidgetSrcDoc, isAllowedWidgetOpenUri, clampWidgetHeight } = await vite.ssrLoadModule('/src/components/chat/HtmlWidgetFrame.tsx'))
})

after(async () => { await vite?.close() })

test('PrimaryNav renders L1 Chat, Goals, Settings and unread corner badge when away from chat', () => {
  const html = renderToStaticMarkup(React.createElement(PrimaryNav, {
    active: 'goals',
    onSelect: () => {},
    hasUnreadChat: true,
    hasPendingApproval: false,
    isTauri: true,
  }))
  assert.match(html, /aria-label="对话"/)
  assert.match(html, /aria-label="目标" aria-current="page"/)
  assert.match(html, /aria-label="资源库" title="资源库 \(⌘3\)"/)
  assert.match(html, /aria-label="设置"/)
  assert.match(html, /bg-\[var\(--accent-primary\)\]/)
})

test('AgentInfoPanel hides running workers block when empty and renders Memory without heavy DND card', () => {
  const emptyWorkers = renderToStaticMarkup(React.createElement(AgentInfoPanel, {
    personaName: '鲸鱼娘',
    connected: true,
    onClose: () => {},
    workers: [],
  }))
  assert.doesNotMatch(emptyWorkers, /勿扰模式/)
  assert.match(emptyWorkers, /aria-label="记忆"/)
  assert.doesNotMatch(emptyWorkers, /正在执行/)

  const withWorker = renderToStaticMarkup(React.createElement(AgentInfoPanel, {
    personaName: '鲸鱼娘',
    connected: true,
    onClose: () => {},
    workers: [{ id: 'w1', name: 'Local Runner', status: 'running', currentTask: 'Running tests' }],
  }))
  assert.match(withWorker, /正在执行/)
  assert.match(withWorker, /Local Runner/)
})

test('AgentInfoPanel memory is a summary card that hands off to the Library with the last consolidation time', () => {
  const recent = new Date(Date.now() - 5 * 60_000).toISOString()
  const html = renderToStaticMarkup(React.createElement(AgentInfoPanel, {
    personaName: '鲸鱼娘',
    connected: true,
    onClose: () => {},
    workers: [],
    routines: [{ name: 'memory:capture', lastRunAt: recent }, { name: 'heartbeat', lastRunAt: new Date().toISOString() }],
    onOpenLibrary: () => {},
  }))
  assert.match(html, /在资源库中查看/)
  assert.match(html, /最近整理 5 分钟前/)
  assert.doesNotMatch(html, /查看记忆库/)
  const never = renderToStaticMarkup(React.createElement(AgentInfoPanel, { personaName: '鲸鱼娘', connected: true, onClose: () => {}, workers: [] }))
  assert.doesNotMatch(never, /最近整理/)
})

test('GoalsView renders clean empty state when no goals exist', () => {
  const html = renderToStaticMarkup(React.createElement(GoalsView, {
    connected: true,
    selectedGoalId: null,
    onSelectGoal: () => {},
    onOpenPath: () => {},
  }))
  // 首帧永远是加载态：数据未返回前不得渲染空态标题或引导文案，只能有「正在读取…」。
  assert.doesNotMatch(html, /暂无目标|No goals yet/)
  assert.doesNotMatch(html, /目标与定时会自动汇集到这里/)
  assert.match(html, /正在读取…|Loading…/)
})

test('SettingsView renders 3 plain-language categories without 0.x legacy clutter', () => {
  const appearance = renderToStaticMarkup(React.createElement(SettingsView, {
    category: 'appearance',
    onSelectCategory: () => {},
    connected: true,
    gatewayStatus: null,
    colorMode: 'system',
    onChangeColorMode: () => {},
    palette: 'arctic',
    onSelectPalette: () => {},
    onSetWorkKey: () => {},
  }))
  assert.match(appearance, /通用与外观/)
  assert.match(appearance, /通道/)
  assert.match(appearance, /能力与安全/)
  assert.match(appearance, /跟随系统/)
  assert.doesNotMatch(appearance, /夜间整理|宿主配对|还没有用法/)

  const channels = renderToStaticMarkup(React.createElement(SettingsView, {
    category: 'channels',
    onSelectCategory: () => {},
    connected: true,
    gatewayStatus: { ok: true, channels: [{ id: 'pet', kind: 'local', status: 'online' }], workers: [] },
    colorMode: 'light',
    onChangeColorMode: () => {},
    palette: 'arctic',
    onSelectPalette: () => {},
    onSetWorkKey: () => {},
  }))
  assert.match(channels, /桌面通道/)
  assert.match(channels, /桌宠/)
  assert.match(channels, /飞书/)
})

test('MessageStream renders unread divider and minimal breathing bubble when busy', () => {
  const html = renderToStaticMarkup(React.createElement(MessageStream, {
    messages: [
      { id: 'm1', role: 'user', text: 'hi', at: '2026-11-29T00:00:00Z' },
      { id: 'm2', role: 'assistant', text: '在呢', at: '2026-11-29T00:00:05Z' },
    ],
    connected: true,
    busy: true,
    personaName: '鲸鱼娘',
    highlightedCardId: null,
    firstUnreadId: 'm2',
    unreadCount: 1,
    onRetryConnect: () => {},
    onCardAction: () => {},
  }))
  assert.match(html, /(以下为新消息|New messages)/)
  assert.match(html, /animate-breathe/)
})

test('MessageStream renders inline retry button on failed user bubble and SetupScreen fills full viewport', () => {
  const failed = renderToStaticMarkup(React.createElement(MessageStream, {
    messages: [
      { id: 'u1', role: 'user', text: 'hello', at: '2026-11-29T00:00:00Z', sendState: 'failed' },
    ],
    connected: true,
    busy: false,
    personaName: '鲸鱼娘',
    highlightedCardId: null,
    onRetrySend: () => {},
    onRetryConnect: () => {},
    onCardAction: () => {},
  }))
  assert.match(failed, /text-\[var\(--status-danger\)\]/)

  const setup = renderToStaticMarkup(React.createElement(SetupScreen, {}))
  assert.match(setup, /h-screen w-screen/)
  assert.match(setup, /正在准备鲸鱼娘/)
})

test('MessageStream renders centered system interaction notice and breaks assistant bubble merge', () => {
  const html = renderToStaticMarkup(React.createElement(MessageStream, {
    messages: [
      { id: 'a1', role: 'assistant', text: '上一句', at: '2026-11-29T00:00:00Z' },
      { id: 's1', role: 'system', text: '你戳了戳鲸鱼娘', at: '2026-11-29T00:00:05Z' },
      { id: 'a2', role: 'assistant', text: '干嘛戳我', at: '2026-11-29T00:00:08Z' },
    ],
    connected: true,
    busy: false,
    personaName: '鲸鱼娘',
    highlightedCardId: null,
    onRetryConnect: () => {},
    onCardAction: () => {},
  }))
  assert.match(html, /你戳了戳鲸鱼娘/)
  assert.equal((html.match(/glass-surface rounded-\[16px\]/g) || []).length, 2)
})

test('App renders without hook-order violations before early boot return', () => {
  const src = readFileSync(new URL('./src/App.tsx', import.meta.url), 'utf8')
  const bootReturnIdx = src.indexOf('return <SetupScreen')
  assert.ok(bootReturnIdx > 0, 'App.tsx should contain early boot return')
  const afterBootReturn = src.slice(bootReturnIdx)
  assert.doesNotMatch(afterBootReturn, /\b(?:React\.)?use(?:State|Effect|Memo|Callback|Ref|LayoutEffect|Reducer)\s*\(/,
    'No React hooks may appear after early return in App.tsx')
  const html = renderToStaticMarkup(React.createElement(App, {}))
  assert.match(html, /aria-label="主导航"/)
  assert.match(html, /鲸鱼娘/)
})

test('AgentInfoPanel renders persona card & recentFiles, and SettingsView renders routines/skills/hostUrl', async () => {
  const panel = renderToStaticMarkup(React.createElement(AgentInfoPanel, {
    personaName: '鲸鱼娘',
    connected: true,
    dnd: false,
    onToggleDnd: () => {},
    onClose: () => {},
    workers: [],
    recentFiles: [{ id: 'f1', name: 'report.md', pathOrUrl: '/tmp/report.md', kind: 'file' }],
  }))
  assert.match(panel, /人设/)
  assert.match(panel, /近期文件/)
  assert.match(panel, /report\.md/)

  const caps = renderToStaticMarkup(React.createElement(SettingsView, {
    category: 'capabilities',
    onSelectCategory: () => {},
    connected: true,
    gatewayStatus: {
      ok: true,
      channels: [],
      workers: [],
      routines: [{ name: 'memory:capture', running: false, lastStatus: 'ok' }],
      skills: [{ id: 'im', name: 'im', description: 'Send IM messages', path: '/p/skills/im/SKILL.md' }],
      hostUrl: 'http://127.0.0.1:54380/?token=test',
    },
    colorMode: 'system',
    onChangeColorMode: () => {},
    palette: 'arctic',
    onSelectPalette: () => {},
    onSetWorkKey: () => {},
    onOpenSkill: () => {},
    activities: [
      { id: 'routine:memory:capture', kind: 'routine', key: 'memory:capture', owner: { kind: 'system' }, title: '记忆即时沉淀', description: '', enabled: true, toggle: 'routine', status: 'idle', lastRunAt: null, nextRunAt: null },
      { id: 'routine:heartbeat', kind: 'routine', key: 'heartbeat', owner: { kind: 'system' }, title: '心跳', description: '安静半小时后给她一次自主响应的机会', enabled: false, toggle: 'routine', status: 'idle', lastRunAt: null, nextRunAt: null },
      { id: 'schedule:s1', kind: 'schedule', key: 's1', owner: { kind: 'goal', id: 'g1', title: '周报' }, title: '晨报', description: 'FREQ=DAILY', enabled: true, toggle: 'schedule', status: 'idle', lastRunAt: null, nextRunAt: '2026-12-04T00:00:00Z' },
      { id: 'worker:w0', kind: 'worker', key: 'w0', owner: { kind: 'head' }, title: '已结束的执行器', description: '', enabled: true, toggle: null, status: 'done', lastRunAt: null, nextRunAt: null },
    ],
  }))
  assert.match(caps, /后台活动/)
  assert.match(caps, /aria-label="记忆即时沉淀开关"/)
  assert.match(caps, /aria-label="心跳开关"/, 'titles come from host registration metadata, not a frontend name map')
  assert.match(caps, /定时任务 1 项/, 'goal-owned schedules fold into one row so the page stays short')
  assert.doesNotMatch(caps, /已结束的执行器/)
  assert.match(caps, /已装配 1 项技能/)
  assert.match(caps, /aria-label="查看技能 im"/)
  const { ReadingModal } = await vite.ssrLoadModule('/src/components/ui/reading-modal.tsx')
  const skillHtml = renderToStaticMarkup(React.createElement(ReadingModal, {
    title: 'im', subtitle: 'Send IM messages', loading: false, loadingText: '…', content: '# IM\n\nRead one reference.', markdown: true, emptyText: '空', onClose: () => {},
  }))
  assert.match(skillHtml, /role="dialog"[^>]*aria-label="im"/)
  assert.match(skillHtml, /Read one reference/)
  assert.doesNotMatch(skillHtml, /textarea|编辑/, 'skill preview is read-only')
  assert.match(caps, /DSH 后台控制台/)
  assert.equal(
    formatScheduleRrule('DTSTART;TZID=America/Los_Angeles:20261130T080000\nRRULE:FREQ=DAILY'),
    '每天 08:00',
  )
})

test('resolveGoalSelection satisfies 4-cell data truth table with zero dead-end states', () => {
  const routine = { goal_id: 'g_r', slug: 'r', title: 'R', status: 'active', schedule_count: 1 }
  const active = { goal_id: 'g_a', slug: 'a', title: 'A', status: 'active', schedule_count: 0 }
  const done = { goal_id: 'g_d', slug: 'd', title: 'D', status: 'done', schedule_count: 0 }
  const sch = [{ id: 's1', goal_id: 'g_r', goal_title: 'R' }]

  const cases = [
    { name: '0 active, 0 done, 0 schedules -> null', goals: [], schedules: [], current: null, want: null },
    { name: '0 active, >0 done -> first done goal', goals: [done], schedules: [], current: null, want: { kind: 'goal', id: 'g_d' } },
    { name: '0 active, >0 done -> schedules reversible', goals: [done], schedules: [], current: { kind: 'schedules' }, want: { kind: 'schedules' } },
    { name: '0 active, >0 done -> back to done goal', goals: [done], schedules: [], current: { kind: 'goal', id: 'g_d' }, want: { kind: 'goal', id: 'g_d' } },
    { name: '>0 active, 0 done -> prefers routine active', goals: [active, routine], schedules: sch, current: null, want: { kind: 'goal', id: 'g_r' } },
    { name: '>0 active, >0 done -> keeps explicit done selection', goals: [active, done], schedules: [], current: { kind: 'goal', id: 'g_d' }, want: { kind: 'goal', id: 'g_d' } },
    { name: '>0 active, >0 done -> deleted selection falls back to active', goals: [active, done], schedules: [], current: { kind: 'goal', id: 'deleted' }, want: { kind: 'goal', id: 'g_a' } },
  ]
  for (const tc of cases) {
    assert.deepEqual(resolveGoalSelection(tc.goals, tc.schedules, tc.current), tc.want, tc.name)
  }
})

test('groupMessages & shouldShowTimeDivider table-driven boundary probes', () => {
  const groupCases = [
    {
      name: 'same-turn replies within 5m merge',
      msgs: [
        { id: 'a1', role: 'assistant', text: '第一句', at: '2026-12-02T10:00:00Z', turnId: 't-1' },
        { id: 'a2', role: 'assistant', text: '第二句', at: '2026-12-02T10:02:00Z', turnId: 't-1' },
      ],
      wantGroups: 1,
    },
    {
      name: 'different turns within 1m stay separate',
      msgs: [
        { id: 'a1', role: 'assistant', text: '上海天气晴', at: '2026-12-02T10:00:00Z', turnId: 't-1' },
        { id: 'a2', role: 'assistant', text: '欸，在呢', at: '2026-12-02T10:01:00Z', turnId: 't-2' },
      ],
      wantGroups: 2,
    },
    {
      name: 'proactive scheduled/event pushes always stand alone',
      msgs: [
        { id: 'a1', role: 'assistant', text: '早报推送', at: '2026-12-02T10:00:00Z', proactive: true },
        { id: 'a2', role: 'assistant', text: '另一条提醒', at: '2026-12-02T10:01:00Z', proactive: true },
      ],
      wantGroups: 2,
    },
    {
      name: 'quoted replies break merges',
      msgs: [
        { id: 'a1', role: 'assistant', text: '普通回复', at: '2026-12-02T10:00:00Z' },
        { id: 'a2', role: 'assistant', text: '引用回复', at: '2026-12-02T10:01:00Z', replyTo: { envelopeId: 'u1' } },
      ],
      wantGroups: 2,
    },
  ]
  for (const tc of groupCases) {
    assert.equal(groupMessages(tc.msgs).length, tc.wantGroups, tc.name)
  }

  const dividerCases = [
    { name: '29m same day -> false', prev: '2026-12-02T10:00:00', curr: '2026-12-02T10:29:00', want: false },
    { name: '30m same day -> true', prev: '2026-12-02T10:00:00', curr: '2026-12-02T10:30:00', want: true },
    { name: '10m cross day -> true', prev: '2026-12-01T23:55:00', curr: '2026-12-02T00:05:00', want: true },
  ]
  for (const tc of dividerCases) {
    assert.equal(shouldShowTimeDivider(tc.prev, tc.curr), tc.want, tc.name)
  }
})

test('TopBar shows running Worker capsule only when background workers are active', () => {
  const idleHtml = renderToStaticMarkup(React.createElement(TopBar, {
    personaName: '鲸鱼娘',
    connected: true,
    coreState: 'idle',
    pendingCount: 0,
    workers: [],
    inspectorOpen: false,
    onJumpToPending: () => {},
    onToggleInspector: () => {},
  }))
  assert.doesNotMatch(idleHtml, /后台运行中/)

  const runningHtml = renderToStaticMarkup(React.createElement(TopBar, {
    personaName: '鲸鱼娘',
    connected: true,
    coreState: 'idle',
    pendingCount: 0,
    workers: [
      { worker_id: 'wrk_1', status: 'running', running: true, prompt_preview: '整理周报' },
      { worker_id: 'wrk_2', status: 'done', running: false, prompt_preview: '历史任务' },
    ],
    inspectorOpen: false,
    onJumpToPending: () => {},
    onToggleInspector: () => {},
  }))
  assert.match(runningHtml, /1 后台运行中/)
})

test('RichCard mode=html renders strict sandbox iframe without allow-same-origin and enforces widget security helpers', () => {
  const html = renderToStaticMarkup(React.createElement(RichCard, {
    card: {
      card_id: 'card_html_1',
      mode: 'html',
      title: '交互式清单',
      summary: '发布前检查项',
      status: 'active',
      html: '<button onclick="window.whale.submit({ ok: true })">Done</button>',
      height: 320,
      state: { done: false },
      created_at: '2026-12-03T00:00:00Z',
      updated_at: '2026-12-03T00:00:00Z',
    },
  }))
  assert.match(html, /sandbox="allow-scripts"/)
  assert.doesNotMatch(html, /allow-same-origin/)
  assert.match(html, /referrerPolicy="no-referrer"|referrerpolicy="no-referrer"/i)
  assert.match(html, /aria-label="展开视图"/)

  const srcDoc = buildWidgetSrcDoc({
    cardId: 'card_html_1',
    html: '<p>Hello</p>',
    initialState: { x: 1 },
  })
  assert.match(srcDoc, /Content-Security-Policy/)
  assert.match(srcDoc, /default-src &#39;none&#39;|default-src 'none'/)
  assert.match(srcDoc, /window\.whale\s*=/)
  assert.match(srcDoc, /--bg-surface/)

  assert.equal(isAllowedWidgetOpenUri('https://example.com'), true)
  assert.equal(isAllowedWidgetOpenUri('app://goals/g1'), true)
  assert.equal(isAllowedWidgetOpenUri('/tmp/report.md'), true)
  assert.equal(isAllowedWidgetOpenUri('javascript:alert(1)'), false)
  assert.equal(isAllowedWidgetOpenUri('data:text/html,hi'), false)
  assert.equal(clampWidgetHeight(50), 120)
  assert.equal(clampWidgetHeight(900), 560)
})
