import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, FinishedByDay, WorkModeDrawer, text
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  ;({ FinishedByDay } = await vite.ssrLoadModule('/src/components/work/FinishedByDay.tsx'))
  ;({ WorkModeDrawer } = await vite.ssrLoadModule('/src/components/work/WorkModeDrawer.tsx'))
  text = await vite.ssrLoadModule('/src/components/work/finished-text.ts')
})
after(async () => { await vite?.close() })

// His clock: Sunday 22 Nov 2026, 15:00 local. Dates are built in local time so the test holds in any zone.
const now = new Date(2026, 10, 22, 15, 0)
const at = (day, hour, minute = 0, month = 10, year = 2026) => new Date(year, month, day, hour, minute).toISOString()
// The shape `GET /whale/work` gives a task (plugins/task/finished.mjs:resultView).
const done = (id, when, sentence, title = `任务 ${id}`) => ({
  id, title: `${title} /home/sam/raw/path`, status: 'done', handoffSummary: `宿主未复跑自动测试。\n\n${sentence ?? ''}`,
  ...(sentence ? { summary: sentence } : {}), finished: { at: when, title, ...(sentence ? { sentence } : {}) },
})
const tasks = [
  done('a', at(22, 9, 5), '清单理好了。目录里就 2 篇笔记。', '整理笔记清单'),
  done('b', at(22, 14, 40), '周报写好了，三段。', '写周报'),
  done('c', at(21, 23, 59), '行数数好了，合计 14 行。', '统计行数'),
  done('d', at(20, 8, 0), '选题扩好了，三条。', '扩博客选题'),
  done('e', at(31, 10, 0, 11, 2025), undefined, '去年的事'),
  { id: 'f', title: '还在做的事', status: 'in_progress', summary: '做到一半' },
  { id: 'g', title: '等他验收的事', status: 'in_review', handoffSummary: '宿主未复跑自动测试。\n\n草案好了。', summary: '草案好了。',
    checks: { rerun: { passed: 12, failed: 1, skipped: 2 }, ui: { completed: 1, required: 2 }, unresolved: 3 },
    currentCard: { id: 'card-g', kind: 'delivery' } },
]
const shape = (view) => ({
  recent: view.recent.map(({ label, items }) => [label, items.map(({ id, time }) => `${id}@${time}`)]),
  earlier: view.earlier.map(({ label, items }) => [label, items.map(({ id }) => id)]),
  total: view.total,
})

test('finished tasks are grouped by his calendar day, newest first, today and yesterday in front', () => {
  assert.deepEqual(shape(text.groupFinished(tasks, now, 'zh')), {
    recent: [['今天', ['b@14:40', 'a@09:05']], ['昨天', ['c@23:59']]],
    earlier: [['11月20日 周五', ['d']], ['2025年12月31日 周三', ['e']]],
    total: 5,
  })
  assert.deepEqual(shape(text.groupFinished(tasks, now, 'en')), {
    recent: [['Today', ['b@14:40', 'a@09:05']], ['Yesterday', ['c@23:59']]],
    earlier: [['Fri, Nov 20', ['d']], ['Wed, Dec 31, 2025', ['e']]],
    total: 5,
  })
  // The sentence is the line; the title sits under it. With no sentence the title is the line.
  const [b] = text.groupFinished(tasks, now, 'zh').recent[0].items
  assert.equal(b.text, '周报写好了，三段。')
  assert.equal(b.title, '写周报')
  const e = text.groupFinished(tasks, now, 'zh').earlier[1].items[0]
  assert.equal(e.text, '去年的事')
  assert.equal(e.title, undefined)
})

test('today is always there, yesterday only when it has something, and odd dates do not break the list', () => {
  const quiet = text.groupFinished([tasks[3]], now, 'zh')
  assert.deepEqual(shape(quiet), { recent: [['今天', []]], earlier: [['11月20日 周五', ['d']]], total: 1 })
  // Just after midnight the same items move down a day.
  const later = text.groupFinished(tasks, new Date(2026, 10, 23, 0, 1), 'zh')
  assert.deepEqual(shape(later).recent, [['今天', []], ['昨天', ['b@14:40', 'a@09:05']]])
  assert.equal(shape(later).earlier[0][0], '11月21日 周六')
  // A host clock ahead of his: the item reads as today instead of disappearing.
  const ahead = text.groupFinished([done('x', at(23, 1, 0), '明天的事。'), tasks[0]], now, 'zh')
  assert.deepEqual(shape(ahead).recent, [['今天', ['x@01:00', 'a@09:05']]])
  const broken = text.groupFinished([{ ...tasks[0], finished: { at: 'not a date', title: 't' } }, { id: 'n', title: '没做完', status: 'open' }], now, 'zh')
  assert.equal(broken.total, 0)
})

