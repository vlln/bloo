import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, UsageRows, SettingsPanel, text, gateway
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  ;({ UsageRows } = await vite.ssrLoadModule('/src/components/settings/UsageList.tsx'))
  ;({ SettingsPanel } = await vite.ssrLoadModule('/src/components/settings/SettingsPanel.tsx'))
  text = await vite.ssrLoadModule('/src/components/settings/usage-list-text.ts')
  gateway = await vite.ssrLoadModule('/src/lib/gateway.ts')
})
after(async () => { await vite?.close() })

const now = new Date(2026, 10, 22, 21, 0)
const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).toISOString()
// The record shape `GET /whale/work/usages` returns (protocol/usage.mjs:usageRecords).
const builtIn = {
  id: 'nightly-cleanup', name: '夜间清理', source: 'built-in', status: 'active', version: 2, versions: [1, 2], rollbackTo: [1],
  trigger: { id: 'nightly-cleanup', source: 'built-in', status: 'active', schedule: '30 3 * * *', state: 'enabled',
    nextRunAt: at(23, 3, 30), lastRun: { id: 'nightly-cleanup', at: at(22, 3, 30), kind: 'schedule', fired: true } },
  acceptance: { cases: 2 },
}
const self = {
  id: 'idea-inbox', name: '点子收件箱', source: 'self', status: 'trial', version: 3, versions: [1, 2, 3], rollbackTo: [1, 2],
  trigger: { id: 'idea-inbox', source: 'self', status: 'active', eventType: 'idea.captured', state: 'enabled' },
  acceptance: { cases: 3 },
}
const rows = (usages, props = {}) => renderToStaticMarkup(createElement(UsageRows, { usages, onChange: () => {}, now, locale: 'zh', ...props }))
const row = (html, id) => html.split('<li ').find((part) => part.includes(`data-usage="${id}"`))

test('built-in and self-written usages share one list with name, next run or trigger, source and state', () => {
  const zh = rows([builtIn, self])
  assert.match(row(zh, 'nightly-cleanup'), /夜间清理[\s\S]*内置[\s\S]*运行中[\s\S]*下次运行 <time[^>]*>明天 03:30<\/time>[\s\S]*每天 03:30[\s\S]*v2[\s\S]*上次运行 今天 03:30 · 成功/)
  assert.match(row(zh, 'idea-inbox'), /点子收件箱[\s\S]*她写的[\s\S]*试用中[\s\S]*事件 idea\.captured[\s\S]*v3/)
  assert.doesNotMatch(row(zh, 'idea-inbox'), /下次运行 </)
  assert.match(zh, /role="switch" aria-checked="true" aria-label="停用 夜间清理"/)
  assert.match(zh, /role="switch" aria-checked="true" aria-label="停用 点子收件箱"/)

  const en = rows([builtIn, self], { locale: 'en' })
  assert.match(row(en, 'nightly-cleanup'), /Built-in[\s\S]*Running[\s\S]*Next run <time[^>]*>tomorrow 03:30<\/time>[\s\S]*Daily 03:30[\s\S]*Last run today 03:30 · ok/)
  assert.match(row(en, 'idea-inbox'), /Self-written[\s\S]*On trial[\s\S]*Event idea\.captured/)
  assert.match(en, /aria-label="Disable 夜间清理"[\s\S]*Undo, back to v1/)
  assert.doesNotMatch(en, /内置|她写的|运行中|试用中|下次运行|回滚|撤回|事件 /)
})

