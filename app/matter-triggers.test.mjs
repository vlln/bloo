import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

let vite, triggers, tooltip

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true, ws: false } })
  triggers = await vite.ssrLoadModule('/src/components/matters/matter-triggers.ts')
  tooltip = await vite.ssrLoadModule('/src/components/ui/tooltip-host.tsx')
})
after(async () => { await vite?.close() })

test('detectInlineTrigger arms on # and @ at start, after whitespace, or after CJK, supports space-separated numeric @dates, and ignores ASCII mid-word symbols', () => {
  assert.deepEqual(triggers.detectInlineTrigger('#', 1), { kind: 'area', start: 0, end: 1, query: '' })
  assert.deepEqual(triggers.detectInlineTrigger('#工作', 3), { kind: 'area', start: 0, end: 3, query: '工作' })
  assert.deepEqual(triggers.detectInlineTrigger('报税 #财务', 6), { kind: 'area', start: 3, end: 6, query: '财务' })
  assert.deepEqual(triggers.detectInlineTrigger('交电费#生活', 6), { kind: 'area', start: 3, end: 6, query: '生活' })
  assert.deepEqual(triggers.detectInlineTrigger('交电费@明天', 6), { kind: 'time', start: 3, end: 6, query: '明天' })
  assert.deepEqual(triggers.detectInlineTrigger('机票 @2027 1', 10), { kind: 'time', start: 3, end: 10, query: '2027 1' })
  assert.deepEqual(triggers.detectInlineTrigger('机票@2027 1 15', 12), { kind: 'time', start: 2, end: 12, query: '2027 1 15' })
  assert.deepEqual(triggers.detectInlineTrigger('开会 @明天 20:00', 12), { kind: 'time', start: 3, end: 12, query: '明天 20:00' })
  assert.deepEqual(triggers.detectInlineTrigger('开会 @20:00 明天', 12), { kind: 'time', start: 3, end: 12, query: '20:00 明天' })
  assert.deepEqual(triggers.detectInlineTrigger('开会 @9点半 周三', 10), { kind: 'time', start: 3, end: 10, query: '9点半 周三' })
  // Ordinary prose after `@明天 ` must NOT be swallowed
  assert.equal(triggers.detectInlineTrigger('@明天 买牛奶', 7), null)

  // Anti-false-trigger: email address, C#, mid-word ASCII symbols must NOT arm
  assert.equal(triggers.detectInlineTrigger('发邮件给 user@example.com', 21), null)
  assert.equal(triggers.detectInlineTrigger('学习 C#', 5), null)
  assert.equal(triggers.detectInlineTrigger('issue#123', 9), null)
})

test('stripTriggerToken removes the matched #/@ token cleanly without leaving stray spaces', () => {
  const m = triggers.detectInlineTrigger('报税 #财务', 6)
  assert.deepEqual(triggers.stripTriggerToken('报税 #财务', m), { nextText: '报税', nextCursor: 2 })

  const m2 = triggers.detectInlineTrigger('报税 @明天 交材料', 6)
  assert.deepEqual(triggers.stripTriggerToken('报税 @明天 交材料', m2), { nextText: '报税 交材料', nextCursor: 3 })
})

test('detectNotesChecklistTrigger only arms on "- " at line start, not mid-line hyphens', () => {
  assert.deepEqual(triggers.detectNotesChecklistTrigger('- ', 2), { nextNotes: '' })
  assert.deepEqual(triggers.detectNotesChecklistTrigger('背景说明\n- ', 7), { nextNotes: '背景说明' })
  assert.equal(triggers.detectNotesChecklistTrigger('follow- ', 8), null)
  assert.equal(triggers.detectNotesChecklistTrigger('2026-12-11', 5), null)
})