test('the list shows one sentence per item under its day, in Chinese and in English', () => {
  const html = (locale, props = {}) => renderToStaticMarkup(createElement(FinishedByDay, {
    tasks, now, locale, renderCard: (task) => createElement('div', { 'data-card': task.id }, 'CARD'), ...props }))
  const zh = html('zh')
  assert.match(zh, /做完的事<span[^>]*>5 件<\/span>/)
  assert.match(zh, /data-day="2026-11-22".*今天.*2 件.*周报写好了，三段。.*写周报.*清单理好了。目录里就 2 篇笔记。.*data-day="2026-11-21".*昨天.*1 件.*行数数好了/s)
  assert.match(zh, /<time dateTime="[^"]+"[^>]*>14:40<\/time>/)
  // Older days and the full cards stay folded until he asks.
  assert.match(zh, /data-finished-earlier="true" aria-expanded="false"[^>]*>更早的 2 件</)
  assert.doesNotMatch(zh, /选题扩好了|去年的事|data-card/)
  // Neither the host's review line nor a machine path reaches the list.
  assert.doesNotMatch(zh, /宿主未复跑|\/home\//)

  const en = html('en', { initialEarlier: true, initialOpen: 'c' })
  assert.match(en, /Finished<span[^>]*>5 items<\/span>/)
  assert.match(en, /Today.*2 items.*Yesterday.*1 item<.*Hide earlier.*Fri, Nov 20.*选题扩好了，三条。.*Wed, Dec 31, 2025.*去年的事/s)
  assert.match(en, /data-finished-item="c".*aria-expanded="true".*title="Hide the delivery".*data-card="c"/s)
  assert.equal(en.match(/data-card=/g).length, 1)
  assert.doesNotMatch(en, /今天|昨天|件|更早/)

  const quiet = html('en', { tasks: [tasks[3]] })
  assert.match(quiet, /Today<\/span><\/h3><p[^>]*>Nothing finished yet today<\/p>/)
  assert.match(quiet, />1 earlier</)
  // Nothing finished at all: no heading, no empty section.
  assert.equal(html('zh', { tasks: tasks.slice(5) }), '')
})

test('long sentences and titles wrap or cut inside a 390px panel instead of widening it', () => {
  const long = done('w', at(22, 10), `${'很长的一句话'.repeat(30)}。`, 'averyveryverylongtitlewithoutanyspaces'.repeat(4))
  const html = renderToStaticMarkup(createElement(FinishedByDay, { tasks: [long], now, locale: 'zh', renderCard: () => null }))
  assert.match(html, /<section data-finished="true" class="[^"]*min-w-0/)
  assert.match(html, /<li[^>]*class="min-w-0"><button[^>]*class="w-full min-w-0 flex/)
  assert.match(html, /class="shrink-0[^"]*tabular-nums/)
  assert.match(html, /class="min-w-0 flex-1"><span class="[^"]*line-clamp-2 break-words/)
  assert.match(html, /class="[^"]*truncate">averyvery/)
})

test('what the host checked is said in a few words, or not at all', () => {
  assert.equal(text.describeChecks(tasks[6].checks, 'zh'), '宿主复跑 12 通过 · 1 失败 · 2 跳过 · 界面验证 1/2 · 3 项未核实')
  assert.equal(text.describeChecks(tasks[6].checks, 'en'), 'Host rerun: 12 passed · 1 failed · 2 skipped · UI check 1/2 · 3 unverified')
  assert.equal(text.describeChecks({ ui: { completed: 2, required: 2 } }, 'en'), 'UI check 2/2')
  assert.equal(text.describeChecks(undefined, 'zh'), '')
  assert.equal(text.describeChecks({}, 'zh'), '')
})

test('the task panel keeps open work as cards and moves finished work into the by-day list', () => {
  const noop = () => {}
  const panel = (list) => renderToStaticMarkup(createElement(WorkModeDrawer, {
    tab: 'tasks', open: true, onTabChange: noop, loading: false, state: null, tasks: list, workError: null, hostSettings: null,
    hostStatus: null, usageStatus: null, onSetWorkKey: noop, onRefresh: noop, onLocateTask: noop, onAcceptTask: noop,
    onOpenArtifact: noop, memoryRefresh: 0,
  }))
  const todayIso = new Date().toISOString()
  const recentTasks = tasks.map((item) => (
    item.finished
      ? { ...item, finished: { ...item.finished, at: todayIso } }
      : item
  ))
  const html = panel(recentTasks)
  const [cards, finished] = html.split('<section data-finished="true"')
  assert.match(cards, /2 项进行中 · 共 7 项/)
  assert.match(cards, /还在做的事.*等他验收的事/s)
  assert.doesNotMatch(cards, /周报|整理笔记清单|已完成/)
  // A card says the result in plain words, with the host's checks on their own line.
  assert.match(cards, /<p class="[^"]*line-clamp-2[^"]*">草案好了。<\/p><p data-checks="true" class="[^"]*status-warning[^"]*">/)
  assert.doesNotMatch(html, /宿主未复跑/)
  assert.match(finished, /周报写好了，三段。/)
  assert.doesNotMatch(finished, /还在做的事/)

  // A host from before this change sends no `finished`: every task stays a card, as it was.
  const old = panel(tasks.map(({ finished: _finished, summary: _summary, ...task }) => task))
  assert.doesNotMatch(old, /data-finished/)
  assert.match(old, /已完成.*宿主未复跑自动测试。/s)
})
