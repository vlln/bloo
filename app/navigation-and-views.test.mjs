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
const esc = (text) => new RegExp(String(text).replace(/&/g, '&amp;').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
let groupMessages
let settingsText
let goalsText
let aw
let nw
let sw
let cw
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
  settingsText = await vite.ssrLoadModule('/src/components/settings/settings-text.ts')
  goalsText = await vite.ssrLoadModule('/src/components/goals/goals-text.ts')
  { const m = await vite.ssrLoadModule('/src/components/agent/agent-text.ts'); aw = m.agentMessages[m.agentLocale()] }
  { const m = await vite.ssrLoadModule('/src/components/chat/chat-text.ts'); cw = m.chatMessages[m.chatLocale()] }
  { const m = await vite.ssrLoadModule('/src/components/nav/nav-text.ts'); nw = m.navMessages[m.navLocale()] }
  { const m = await vite.ssrLoadModule('/src/components/setup/setup-text.ts'); sw = m.setupMessages[m.setupLocale()] }
  ;({ MessageStream } = await vite.ssrLoadModule('/src/components/chat/MessageStream.tsx'))
  ;({ groupMessages, shouldShowTimeDivider } = await vite.ssrLoadModule('/src/components/chat/message-model.ts'))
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
  assert.match(html, esc(`aria-label="${nw.chat}"`))
  assert.match(html, esc(`aria-label="${nw.feed}" title="${nw.feed} (⌘2)"`))
  assert.match(html, esc(`aria-label="${nw.goals}" aria-current="page" title="${nw.goals} (⌘3)"`))
  assert.match(html, esc(`aria-label="${nw.files}" title="${nw.files} (⌘4)"`))
  assert.match(html, esc(`aria-label="${nw.memory}" title="${nw.memory} (⌘6)"`))
  assert.match(html, esc(`aria-label="${nw.agents}" title="${nw.agents} (⌘7)"`))
  assert.doesNotMatch(html, esc(`aria-label="${nw.notes}"`), '「笔记」 stays hidden until a note library is mounted')
  const withNotes = renderToStaticMarkup(React.createElement(PrimaryNav, { active: 'chat', onSelect: () => {}, showNotes: true }))
  assert.match(withNotes, esc(`aria-label="${nw.notes}" title="${nw.notes} (⌘5)"`))
  assert.match(html, esc(`aria-label="${nw.settings}"`))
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
  assert.match(emptyWorkers, esc(`aria-label="${aw.memory}"`))
  assert.doesNotMatch(emptyWorkers, esc(aw.running))

  const withWorker = renderToStaticMarkup(React.createElement(AgentInfoPanel, {
    personaName: '鲸鱼娘',
    connected: true,
    onClose: () => {},
    workers: [{ id: 'w1', name: 'Local Runner', status: 'running', currentTask: 'Running tests' }],
  }))
  assert.match(withWorker, esc(aw.running))
  assert.match(withWorker, esc(aw.runningWorkers(1)), 'a one-line summary; the list and stopping live in 「后台」')
  assert.doesNotMatch(withWorker, /Local Runner/)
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
  assert.match(html, esc(aw.openLibrary))
  assert.match(html, esc(aw.lastConsolidated(aw.minutesAgo(5))))
  assert.doesNotMatch(html, /查看记忆库/)
  const never = renderToStaticMarkup(React.createElement(AgentInfoPanel, { personaName: '鲸鱼娘', connected: true, onClose: () => {}, workers: [] }))
  assert.doesNotMatch(never, esc(aw.lastConsolidated('').trim()))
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
  const t = settingsText.settingsMessages[settingsText.settingsLocale()]
  for (const label of [t.catAppearance, t.catChannels, t.catCapabilities, t.system]) assert.match(appearance, esc(label))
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
  for (const label of [t.desktopChannels, t.pet, t.feishu]) assert.match(channels, esc(label))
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
  assert.match(setup, esc(sw.title))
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
  assert.match(html, esc(`aria-label="${nw.primary}"`))
  assert.match(html, esc(cw.defaultPersonaName))
})