test('buildTimeTriggerOptions parses smart numeric dates, times, D/M/Y orders, and keeps @ When-only', () => {
  const labels = {
    today: '今天',
    tomorrow: '明天',
    monthDay: (m, d) => `${m}月${d}日`,
    yearMonthDay: (y, m, d) => `${y}年${m}月${d}日`,
  }
  const today = '2026-12-11'
  // Empty query only pre-shows Today & Tomorrow (no repeat, no pick-date)
  const empty = triggers.buildTimeTriggerOptions(today, '', labels)
  assert.deepEqual(empty.map((o) => o.id), ['today', 'tomorrow'])

  const tmr = triggers.buildTimeTriggerOptions(today, '明', labels)
  assert.equal(tmr[0].id, 'tomorrow')
  assert.deepEqual(tmr[0].action, { type: 'when', value: '2026-12-12' })

  // @20 -> Today 20:00, Tomorrow 20:00, Day+2 20:00, and Dec 20 (zero repeat entries)
  const at20 = triggers.buildTimeTriggerOptions(today, '20', labels)
  assert.equal(at20[0].hint, '20:00')
  assert.deepEqual(at20[0].action, { type: 'when', value: '2026-12-11T20:00' })
  assert.ok(at20.every((o) => o.action.type === 'when'))
  assert.ok(at20.some((o) => o.action.value === '2026-12-20'))

  // Partial colon time (`3:3` -> `03:30`, `20:` -> `20:00`) never flickers empty while typing
  assert.equal(triggers.buildTimeTriggerOptions(today, '3:3', labels)[0].hint, '03:30')
  assert.equal(triggers.buildTimeTriggerOptions(today, '20:', labels)[0].hint, '20:00')

  // @2021 -> 20:21 across Today/Tomorrow/Day+2
  const at2021 = triggers.buildTimeTriggerOptions(today, '2021', labels)
  assert.equal(at2021[0].hint, '20:21')
  assert.deepEqual(at2021[0].action, { type: 'when', value: '2026-12-11T20:21' })

  // @2021/1 -> Jan 1, 2027 at 20:21 (Things-style HHMM/M)
  const at2021Slash1 = triggers.buildTimeTriggerOptions(today, '2021/1', labels)
  assert.equal(at2021Slash1[0].hint, '20:21')
  assert.deepEqual(at2021Slash1[0].action, { type: 'when', value: '2027-01-01T20:21' })

  // Bidirectional Date+Time AND Time+Date
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '明天 20:00', labels)[0].action, { type: 'when', value: '2026-12-12T20:00' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '20:00 明天', labels)[0].action, { type: 'when', value: '2026-12-12T20:00' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '12/25 14:30', labels)[0].action, { type: 'when', value: '2026-12-25T14:30' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '14:30 12/25', labels)[0].action, { type: 'when', value: '2026-12-25T14:30' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '周三 20点', labels)[0].action, { type: 'when', value: '2026-12-16T20:00' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '9点半 周三', labels)[0].action, { type: 'when', value: '2026-12-16T09:30' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '下午3点 12/25', labels)[0].action, { type: 'when', value: '2026-12-25T15:00' })

  // @2027 1 and @2027/1 -> 2027-01-01
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '2027 1', labels)[0].action, { type: 'when', value: '2027-01-01' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '2027/1', labels)[0].action, { type: 'when', value: '2027-01-01' })

  // D/M and D/M/Y orders
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '25/12', labels)[0].action, { type: 'when', value: '2026-12-25' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '15/1/2027', labels)[0].action, { type: 'when', value: '2027-01-15' })

  // Chinese month-day & weekday
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '12月25日', labels)[0].action, { type: 'when', value: '2026-12-25' })
  assert.deepEqual(triggers.buildTimeTriggerOptions(today, '周三', labels)[0].action, { type: 'when', value: '2026-12-16' })
})

test('classifyScheduleBucket assigns shortest-unique natural calendar buckets without overlap', () => {
  // 2026-12-11 is Friday
  const today = '2026-12-11'
  assert.deepEqual(triggers.classifyScheduleBucket('2026-12-10', today), { key: 'today' })
  assert.deepEqual(triggers.classifyScheduleBucket('2026-12-11', today), { key: 'today' })
  assert.deepEqual(triggers.classifyScheduleBucket('2026-12-12', today), { key: 'tomorrow' })
  assert.deepEqual(triggers.classifyScheduleBucket('2026-12-13', today), { key: 'this_week' }) // Sunday
  assert.deepEqual(triggers.classifyScheduleBucket('2026-12-14', today), { key: 'next_week' }) // Next Monday
  assert.deepEqual(triggers.classifyScheduleBucket('2026-12-20', today), { key: 'next_week' }) // Next Sunday
  assert.deepEqual(triggers.classifyScheduleBucket('2026-12-25', today), { key: 'this_month' })
  assert.deepEqual(triggers.classifyScheduleBucket('2027-01-05', today), { key: 'month:2027-01', year: 2027, month: 1 })
})