test('a draft that failed its check says so with the host reason, and shows no next run because the host will not run it', () => {
  // The shape a real host returned for a usage she had just written: v1 failed the replay check, its trigger was already approved.
  const rejected = { id: 'weekly-ideas', name: '每周点子回顾', source: 'self', status: 'draft', version: null, versions: [1], rollbackTo: [],
    trigger: { id: 'weekly-ideas', source: 'self', status: 'active', schedule: '0 9 * * 1', state: 'enabled', nextRunAt: at(23, 9, 0) },
    acceptance: { cases: 6, lastEval: { at: at(22, 12, 23), passed: false, version: 1, report: { summary: '自带用例没有比之前更好：42% 对 58%' } } } }
  const zh = row(rows([builtIn, rejected]), 'weekly-ideas')
  assert.match(zh, /每周点子回顾[\s\S]*她写的[\s\S]*验收未通过[\s\S]*每周一 09:00 · 不会运行[\s\S]*草稿[\s\S]*v1 验收未通过：自带用例没有比之前更好：42% 对 58%/)
  assert.match(zh, /role="switch" aria-checked="false"[^>]*disabled=""[^>]*aria-label="这一条现在不能在这里启停"|aria-label="这一条现在不能在这里启停"[^>]*disabled=""/)
  assert.doesNotMatch(zh, /回滚|撤回|<time/)
  assert.match(row(rows([rejected], { locale: 'en' }), 'weekly-ideas'), /Self-written[\s\S]*Check failed[\s\S]*Mondays 09:00 · Will not run[\s\S]*Draft/)
  const blocked = { ...rejected, acceptance: { cases: 6, gate: { version: 1, state: 'blocked', reason: 'gate could not run' } } }
  assert.match(row(rows([blocked]), 'weekly-ideas'), /验收未能运行[\s\S]*v1 验收未能运行：gate could not run/)
  // A newer version that failed leaves the version in effect running, and the row says which one was turned down.
  const kept = { ...self, version: 1, versions: [1, 2], rollbackTo: [], acceptance: { cases: 9, lastEval: { passed: false, version: 2, report: { summary: '自带用例没有比之前更好：61% 对 67%' } } } }
  assert.match(row(rows([kept]), 'idea-inbox'), /试用中[\s\S]*v1[\s\S]*v2 验收未通过：自带用例没有比之前更好：61% 对 67%/)
  assert.match(row(rows([kept], { locale: 'en' }), 'idea-inbox'), /On trial[\s\S]*v2 Check failed: 自带用例/)
  assert.doesNotMatch(row(rows([{ ...kept, acceptance: { cases: 9, lastEval: { passed: true, version: 1 } } }]), 'idea-inbox'), /验收未通过/)
})

test('every label has a Chinese and an English wording', () => {
  assert.deepEqual(Object.keys(text.usageMessages.zh).sort(), Object.keys(text.usageMessages.en).sort())
  assert.equal(text.usageLocale('en-US'), 'en')
  assert.equal(text.usageLocale('zh-CN'), 'zh')
  assert.equal(text.usageLocale('ja-JP'), 'zh')
})

test('the switch offers only what the host endpoint can do for that state', () => {
  const cases = [
    [builtIn, 'active', 'disable'],
    [self, 'trial', 'disable'],
    [{ ...builtIn, status: 'disabled' }, 'disabled', 'enable'],
    [{ ...builtIn, trigger: { ...builtIn.trigger, state: 'paused' } }, 'paused', 'enable'],
    [{ ...self, trigger: { ...self.trigger, state: 'invalid' } }, 'invalid', 'enable'],
    // Enable re-installs a built-in's revoked trigger; a self-written one has to be registered and approved again.
    [{ ...builtIn, trigger: { ...builtIn.trigger, status: 'revoked' } }, 'revoked', 'enable'],
    [{ ...self, trigger: { ...self.trigger, status: 'revoked' } }, 'revoked', null],
    [{ ...self, trigger: { ...self.trigger, status: 'proposed' } }, 'awaiting', null],
    [{ ...self, status: 'draft', version: null, rollbackTo: [] }, 'draft', null],
    [{ ...self, status: 'draft', version: null, acceptance: { cases: 1, gate: { version: 1, state: 'pending' } } }, 'checking', null],
    [{ ...self, status: 'draft', version: null, acceptance: { cases: 1, gate: { version: 1, state: 'blocked' } } }, 'blocked', null],
    [{ ...self, status: 'draft', version: null, acceptance: { cases: 1, lastEval: { passed: false, version: 1 } } }, 'rejected', null],
    [{ ...self, status: 'draft', version: null, acceptance: { cases: 1, lastEval: { passed: true, version: 1 } } }, 'draft', null],
    [{ ...self, trigger: null }, 'trial', 'disable'],
  ]
  for (const [usage, state, action] of cases) {
    assert.equal(text.usageState(usage), state)
    assert.equal(text.usageSwitch(usage), action, state)
  }
  const disabled = rows([{ ...builtIn, status: 'disabled' }])
  assert.match(disabled, /已停用[\s\S]*role="switch" aria-checked="false" aria-label="启用 夜间清理"/)
  // A disabled usage is still scheduled by the host but skipped, so no next run is promised.
  assert.match(disabled, /每天 03:30 · 不会运行/)
  assert.doesNotMatch(disabled, /下次运行 </)
  const waiting = rows([{ ...self, trigger: { ...self.trigger, status: 'proposed' } }])
  assert.match(waiting, /触发器待确认[\s\S]*role="switch" aria-checked="false" aria-label="这一条现在不能在这里启停" disabled=""/)
})