test('AgentInfoPanel renders persona card & recentFiles, and SettingsView renders routines/skills/hostUrl', async () => {
  const panel = renderToStaticMarkup(React.createElement(AgentInfoPanel, {
    personaName: '鲸鱼娘',
    connected: true,
    dnd: false,
    onToggleDnd: () => {},
    onClose: () => {},
    workers: [],
    recentFiles: [{ source: 'artifacts', id: 'f1', name: 'report.md', kind: 'file' }],
    onOpenFiles: () => {},
  }))
  assert.match(panel, esc(aw.persona))
  assert.match(panel, esc(aw.recentFiles))
  assert.match(panel, esc(aw.openFiles))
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
  }))
  const t = settingsText.settingsMessages[settingsText.settingsLocale()]
  assert.equal('localWorkers' in t || 'activities' in t, false, 'workers and background activities moved to 「后台」; Settings keeps only configuration')
  assert.match(caps, esc(t.skillsTitle(1)))
  assert.match(caps, esc(`aria-label="${t.viewSkill('im')}"`))
  const { ReadingModal } = await vite.ssrLoadModule('/src/components/ui/reading-modal.tsx')
  const skillHtml = renderToStaticMarkup(React.createElement(ReadingModal, {
    title: 'im', subtitle: 'Send IM messages', loading: false, loadingText: '…', content: '# IM\n\nRead one reference.', markdown: true, emptyText: '空', onClose: () => {},
  }))
  assert.match(skillHtml, /role="dialog"[^>]*aria-label="im"/)
  assert.match(skillHtml, /Read one reference/)
  assert.doesNotMatch(skillHtml, /textarea|编辑/, 'skill preview is read-only')
  assert.match(caps, esc(t.dshConsole))
  assert.equal(
    formatScheduleRrule('DTSTART;TZID=America/Los_Angeles:20261130T080000\nRRULE:FREQ=DAILY'),
    `${goalsText.goalsMessages[goalsText.goalsLocale()].everyDay(1)} 08:00`,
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
      // 2026-12-05 owner ruling: turn internals never affect merging — role adjacency
      // plus the time gap decide; turnId/proactive are session-log mechanics that differ
      // between live SSE and replay and must not split visual clusters.
      name: 'different turns within the gap window merge (owner ruling 2026-12-05)',
      msgs: [
        { id: 'a1', role: 'assistant', text: '上海天气晴', at: '2026-12-02T10:00:00Z', turnId: 't-1' },
        { id: 'a2', role: 'assistant', text: '欸，在呢', at: '2026-12-02T10:01:00Z', turnId: 't-2' },
      ],
      wantGroups: 1,
    },
    {
      name: 'proactive pushes merge like everything else within the gap window',
      msgs: [
        { id: 'a1', role: 'assistant', text: '早报推送', at: '2026-12-02T10:00:00Z', proactive: true },
        { id: 'a2', role: 'assistant', text: '另一条提醒', at: '2026-12-02T10:01:00Z', proactive: true },
      ],
      wantGroups: 1,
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
  assert.doesNotMatch(idleHtml, esc(cw.activitiesRunning(1)))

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
  assert.match(runningHtml, esc(cw.activitiesRunning(1)))
})

