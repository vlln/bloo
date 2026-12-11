import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

let vite, triggers

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true, ws: false } })
  triggers = await vite.ssrLoadModule('/src/components/matters/matter-triggers.ts')
})
after(async () => { await vite?.close() })

test('detectInlineTrigger arms on # and @ at start, after whitespace, or after CJK, and ignores ASCII mid-word symbols', () => {
  assert.deepEqual(triggers.detectInlineTrigger('#', 1), { kind: 'area', start: 0, end: 1, query: '' })
  assert.deepEqual(triggers.detectInlineTrigger('#工作', 3), { kind: 'area', start: 0, end: 3, query: '工作' })
  assert.deepEqual(triggers.detectInlineTrigger('报税 #财务', 6), { kind: 'area', start: 3, end: 6, query: '财务' })
  assert.deepEqual(triggers.detectInlineTrigger('交电费#生活', 6), { kind: 'area', start: 3, end: 6, query: '生活' })
  assert.deepEqual(triggers.detectInlineTrigger('交电费@明天', 6), { kind: 'time', start: 3, end: 6, query: '明天' })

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

test('buildTimeTriggerOptions filters candidates by Chinese and English keywords', () => {
  const labels = {
    today: '今天',
    tomorrow: '明天',
    nextMonday: '下周一',
    someday: '以后再说',
    dailyAt09: '每天 09:00',
    weeklyAt09: '每周一 09:00',
    monthlyAt09: '每月 1 号 09:00',
    pickDate: '选择日期…',
  }
  const tmr = triggers.buildTimeTriggerOptions('2026-12-11', '明', labels)
  assert.equal(tmr.length, 1)
  assert.equal(tmr[0].id, 'tomorrow')
  assert.deepEqual(tmr[0].action, { type: 'when', value: '2026-12-12' })

  const daily = triggers.buildTimeTriggerOptions('2026-12-11', 'daily', labels)
  assert.equal(daily.length, 1)
  assert.equal(daily[0].id, 'daily')
  assert.deepEqual(daily[0].action, { type: 'repeat', freq: 'daily', time: '09:00' })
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