test('one click undoes the latest version, older versions sit behind a chooser, and a pending version from an older host is named', () => {
  // Back to the version that was in effect just before this one, in one click.
  assert.match(row(rows([builtIn, self]), 'nightly-cleanup'), /<button[^>]*data-undo="true"[^>]*>撤回，回到 v1<\/button>/)
  assert.doesNotMatch(row(rows([builtIn, self]), 'nightly-cleanup'), /其他版本|>回滚</)
  const hers = row(rows([builtIn, self]), 'idea-inbox')
  assert.match(hers, /<button[^>]*data-undo="true"[^>]*>撤回，回到 v2<\/button>[\s\S]*其他版本/)
  assert.match(row(rows([builtIn, self], { locale: 'en' }), 'idea-inbox'), /Undo, back to v2<\/button>[\s\S]*Other versions/)
  // Nothing earlier was ever in effect: there is nothing to go back to, only the switch.
  assert.doesNotMatch(rows([{ ...self, rollbackTo: [] }]), /回滚|撤回|data-undo/)
  // Already rolled back to the oldest: only later versions remain, behind the chooser.
  const oldest = rows([{ ...self, version: 1, rollbackTo: [2, 3] }])
  assert.doesNotMatch(oldest, /data-undo/)
  assert.match(oldest, />回滚</)
  assert.match(rows([{ ...self, acceptance: { cases: 3, gate: { version: 4, state: 'pending' } } }]), /v3 · v4 待验收/)
  assert.match(rows([self], { failure: { id: 'idea-inbox', message: 'No earlier version' } }), /role="alert"[^>]*>操作没有成功：No earlier version/)
  assert.match(rows([self], { busy: 'idea-inbox' }), /role="status">处理中…/)
})

test('schedules and times read in plain words, and unusual cron is shown as written', () => {
  const zh = (schedule) => text.describeSchedule(schedule, 'zh')
  const en = (schedule) => text.describeSchedule(schedule, 'en')
  assert.deepEqual(['30 3 * * *', '@every 20s', '@every 1h', '@hourly', '5 * * * *', '0 9 * * 1', '*/5 9-17 * * 1-5'].map(zh),
    ['每天 03:30', '每 20 秒', '每 1 小时', '每小时', '每小时第 05 分', '每周一 09:00', '*/5 9-17 * * 1-5'])
  assert.deepEqual(['30 3 * * *', '@every 20s', '@every 1h', '@daily', '0 9 * * 7', '0 0 1 * *'].map(en),
    ['Daily 03:30', 'Every 20 seconds', 'Every 1 hour', 'Daily', 'Sundays 09:00', '0 0 1 * *'])
  assert.equal(text.describeTime(at(22, 23, 5), 'zh', now), '今天 23:05')
  assert.equal(text.describeTime(at(25, 8), 'en', now), '11-25 08:00')
  assert.equal(text.describeTime('not a date', 'en', now), 'not a date')
  assert.equal(text.describeLastRun({ at: at(22, 3, 30), fired: false, skipped: 'usage-disabled' }, 'zh', now), '今天 03:30 · 未执行（用法已停用）')
  assert.equal(text.describeLastRun({ at: at(22, 3, 30), fired: false, skipped: 'usage-not-accepted' }, 'en', now), 'today 03:30 · did not run (routine has no version in effect)')
  assert.equal(text.describeLastRun({ at: at(22, 3, 30), fired: false, skipped: 'something-new' }, 'zh', now), '今天 03:30 · 未执行（something-new）')
  assert.equal(text.describeLastRun({ at: at(22, 3, 30), fired: false, error: 'boom' }, 'en', now), 'today 03:30 · failed (boom)')
})