test('RichCard keeps all hooks before early returns (pending -> resolved never triggers React #310)', () => {
  const src = readFileSync(new URL('./src/components/chat/RichCard.tsx', import.meta.url), 'utf8')
  const fnStart = src.indexOf('export function RichCard')
  assert.ok(fnStart > 0)
  const body = src.slice(fnStart)
  const firstEarlyReturn = body.indexOf('if (isGoalReceipt || isScheduleReceipt)')
  assert.ok(firstEarlyReturn > 0)
  const afterEarlyReturn = body.slice(firstEarlyReturn)
  assert.doesNotMatch(
    afterEarlyReturn,
    /\b(?:React\.)?use(?:State|Effect|Memo|Callback|Ref|LayoutEffect|Reducer)\s*\(/,
    'No React hooks may appear after early returns in RichCard.tsx',
  )
  const pendingHtml = renderToStaticMarkup(React.createElement(RichCard, {
    card: {
      card_id: 'card_form_1',
      mode: 'structured',
      title: '周末计划',
      status: 'pending',
      inputs: [{ name: 'plan', label: '周末想干嘛', kind: 'single_select', options: [{ value: 'code', label: '写代码' }] }],
      actions: [{ id: 'ok', label: '安排!', style: 'primary', kind: 'submit' }],
      created_at: '2026-12-10T00:00:00Z',
      updated_at: '2026-12-10T00:00:00Z',
    },
  }))
  assert.match(pendingHtml, /周末计划/)
  const resolvedHtml = renderToStaticMarkup(React.createElement(RichCard, {
    card: {
      card_id: 'card_form_1',
      mode: 'structured',
      title: '周末计划',
      status: 'resolved',
      resolved_summary: '安排!（周末想干嘛：写代码）',
      created_at: '2026-12-10T00:00:00Z',
      updated_at: '2026-12-10T00:00:00Z',
    },
  }))
  assert.match(resolvedHtml, /周末计划/)
  assert.match(resolvedHtml, /写代码/)
})

test('MessageStream keeps full 16px corners on assistant bubbles adjacent to a card', () => {
  const html = renderToStaticMarkup(React.createElement(MessageStream, {
    messages: [
      { id: 'a1', role: 'assistant', text: '快讯在准备了', at: '2026-12-10T08:00:00Z' },
      {
        id: 'c1',
        role: 'assistant',
        text: '',
        at: '2026-12-10T08:00:05Z',
        card: {
          card_id: 'art_1',
          mode: 'structured',
          title: '今日快讯',
          summary: '12 条热点',
          status: 'active',
          actions: [{ id: 'open_artifact', label: '阅读全文', style: 'primary', kind: 'open', target: '/tmp/a.md' }],
          created_at: '2026-12-10T08:00:05Z',
          updated_at: '2026-12-10T08:00:05Z',
        },
      },
      { id: 'a2', role: 'assistant', text: '今日快讯到了', at: '2026-12-10T08:00:10Z' },
    ],
    connected: true,
    busy: false,
    personaName: '鲸鱼娘',
  }))
  assert.doesNotMatch(html, /rounded-bl-\[4px\]/, 'bubble above a card must not flatten its bottom-left corner')
  assert.doesNotMatch(html, /rounded-tl-\[4px\]/, 'bubble below a card must not flatten its top-left corner')
})

test('stripMarkdownForExcerpt strips bold, code, links, mentions, and headings for clean quote previews', async () => {
  const { stripMarkdownForExcerpt } = await vite.ssrLoadModule('/src/components/chat/message-model.ts')
  assert.equal(
    stripMarkdownForExcerpt('### 标题\n发了，**两个按钮**，见 [文档](https://a.com) 和 @[今日快讯](whale://files/1) 与 `code`'),
    '标题 发了，两个按钮，见 文档 和 @今日快讯 与 code',
  )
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
  assert.match(html, esc(`aria-label="${cw.cardExpand}"`))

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

test('transient problems show even while the reply spinner is up, one per subject, with messages verbatim and a dismiss', async () => {
  const base = { messages: [{ id: 'u1', role: 'user', text: '你好', at: '2026-12-05T00:00:00Z' }], connected: true, busy: true, personaName: '鲸鱼娘' }
  const fact = { seq: 3, source: 'turn', kind: 'error', at: '2026-12-05T00:00:01Z', code: 'PI_AI_ERROR', message: 'llm-deepseek: no API key for provider route' }
  const worker = { seq: 4, source: 'worker', kind: 'error', at: '2026-12-05T00:00:02Z', workerId: 'wrk_1', title: '整理日志', message: 'worker boom' }
  const channel = { source: 'channel', kind: 'undelivered', channel: 'feishu', at: '2026-12-05T00:00:03Z', message: 'tenant token expired' }
  const dismissed = []
  const html = renderToStaticMarkup(React.createElement(MessageStream, {
    ...base,
    turnProblems: { head: fact, 'worker:wrk_1': worker, 'channel:feishu': channel },
    onDismissTurnProblem: (key) => dismissed.push(key),
  }))
  assert.equal((html.match(/role="alert"/g) || []).length, 3)
  assert.match(html, esc(cw.replyFailed))
  assert.match(html, /llm-deepseek: no API key for provider route/)
  assert.match(html, esc(cw.workerUnfinished))
  assert.match(html, /整理日志/)
  assert.match(html, esc(cw.channelUndelivered(cw.channelNames.feishu)))
  assert.match(html, /tenant token expired/)
  assert.match(html, esc(cw.dismissProblem))
  const early = renderToStaticMarkup(React.createElement(MessageStream, { ...base, busy: false, turnProblems: { head: { ...fact, kind: 'max-tokens', message: undefined, code: undefined } } }))
  assert.match(early, esc(cw.turnEndedEarly))
  assert.match(early, /max-tokens/, 'a reason without a message shows DSH\u2019s kind as-is')
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(MessageStream, base)), /role="alert"/)
})

test('turn facts settle problems per subject and settle a pending reply only with a newer HEAD fact', async () => {
  const { applyTurnFact, settlesPending } = await vite.ssrLoadModule('/src/lib/turn-facts.ts')
  let p = {}
  p = applyTurnFact(p, { seq: 1, source: 'turn', kind: 'error', at: 'a', message: 'x' })
  p = applyTurnFact(p, { seq: 2, source: 'worker', kind: 'error', at: 'b', workerId: 'w1' })
  p = applyTurnFact(p, { source: 'channel', kind: 'undelivered', channel: 'feishu', at: 'c' })
  assert.deepEqual(Object.keys(p).sort(), ['channel:feishu', 'head', 'worker:w1'])
  assert.equal(applyTurnFact(p, { seq: 3, source: 'turn', kind: 'started', at: 'd' }), p, 'a turn starting settles nothing')
  p = applyTurnFact(p, { seq: 4, source: 'turn', kind: 'completed', at: 'e' })
  assert.deepEqual(Object.keys(p).sort(), ['channel:feishu', 'worker:w1'], 'a HEAD success clears only the HEAD problem')
  p = applyTurnFact(p, { source: 'channel', kind: 'delivered', channel: 'feishu', at: 'f' })
  p = applyTurnFact(p, { seq: 5, source: 'worker', kind: 'completed', at: 'g', workerId: 'w1' })
  assert.deepEqual(p, {})
  const mark = { seq: 7, epoch: 'e1' }
  assert.equal(settlesPending({ seq: 7, epoch: 'e1', source: 'turn', kind: 'started', at: '' }, mark), false)
  assert.equal(settlesPending({ seq: 8, epoch: 'e1', source: 'turn', kind: 'started', at: '' }, mark), true)
  assert.equal(settlesPending({ seq: 9, epoch: 'e1', source: 'worker', kind: 'error', at: '' }, mark), false, 'a Worker fact says nothing about her reply')
  assert.equal(settlesPending({ seq: 1, epoch: 'e2', source: 'turn', kind: 'started', at: '' }, mark), true, 'a restarted host settles the old mark')
})

test('the client renders the host timeline as given; other-channel words never become live bubbles', async () => {
  const tl = await vite.ssrLoadModule('/src/lib/timeline.ts')
  // Live: only desktop words are bubbles; Feishu/pet go back to the projection.
  assert.equal(tl.isConversationInbound({ kind: 'inbound', id: 'x', text: 'hi', at: '', channel: 'desktop' }), true)
  assert.equal(tl.isConversationInbound({ kind: 'inbound', id: 'x', text: 'hi', at: '' }), true)
  assert.equal(tl.isConversationInbound({ kind: 'inbound', id: 'x', text: 'hi', at: '', channel: 'feishu' }), false)
  assert.equal(tl.isConversationOutbound({ id: 'o', seq: 1, channelId: 'web', text: '', at: '' }), true)
  assert.equal(tl.isConversationOutbound({ id: 'o', seq: 1, channelId: 'feishu', text: '', at: '' }), false)
  assert.equal(tl.isConversationOutbound({ id: 'o', seq: 1, channelId: 'web', targetChannel: 'desktop:pet', text: '', at: '' }), false)

  const fold = (lines) => tl.historyItemToMessage({ kind: 'transcript', id: 'transcript-feishu-s-5', channel: 'feishu', startAt: '2026-12-04T10:00:01Z', endAt: '2026-12-04T10:00:09Z', at: '2026-12-04T10:00:01Z', lines })
  const u = tl.historyItemToMessage({ kind: 'inbound', id: 'uref-s-4', text: '早', at: '2026-12-04T10:00:00Z' })
  const h = tl.historyItemToMessage({ kind: 'outbound', id: 'uref-s-9', seq: 0, channelId: 'web', text: '早呀', at: '2026-12-04T10:00:10Z' })
  assert.equal(fold([]).transcript.channel, 'feishu')

  // A grown fold replaces itself in place; a held message keeps its live object; local echoes stay last.
  const liveHer = { ...h, card: { card_id: 'c1' } }
  const echo = { id: 'local-1', role: 'user', text: '还在发', at: '2026-12-04T10:00:11Z', sendState: 'sending' }
  const older = { id: 'uref-s-1', role: 'user', text: '更早', at: '2026-12-04T09:00:00Z' }
  const prev = [older, u, fold([{ who: 'owner', text: '在吗', at: '' }]), liveHer, echo]
  const next = tl.mergeTimelineTail(prev, [u, fold([{ who: 'owner', text: '在吗', at: '' }, { who: 'her', text: '在的', at: '' }]), h])
  assert.deepEqual(next.map((m) => m.id), ['uref-s-1', 'uref-s-4', 'transcript-feishu-s-5', 'uref-s-9', 'local-1'])
  assert.equal(next[2].transcript.lines.length, 2, 'the fold took the projection, where it grew')
  assert.equal(next[3], liveHer, 'a message already held keeps its live object')

  // An older page goes in front, without duplicates, in the order the host gave.
  const withOlder = tl.prependTimelinePage(next, [{ id: 'uref-s-0', role: 'user', text: '最早', at: '' }, older])
  assert.deepEqual(withOlder.slice(0, 3).map((m) => m.id), ['uref-s-0', 'uref-s-1', 'uref-s-4'])
})

test('his attachments show in his bubble: files as rows, pasted images inline', async () => {
  const tl = await vite.ssrLoadModule('/src/lib/timeline.ts')
  const blocks = tl.attachmentEchoBlocks([
    { name: '报告.pdf', path: '/Users/me/报告.pdf' },
    { name: 'shot.png', mediaType: 'image/png', data: 'aGk=' },
  ])
  assert.deepEqual(blocks.map((b) => [b.type, b.name]), [['file', '报告.pdf'], ['image', 'shot.png']])
  assert.equal(blocks[1].url, 'data:image/png;base64,aGk=')
  const dragged = tl.attachmentEchoBlocks([{ name: 'a.png', path: '/Users/me/a.png', preview: 'http://127.0.0.1:1/gateway/file/t' }])
  assert.deepEqual(dragged[0], { type: 'image', name: 'a.png', url: 'http://127.0.0.1:1/gateway/file/t', pathOrUrl: '/Users/me/a.png' }, 'a dragged image shows inline at once')
  const draggedHtml = renderToStaticMarkup(React.createElement(MessageStream, {
    messages: [{ id: 'u2', role: 'user', text: '', at: '2026-12-06T00:00:00Z', blocks: dragged }],
    connected: true, personaName: '鲸鱼娘',
  }))
  assert.match(draggedHtml, /<img[^>]+src="http:\/\/127\.0\.0\.1:1\/gateway\/file\/t"/, 'a served preview renders as an image, not a file row')
  assert.doesNotMatch(draggedHtml, /bg-\[var\(--bg-user-bubble\)\]/, 'an image alone shows bare, without a bubble around it')
  const html = renderToStaticMarkup(React.createElement(MessageStream, {
    messages: [{ id: 'u1', role: 'user', text: '', at: '2026-12-06T00:00:00Z', blocks }],
    connected: true, personaName: '鲸鱼娘',
  }))
  assert.match(html, /报告\.pdf/)
  assert.match(html, /src="data:image\/png;base64,aGk="/)
})

test('the model form opens with the capabilities saved for the chosen model', async () => {
  const { declaredFormValues } = await vite.ssrLoadModule('/src/components/settings/DeepSeekAuthModal.tsx')
  assert.deepEqual(declaredFormValues({ contextWindow: 128000, maxTokens: 32000, input: ['text', 'image'] }), { contextWindow: '128k', maxTokens: '32k', image: true })
  assert.deepEqual(declaredFormValues({ contextWindow: 1000000, input: ['text'] }), { contextWindow: '1M', maxTokens: '', image: false })
  assert.deepEqual(declaredFormValues(undefined), { contextWindow: '', maxTokens: '', image: false }, 'a model never declared starts empty')
})