test('parseTooltipText extracts trailing and parenthesized shortcuts cleanly', () => {
  assert.deepEqual(tooltip.parseTooltipText('对话 (⌘1)'), { label: '对话', shortcut: '⌘1' })
  assert.deepEqual(tooltip.parseTooltipText('返回 (⌘[)'), { label: '返回', shortcut: '⌘[' })
  assert.deepEqual(tooltip.parseTooltipText('收起 (⌘.)'), { label: '收起', shortcut: '⌘.' })
  assert.deepEqual(tooltip.parseTooltipText('Move ⇧⌘M'), { label: 'Move', shortcut: '⇧⌘M' })
  assert.deepEqual(tooltip.parseTooltipText('发送 (⏎)'), { label: '发送', shortcut: '⏎' })
  assert.deepEqual(tooltip.parseTooltipText('新建事项'), { label: '新建事项' })
})


test('computeInsertedOrder computes clean midpoint, head, tail, and empty orders', async () => {
  const { computeInsertedOrder } = await vite.ssrLoadModule('/src/components/matters/matter-drag.ts')
  assert.equal(computeInsertedOrder([], 0), 10)
  assert.equal(computeInsertedOrder([{ order: 10 }, { order: 20 }], 0), 0)
  assert.equal(computeInsertedOrder([{ order: 10 }, { order: 20 }], 1), 15)
  assert.equal(computeInsertedOrder([{ order: 10 }, { order: 20 }], 2), 30)
  assert.equal(computeInsertedOrder([{ order: 10 }, { order: 10 }], 1), 10.001)
})

test('parseRepeatConfig, buildRepeatRrule, and syncRruleTimeWithWhen round-trip intervals, until dates, and clock sync', () => {
  const daily3 = triggers.buildRepeatRrule({ unit: 'daily', interval: 3, until: '2027-01-31' }, '2026-12-12T20:15')
  assert.equal(daily3, 'FREQ=DAILY;INTERVAL=3;BYHOUR=20;BYMINUTE=15;UNTIL=20270131T235959Z')
  assert.deepEqual(triggers.parseRepeatConfig(daily3), { unit: 'daily', interval: 3, until: '2027-01-31' })

  const weekdays = triggers.buildRepeatRrule({ unit: 'weekdays', interval: 5, until: null }, '2026-12-12')
  assert.equal(weekdays, 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0')
  assert.deepEqual(triggers.parseRepeatConfig(weekdays), { unit: 'weekdays', interval: 1, until: null })

  // Updating clock time on `when` syncs BYHOUR/BYMINUTE while preserving INTERVAL & UNTIL
  assert.equal(
    triggers.syncRruleTimeWithWhen(daily3, '2026-12-15T08:05'),
    'FREQ=DAILY;INTERVAL=3;BYHOUR=8;BYMINUTE=5;UNTIL=20270131T235959Z',
  )
  // Date-only `when` update leaves existing clock time intact
  assert.equal(triggers.syncRruleTimeWithWhen(daily3, '2026-12-20'), daily3)
  assert.equal(triggers.syncRruleTimeWithWhen(null, '2026-12-20T10:00'), null)
})

test('computeNextWholeHour and appendTimeToQuery produce standard parseable date+time strings with time selected', () => {
  assert.equal(triggers.computeNextWholeHour(new Date(2026, 11, 12, 1, 14)), '02:00')
  assert.equal(triggers.computeNextWholeHour(new Date(2026, 11, 12, 23, 45)), '00:00')

  const fromEmpty = triggers.appendTimeToQuery('', null, '2026-12-12', '今天', '02:00')
  assert.equal(fromEmpty.text, '今天 02:00')
  assert.equal(fromEmpty.text.slice(fromEmpty.selectStart, fromEmpty.selectEnd), '02:00')

  const fromSelected = triggers.appendTimeToQuery('', '2026-12-25', '2026-12-12', '今天', '02:00')
  assert.equal(fromSelected.text, '12/25 02:00')
  assert.equal(fromSelected.text.slice(fromSelected.selectStart, fromSelected.selectEnd), '02:00')

  const fromTyped = triggers.appendTimeToQuery('明天', null, '2026-12-12', '今天', '02:00')
  assert.equal(fromTyped.text, '明天 02:00')
  assert.equal(fromTyped.text.slice(fromTyped.selectStart, fromTyped.selectEnd), '02:00')

  const replaced = triggers.appendTimeToQuery('明天 09:00', null, '2026-12-12', '今天', '02:00')
  assert.equal(replaced.text, '明天 02:00')
  assert.equal(replaced.text.slice(replaced.selectStart, replaced.selectEnd), '02:00')
})