test('the list reads and changes usages only through the authenticated gateway path', async () => {
  const calls = []
  globalThis.window = {
    location: { search: '', origin: 'http://127.0.0.1:5173' }, localStorage: { getItem: () => null },
    sessionStorage: { getItem: () => 'owner-key', setItem() {}, removeItem() {} },
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ path: new URL(url).pathname, method: init.method ?? 'GET', auth: init.headers.authorization, body: init.body && JSON.parse(init.body) })
    return calls.length === 4 ? Response.json({ ok: false, error: 'No earlier version that was in effect to roll back to' }, { status: 400 })
      : Response.json(init.method === 'POST' ? { ok: true, usage: { ...builtIn, status: 'disabled' } } : { ok: true, usages: [builtIn, self] })
  }
  try {
    assert.deepEqual((await gateway.fetchUsages()).map(({ id }) => id), ['nightly-cleanup', 'idea-inbox'])
    assert.equal((await gateway.changeUsage({ id: 'nightly-cleanup', action: 'disable' })).status, 'disabled')
    await gateway.changeUsage({ id: 'nightly-cleanup', action: 'rollback', version: 1 })
    await assert.rejects(gateway.changeUsage({ id: 'idea-inbox', action: 'rollback', version: 9 }), /No earlier version/)
    assert.deepEqual(calls, [
      { path: '/gateway/work/usages', method: 'GET', auth: 'Bearer owner-key', body: undefined },
      { path: '/gateway/work/usages', method: 'POST', auth: 'Bearer owner-key', body: { id: 'nightly-cleanup', action: 'disable' } },
      { path: '/gateway/work/usages', method: 'POST', auth: 'Bearer owner-key', body: { id: 'nightly-cleanup', action: 'rollback', version: 1 } },
      { path: '/gateway/work/usages', method: 'POST', auth: 'Bearer owner-key', body: { id: 'idea-inbox', action: 'rollback', version: 9 } },
    ])
  } finally {
    globalThis.fetch = realFetch
    delete globalThis.window
  }
})

test('the usage section waits for the host list, and a host problem still shows the known triggers', (t) => {
  const browser = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  t.after(() => Object.defineProperty(globalThis, 'navigator', browser))
  const page = (language, hostStatus) => {
    Object.defineProperty(globalThis, 'navigator', { value: { language }, configurable: true })
    return renderToStaticMarkup(createElement(SettingsPanel, {
      page: 'capabilities', navigate() {}, tasks: [], hostSettings: null, hostStatus, usageStatus: null, memoryRefresh: 0, locate() {}, onSetWorkKey() {},
      state: { extensions: [{ id: 'webhook', kind: 'trigger', eventType: 'ci.failed' }], runtime: { surfaces: [], workers: [] } },
    }))
  }
  const loading = page('zh-CN', null)
  assert.match(loading, /aria-label="用法"[\s\S]*她的用法都在这里[\s\S]*正在读取用法…/)
  // A trigger is listed once: not before the usage list has said which ones it already shows.
  assert.doesNotMatch(loading, /ci\.failed/)
  assert.match(page('en-US', null), /aria-label="Routines"[\s\S]*All of her routines[\s\S]*Loading routines…/)
  const offline = page('zh-CN', 'Gateway 未连接')
  assert.match(offline, /Gateway 未连接[\s\S]*其他触发器[\s\S]*ci\.failed/)
  assert.doesNotMatch(offline, /正在读取用法/)
  assert.match(page('en-US', 'Gateway 未连接'), /Other triggers[\s\S]*ci\.failed/)
})
