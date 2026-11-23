import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SkillStore } from '../host/protocol/skills.mjs'
import { installBuiltinUsages, readBuiltinUsages, usageRecords, validateBuiltinUsage } from '../host/protocol/usage.mjs'
import { reviewLedger, alreadyRecorded, STALE } from '../host/protocol/housekeeping.mjs'
import { ExtensionRegistry } from '../host/plugins/extensions/index.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { createTriggerService } from '../host/plugins/triggers/index.mjs'
import { createUsageService, handleUsageHttp } from '../host/plugins/usages/index.mjs'
import { createHousekeeping } from '../host/plugins/usages/housekeeping.mjs'
import { createGateway } from '../host/gateway/index.mjs'
import { approveExtension } from './fixtures/approve-extension.mjs'
import { createDiscoveryBridge } from '../host/gateway/bridges.mjs'
import { registerHousekeepingTool, turnRequestId } from '../host/plugins/usages/agent.mjs'

const shipped = fileURLToPath(new URL('../host/plugins/usages/builtin', import.meta.url))
const DAY = 86_400_000

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'whale-usages-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** A manifest directory holding one shipped usage, for the tests that follow a single usage through the mechanism. */
async function shippedOnly(t, id) {
  const dir = await temp(t)
  await copyFile(join(shipped, `${id}.json`), join(dir, `${id}.json`))
  return dir
}

async function stack(t, { now = () => Date.now(), schedules, only } = {}) {
  const home = await temp(t)
  const dir = only ? await shippedOnly(t, only) : shipped
  const skills = new SkillStore(home)
  const extensions = new ExtensionRegistry(home)
  const tasks = new TaskStore(home)
  const wakes = []
  const triggers = createTriggerService({ home, extensions, skills: () => skills, now,
    setTimer: () => ({}), clearTimer: () => {}, deliver: async (runId, text) => { wakes.push({ runId, text }); return true } })
  const usages = createUsageService({ home, skills, extensions, triggers: () => triggers, config: { schedules }, dir })
  const housekeeping = createHousekeeping({ home, tasks, extensions, triggers: () => triggers, now })
  return { home, skills, extensions, tasks, triggers, usages, housekeeping, wakes }
}

test('the shipped nightly cleanup is an ordinary usage record marked built-in', async (t) => {
  const { home, skills, extensions, usages, triggers } = await stack(t, { only: 'nightly-cleanup' })
  assert.deepEqual((await usages.install()).map(({ id, installed, version }) => [id, installed, version]), [['nightly-cleanup', true, 1]])
  await triggers.start()
  t.after(() => triggers.stop())

  const [record] = await usages.list()
  // One record: skill file + trigger + target bot + budget + acceptance check; only source and permissions set it apart.
  assert.deepEqual({ ...record, trigger: { ...record.trigger, nextRunAt: undefined } }, {
    id: 'nightly-cleanup', name: '夜间清理', source: 'built-in', status: 'active', version: 1, versions: [1], rollbackTo: [],
    skill: { file: 'skills/nightly-cleanup/SKILL.md', when: record.skill.when, load: 'trigger' },
    trigger: { id: 'nightly-cleanup', source: 'built-in', status: 'active', schedule: '30 3 * * *', state: 'enabled', nextRunAt: undefined },
    target: 'main', budget: { maxPerDay: 1, maxActions: 20 }, permissions: ['housekeeping'], acceptance: { cases: 5 },
  })
  assert.ok(Date.parse(record.trigger.nextRunAt) > Date.now())
  // Same files and ledgers as a self-written usage: a standard SKILL.md, a versioned copy, its cases, a ledger entry.
  const file = await readFile(join(home, 'skills/nightly-cleanup/SKILL.md'), 'utf8')
  assert.match(file, /^---\nname: nightly-cleanup\n/)
  assert.match(file, /- 来源: 内置/)
  assert.equal(JSON.parse(await readFile(join(home, 'skills/nightly-cleanup/cases.json'), 'utf8')).length, 5)
  const ledger = await extensions.get('nightly-cleanup')
  assert.deepEqual([ledger.kind, ledger.status, ledger.source, ledger.grantedBy, ledger.skill, ledger.target], ['trigger', 'active', 'built-in', 'built-in', 'nightly-cleanup', 'main'])
  assert.deepEqual((await extensions.readLedger()).map(({ transition, actor }) => [transition, actor]), [['activated', 'built-in']])
  // Trigger-loaded: it costs nothing in the standing prompt, and the listing tools still show it.
  assert.deepEqual(await skills.loaded(), [])
  assert.equal((await skills.list())[0].source, 'built-in')

  // Installing again changes nothing, whatever happened in between.
  assert.deepEqual((await usages.install()).map(({ installed }) => installed), [false])
  assert.equal((await skills.get('nightly-cleanup')).version, 1)
})

test('a shipped manifest must be a complete usage, and only the host can mark something built-in', async (t) => {
  const usage = (await readBuiltinUsages(shipped)).find(({ id }) => id === 'nightly-cleanup')
  const raw = JSON.parse(await readFile(join(shipped, 'nightly-cleanup.json'), 'utf8'))
  assert.equal(usage.trigger.schedule, '30 3 * * *')
  assert.throws(() => validateBuiltinUsage({ ...raw, source: 'self' }), /source "built-in"/)
  assert.throws(() => validateBuiltinUsage({ ...raw, trigger: { prompt: 'x' } }), /schedule or eventType/)
  assert.throws(() => validateBuiltinUsage({ ...raw, target: 'worker' }), /target/)
  assert.throws(() => validateBuiltinUsage({ ...raw, skill: { ...raw.skill, cases: undefined } }), /skill fields/)
  await assert.rejects(readBuiltinUsages(shipped, { schedules: { 'nightly-cleanup': 'whenever' } }), /Schedule must be/)
  const { skills, extensions } = await stack(t)
  // The model-facing paths cannot claim the built-in source or skip the gate.
  await assert.rejects(skills.write({ ...usage.skill }, { origin: 'built-in' }), /installed by the host/)
  const registered = await extensions.register({ id: 'mine', kind: 'trigger', schedule: '@daily', source: 'built-in' })
  assert.equal(registered.source, undefined)
  assert.equal(registered.status, 'proposed')
  // A usage she wrote herself is never overwritten by a shipped one with the same id.
  await skills.write({ ...usage.skill, load: undefined }, { gate: 'skip' })
  const [result] = await installBuiltinUsages({ home: skills.dir.replace(/\/skills$/, ''), usages: [usage], skills, extensions })
  assert.match(result.error, /self-written usage/)
  assert.equal((await skills.get('nightly-cleanup')).source, 'self')
  assert.equal(await extensions.get('nightly-cleanup'), null)
})

test('disable, enable and rollback work on a built-in like on any usage, and a reinstall never undoes them', async (t) => {
  let time = Date.parse('2026-11-20T03:29:00')
  const { home, skills, extensions, usages, triggers, wakes } = await stack(t, { now: () => time, only: 'nightly-cleanup' })
  await usages.install()
  await triggers.start()
  t.after(() => triggers.stop())
  const fire = async () => { time += DAY; return (await triggers.scheduler.refresh())[0] }

  const first = await fire()
  assert.equal(first.fired, true)
  // The wake carries the usage text, because a trigger-loaded usage is not in the system prompt.
  assert.match(wakes[0].text, /按用法「nightly-cleanup」处理/)
  assert.match(wakes[0].text, /<skill id="nightly-cleanup" status="active" version="1">[\s\S]*housekeeping review[\s\S]*<\/skill>/)

  // Disable: the skill is off and its trigger is skipped (not failed, no budget used).
  assert.equal((await usages.disable('nightly-cleanup', '太吵')).status, 'disabled')
  const skipped = await fire()
  assert.deepEqual([skipped.fired, skipped.skipped], [false, 'usage-disabled'])
  assert.equal(wakes.length, 1)
  assert.deepEqual((await usages.install()).map(({ installed }) => installed), [false])
  assert.equal((await skills.get('nightly-cleanup')).status, 'disabled')
  // Enable brings it back as it was, without a gate run or a trial: a built-in ships with the release.
  assert.equal((await usages.enable('nightly-cleanup')).status, 'active')
  assert.equal((await fire()).fired, true)
  assert.match(wakes[1].text, /<skill id="nightly-cleanup" status="active" version="1">/)

  // A new shipped release is a new version of the same usage; rollback returns to the old one and stays there.
  const usage = (await readBuiltinUsages(shipped)).find(({ id }) => id === 'nightly-cleanup')
  const next = { ...usage, release: 2, skill: { ...usage.skill, how: `${usage.skill.how}\n6. 新增的一步。` } }
  assert.deepEqual((await installBuiltinUsages({ home, usages: [next], skills, extensions })).map(({ installed, version }) => [installed, version]), [[true, 2]])
  assert.deepEqual((await usages.list())[0].rollbackTo, [1])
  const rolled = await usages.rollback('nightly-cleanup', undefined, '新版关得太狠')
  assert.deepEqual([rolled.version, rolled.status, rolled.source], [1, 'trial', 'built-in'])
  assert.doesNotMatch(await readFile(join(home, 'skills/nightly-cleanup/SKILL.md'), 'utf8'), /新增的一步/)
  assert.deepEqual((await installBuiltinUsages({ home, usages: [next], skills, extensions })).map(({ installed }) => installed), [false])
  assert.equal((await skills.get('nightly-cleanup')).version, 1)

  // A release shipped while the usage is disabled does not switch it back on.
  const trialSince = (await skills.get('nightly-cleanup')).trialSince
  time += 3_600_000
  await usages.disable('nightly-cleanup')
  const third = { ...next, release: 3, skill: { ...next.skill, how: `${next.skill.how}\n7. 再一步。` } }
  await installBuiltinUsages({ home, usages: [third], skills, extensions })
  assert.deepEqual([(await skills.get('nightly-cleanup')).status, (await skills.get('nightly-cleanup')).version], ['disabled', 3])

  // Revoking the trigger (extension_revoke) also holds across an upgrade; enable restores it from the shipped manifest.
  await extensions.revoke('nightly-cleanup', { actor: 'user' })
  await installBuiltinUsages({ home, usages: [{ ...third, release: 4, trigger: { ...third.trigger, prompt: '换了说明' } }], skills, extensions })
  assert.equal((await extensions.get('nightly-cleanup')).status, 'revoked')
  // It was on trial after the rollback when it was switched off, so that is what comes back, on the same clock.
  const restored = await usages.enable('nightly-cleanup')
  assert.deepEqual([restored.status, restored.trigger.status, restored.trigger.source], ['trial', 'active', 'built-in'])
  assert.equal((await skills.get('nightly-cleanup')).trialSince, trialSince)
  assert.equal('disabledFrom' in await skills.get('nightly-cleanup'), false)
  await usages.disable('nightly-cleanup')
  await usages.disable('nightly-cleanup')
  assert.equal((await usages.enable('nightly-cleanup')).status, 'trial')
})

test('a built-in switched off by an older release comes back active', async (t) => {
  const { home, skills, usages } = await stack(t, { only: 'nightly-cleanup' })
  await usages.install()
  await usages.disable('nightly-cleanup')
  // The index as the previous release left it: no note of the state it was switched off in.
  const file = join(home, 'skills/index.json')
  const index = JSON.parse(await readFile(file, 'utf8'))
  delete index.items[0].disabledFrom
  await writeFile(file, JSON.stringify(index))
  assert.equal((await new SkillStore(home).activate('nightly-cleanup')).status, 'active')
  assert.equal((await skills.get('nightly-cleanup')).status, 'active')
})

test('a trigger runs its usage only while a version is in effect: a draft does not run, a written version runs at once', async (t) => {
  let time = Date.parse('2026-11-20T10:00:00Z')
  const { skills, extensions, usages, triggers, wakes } = await stack(t, { now: () => time })
  await triggers.start()
  t.after(() => triggers.stop())
  const draft = (how) => ({ id: 'idea-inbox', name: '点子收件箱', when: '他说记一下', how, writes: 'notes/ideas.md', trigger: 'idea-inbox' })
  const emit = async () => { time += 10 * 60_000; return (await triggers.emit('idea.captured', { text: '做个周报' }))[0] }
  const record = async () => (await usages.list()).find(({ id }) => id === 'idea-inbox')

  // She only kept a draft and Sam approved its trigger card: nothing is in effect, so the trigger does not run it.
  await skills.write(draft('追加到 ideas 笔记'), { draft: true })
  await extensions.register({ id: 'idea-inbox', kind: 'trigger', name: '点子收件箱', eventType: 'idea.captured', skill: 'idea-inbox' })
  await approveExtension(extensions, 'idea-inbox')
  assert.deepEqual([(await record()).status, (await record()).trigger.status, (await record()).acceptance.gate], ['draft', 'active', undefined])
  const waiting = await emit()
  assert.deepEqual([waiting.fired, waiting.skipped], [false, 'usage-not-accepted'])
  // Not counted as a trigger failure or against the daily limit.
  const held = (await triggers.states()).find(({ id }) => id === 'idea-inbox')
  assert.deepEqual([held.state, held.failures, held.runsLastDay, held.lastRun.skipped], ['enabled', 0, 0, 'usage-not-accepted'])
  assert.equal(wakes.length, 0)

  // Put into effect, the same trigger runs it on the next event: no replay stands in between.
  await skills.activate('idea-inbox')
  assert.equal((await emit()).fired, true)
  assert.match(wakes[0].text, /按用法「idea-inbox」处理/)

  // A version she writes is the one the trigger runs from then on; rolling back returns to the one before.
  await skills.write(draft('追加到 ideas 笔记，写明日期'))
  assert.deepEqual([(await record()).status, (await record()).version, (await record()).rollbackTo], ['trial', 2, [1]])
  assert.equal((await emit()).fired, true)
  assert.match((await skills.effectiveText('idea-inbox')).text, /写明日期/)
  await usages.rollback('idea-inbox')
  assert.deepEqual([(await record()).status, (await record()).version], ['trial', 1])
  assert.equal((await emit()).fired, true)
  assert.doesNotMatch((await skills.effectiveText('idea-inbox')).text, /写明日期/)
  await usages.disable('idea-inbox')
  assert.equal((await emit()).skipped, 'usage-disabled')
  // A self-written usage starts its trial again when switched back on.
  assert.equal((await usages.enable('idea-inbox')).status, 'trial')
  assert.equal((await emit()).fired, true)
  assert.equal(wakes.length, 4)
})

test('automation discovery ships as a second built-in: a usage text on a weekly trigger, with no permission of its own', async (t) => {
  let time = new Date(2026, 10, 22, 12, 0).getTime() // a Sunday noon, host local time
  const { home, skills, extensions, usages, triggers, housekeeping, wakes } = await stack(t, { now: () => time })
  assert.deepEqual((await usages.install()).map(({ id, installed, version }) => [id, installed, version]),
    [['automation-discovery', true, 1], ['nightly-cleanup', true, 1]])
  await triggers.start()
  t.after(() => triggers.stop())

  const record = (await usages.list()).find(({ id }) => id === 'automation-discovery')
  assert.deepEqual({ ...record, trigger: { ...record.trigger, nextRunAt: undefined } }, {
    id: 'automation-discovery', name: '找值得自动化的事', source: 'built-in', status: 'active', version: 1, versions: [1], rollbackTo: [],
    skill: { file: 'skills/automation-discovery/SKILL.md', when: record.skill.when, load: 'trigger' },
    trigger: { id: 'automation-discovery', source: 'built-in', status: 'active', schedule: '0 20 * * 0', state: 'enabled', nextRunAt: undefined },
    target: 'main', budget: { maxPerDay: 1 }, permissions: [], acceptance: { cases: 6 },
  })
  // Weekly, Sunday evening: he is awake to answer, and a week of requests is behind him.
  const next = new Date(record.trigger.nextRunAt)
  assert.deepEqual([next.getDay(), next.getHours(), next.getMinutes()], [0, 20, 0])
  // Installed without a confirmation card, and it costs nothing in the standing prompt.
  assert.deepEqual([(await extensions.get('automation-discovery')).status, (await extensions.get('automation-discovery')).permissions], ['active', undefined])
  assert.deepEqual(await skills.loaded(), [])

  // 20:00 comes: one wake in the main room carrying the whole usage. The cleanup is not due until 03:30.
  time = new Date(2026, 10, 22, 20, 0, 30).getTime()
  const runs = await triggers.scheduler.refresh()
  assert.deepEqual(runs.map(({ id, fired }) => [id, fired]), [['automation-discovery', true]])
  assert.equal(wakes.length, 1)
  assert.match(wakes[0].text, /按用法「automation-discovery」处理/)
  assert.match(wakes[0].text, /要做的事：回顾最近一周/)
  const text = wakes[0].text.match(/<skill id="automation-discovery" status="active" version="1">([\s\S]*)<\/skill>/)[1]
  // The whole behaviour is this text: where to look, what counts as repeated, what not to propose again, and that she only asks.
  for (const step of [/memory\/YYYY-MM-DD\.md/, /至少出现 3 次/, /skill list 和 extension_list/, /recall 查「自动化提议」/, /note_today/, /只回「（无事）」/, /一次运行只提一件/, /他只会收到你最后那一段回复/,
    /不写用法、不登记触发器/, /他答应之后[\s\S]*skill write[\s\S]*trigger_register/]) assert.match(text, step)
  // No permission travels with the run: the one gated tool refuses it like any ordinary turn.
  assert.deepEqual((await triggers.grant(wakes[0].runId)).trigger.permissions, undefined)
  await assert.rejects(housekeeping.authorize(wakes[0].runId), /housekeeping 只在获准的例行触发运行里可用/)
  // At most one run a day, whatever the schedule is moved to.
  time += 60_000
  await triggers.scheduler.refresh()
  assert.equal(wakes.length, 1)

  // The same switches as any usage: off means the next Sunday is skipped, and the other built-in is untouched.
  assert.equal((await usages.disable('automation-discovery', '不用提')).status, 'disabled')
  time = new Date(2026, 10, 29, 20, 0, 30).getTime()
  const skipped = (await triggers.scheduler.refresh()).filter(({ id }) => id === 'automation-discovery')
  assert.deepEqual(skipped.map(({ fired, skipped: why }) => [fired, why]), [[false, 'usage-disabled']])
  assert.equal((await skills.get('nightly-cleanup')).status, 'active')
  assert.equal((await usages.enable('automation-discovery')).status, 'active')
  assert.equal(JSON.parse(await readFile(join(home, 'skills/automation-discovery/cases.json'), 'utf8')).length, 6)
})

test('a deployment can move the run time; the usage version does not change for that', async (t) => {
  const { skills, extensions, usages } = await stack(t, { schedules: { 'nightly-cleanup': '@every 20s' } })
  await usages.install()
  assert.equal((await extensions.get('nightly-cleanup')).schedule, '@every 20s')
  assert.equal((await skills.get('nightly-cleanup')).version, 1)
})

test('usage HTTP entry lists records and switches them', async (t) => {
  const { usages } = await stack(t, { only: 'nightly-cleanup' })
  await usages.install()
  const call = async (method, body) => {
    let status
    let text = ''
    const res = { writeHead: (code) => { status = code }, end: (chunk) => { text = chunk } }
    const handled = await handleUsageHttp({ method }, res, new URL('http://x/whale/work/usages'), { usages, readBody: async () => body })
    return { handled, status, ...JSON.parse(text) }
  }
  assert.equal(await handleUsageHttp({ method: 'GET' }, {}, new URL('http://x/whale/work/other'), { usages }), false)
  assert.deepEqual((await call('GET')).usages.map(({ id, source, status }) => [id, source, status]), [['nightly-cleanup', 'built-in', 'active']])
  assert.equal((await call('POST', { action: 'disable', id: 'nightly-cleanup' })).usage.status, 'disabled')
  assert.equal((await call('POST', { action: 'enable', id: 'nightly-cleanup' })).usage.status, 'active')
  const refused = await call('POST', { action: 'rollback', id: 'nightly-cleanup' })
  assert.deepEqual([refused.status, refused.error], [400, 'No earlier version that was in effect to roll back to'])
  assert.equal((await call('POST', { action: 'delete', id: 'nightly-cleanup' })).status, 400)
})

test('the Web gateway passes the usage list and its switches through to the host for the owner only', async (t) => {
  const { skills, extensions, usages } = await stack(t, { only: 'nightly-cleanup' })
  await usages.install()
  // A usage she wrote herself: a skill that passed its check twice, and its approved trigger.
  const mine = { id: 'idea-inbox', name: '点子收件箱', when: '他说记一下', how: '追加到 ideas 笔记', writes: 'notes/ideas.md', trigger: 'idea-inbox',
    cases: ['记一下：做个周报', '这个点子先放着', '帮我记个想法'].map((input) => ({ input, expect: '写进 ideas 笔记' })) }
  await skills.write(mine, { gate: 'skip' })
  await skills.write({ ...mine, how: '追加到 ideas 笔记并回一句', reason: '他要回执' }, { gate: 'skip' })
  await extensions.register({ id: 'idea-inbox', kind: 'trigger', name: '点子收件箱', eventType: 'idea.captured', skill: 'idea-inbox' })
  await approveExtension(extensions, 'idea-inbox')

  const host = createServer((req, res) => {
    if (req.headers['x-whale-secret'] !== 'test-host-key') return void res.writeHead(403).end()
    void handleUsageHttp(req, res, new URL(req.url, 'http://127.0.0.1'), {
      usages, readBody: async (request) => JSON.parse((await Array.fromAsync(request)).join('')),
    }).then((handled) => { if (!handled) res.writeHead(404).end() })
  })
  host.listen(0, '127.0.0.1')
  await once(host, 'listening')
  t.after(() => new Promise((resolve) => host.close(resolve)))
  const bridge = createDiscoveryBridge({ baseUrl: `http://127.0.0.1:${host.address().port}`, secret: 'test-host-key' })
  const srv = await createGateway({ workBridge: bridge.work }).startServer({ secret: 'test-owner-key' })
  t.after(() => srv.close())
  const call = async (body, key = 'test-owner-key') => {
    const res = await fetch(`${srv.url}/gateway/work/usages`, {
      method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    })
    return { status: res.status, ...await res.json() }
  }

  assert.equal((await call(undefined, 'someone-else')).status, 403)
  assert.equal((await call({ action: 'disable', id: 'nightly-cleanup' }, 'someone-else')).status, 403)
  const listed = await call()
  assert.deepEqual(listed.usages.map(({ id, source, status, version, rollbackTo }) => [id, source, status, version, rollbackTo]),
    [['nightly-cleanup', 'built-in', 'active', 1, []], ['idea-inbox', 'self', 'trial', 2, [1]]])
  assert.deepEqual(listed.usages.map(({ trigger }) => [trigger.status, trigger.schedule ?? trigger.eventType]), [['active', '30 3 * * *'], ['active', 'idea.captured']])

  assert.equal((await call({ action: 'disable', id: 'idea-inbox' })).usage.status, 'disabled')
  assert.equal((await skills.get('idea-inbox')).status, 'disabled')
  assert.equal((await call({ action: 'enable', id: 'idea-inbox' })).usage.status, 'trial')
  const rolled = await call({ action: 'rollback', id: 'idea-inbox', version: 1 })
  assert.deepEqual([rolled.usage.version, rolled.usage.rollbackTo], [1, [2]])
  assert.equal((await call({ action: 'disable', id: 'nightly-cleanup' })).usage.status, 'disabled')
  assert.equal((await call({ action: 'enable', id: 'nightly-cleanup' })).usage.status, 'active')

  // The host's refusals reach the page with their reason instead of a generic failure.
  const refused = await call({ action: 'rollback', id: 'nightly-cleanup', version: 7 })
  assert.deepEqual([refused.status, refused.error], [400, 'No earlier version that was in effect to roll back to'])
  assert.equal((await call({ action: 'delete', id: 'idea-inbox' })).status, 400)
  assert.equal((await call({ action: 'enable', id: 'no-such-usage' })).status, 404)

  // A gateway whose host bridge predates usages answers 503 rather than a missing route.
  const { readUsages, changeUsage, ...older } = bridge.work
  const old = await createGateway({ workBridge: older }).startServer({ secret: 'test-owner-key' })
  t.after(() => old.close())
  assert.equal((await fetch(`${old.url}/gateway/work/usages`, { headers: { authorization: 'Bearer test-owner-key' } })).status, 503)
})

const at = (now, days) => new Date(now - days * DAY).toISOString()

test('review marks only what is really stale and lists what nobody was told about', () => {
  const now = Date.parse('2026-11-22T03:30:00Z')
  const card = (kind, days, decision) => ({ id: `card-${kind}`, kind, at: at(now, days), ...(decision && { decision }) })
  const review = reviewLedger({ now,
    tasks: [
      { id: 'old', title: '整理旧照片', status: 'open', updatedAt: at(now, 9) },
      { id: 'fresh', title: '写周报', status: 'in_progress', updatedAt: at(now, 2) },
      { id: 'running', title: '跑迁移', status: 'in_progress', updatedAt: at(now, 12) },
      { id: 'delivered', title: '导出 CSV', status: 'in_review', updatedAt: at(now, 10), currentCardId: 'card-delivery', cards: [card('delivery', 5)] },
      { id: 'asked', title: '选域名', status: 'blocked', updatedAt: at(now, 8), currentCardId: 'card-question', cards: [card('question', 8)] },
      { id: 'future', title: '订机票', status: 'open', updatedAt: at(now, 20), promises: [{ id: 'p-future', status: 'open', dueAt: at(now, -3), outcome: '订好机票' }] },
      { id: 'late', title: '修登录', status: 'in_progress', updatedAt: at(now, 1), promises: [{ id: 'p-late', status: 'open', dueAt: at(now, 2), outcome: '修好登录' }] },
      { id: 'stalled', title: '查日志', status: 'in_progress', updatedAt: at(now, 3) },
      { id: 'gone', title: '旧需求', status: 'cancelled', updatedAt: at(now, 30), promises: [{ id: 'p-gone', status: 'open', dueAt: at(now, 20), outcome: '交付旧需求' }] },
      { id: 'done', title: '已完成', status: 'done', updatedAt: at(now, 30), promises: [{ id: 'p-done', status: 'delivered', dueAt: at(now, 31), outcome: 'x' }] },
    ],
    works: [{ id: 'w1', taskId: 'running', running: true }, { id: 'w2', taskId: 'stalled', running: false, pending: [] }],
    reminders: [
      { id: 'r-zombie', status: 'open', dueAt: at(now, 3), outcome: '提醒他续费域名', wakeAcceptedAt: at(now, 3) },
      { id: 'r-due', status: 'open', dueAt: at(now, 3), outcome: '还没叫醒过的提醒' },
      { id: 'r-next', status: 'open', dueAt: at(now, -1), outcome: '明天提醒他开会' },
      { id: 'r-closed', status: 'withdrawn', dueAt: at(now, 9), outcome: 'x', wakeAcceptedAt: at(now, 9) },
    ],
    proposals: [
      { id: 'dead-card', kind: 'connector', name: '日历', status: 'proposed', createdAt: at(now, 1) },
      { id: 'live-card', kind: 'connector', name: '邮箱', status: 'proposed', createdAt: at(now, 1) },
      { id: 'just-now', kind: 'trigger', name: '晨报', status: 'proposed', createdAt: new Date(now - 60_000).toISOString() },
    ],
    liveProposalIds: ['live-card'],
    triggers: [{ id: 'weekly-digest', state: 'invalid', reason: '连续 3 次失败' }, { id: 'ok', state: 'enabled' }],
  })
  assert.deepEqual(review.stale.map(({ ref }) => ref),
    ['task:old', 'task:asked', 'promise:gone:p-gone', 'reminder:r-zombie', 'proposal:dead-card'])
  assert.match(review.stale[0].why, /9 天没有任何进展/)
  assert.match(review.stale[1].why, /提问卡等了 8 天/)
  assert.deepEqual(review.open.map(({ ref }) => ref),
    ['task:fresh', 'task:running', 'task:delivered', 'task:future', 'task:late', 'task:stalled', 'reminder:r-due', 'reminder:r-next'])
  // Longest wait first; finished work waiting for him is reported, never closed.
  assert.deepEqual(review.problems.map(({ kind, ref, days }) => [kind, ref, days]),
    [['waiting-acceptance', 'task:delivered', 5], ['stalled', 'task:stalled', 3], ['overdue-promise', 'task:late', 2], ['trigger-off', 'trigger:weekly-digest', 0]])
  assert.equal(STALE.taskDays, 7)
  assert.equal(alreadyRecorded('周五提醒他交报销单', { reminders: [{ status: 'open', outcome: '周五提醒他交报销单。' }] }), true)
  assert.equal(alreadyRecorded('周五提醒他交报销单', { tasks: [{ status: 'done', title: '周五提醒他交报销单' }], reminders: [{ status: 'withdrawn', outcome: '周五提醒他交报销单' }] }), false)
})

async function seeded(t) {
  let time = Date.parse('2026-11-20T03:29:00')
  const s = await stack(t, { now: () => time })
  const now = () => time
  await s.usages.install()
  await s.triggers.start()
  t.after(() => s.triggers.stop())
  const state = { version: 1, workSeq: 0, items: [
    { id: 'old', title: '整理旧照片', goal: '整理旧照片', status: 'open', createdAt: at(time, 9), updatedAt: at(time, 9), comments: [],
      promises: [{ id: 'p-old', requestId: 'seed-1', status: 'open', dueAt: at(time, 4), outcome: '整理好旧照片', messageRef: 'seed', wakeAcceptedAt: at(time, 4) }] },
    { id: 'fresh', title: '写周报', goal: '写周报', status: 'in_progress', createdAt: at(time, 2), updatedAt: at(time, 2), comments: [] },
    { id: 'gone', title: '旧需求', goal: '旧需求', status: 'cancelled', createdAt: at(time, 30), updatedAt: at(time, 30), comments: [],
      promises: [{ id: 'p-gone', requestId: 'seed-2', status: 'open', dueAt: at(time, 20), outcome: '交付旧需求', messageRef: 'seed', wakeAcceptedAt: at(time, 20) }] },
  ], reminders: [
    { id: 'r-zombie', requestId: 'seed-3', status: 'open', dueAt: at(time, 3), outcome: '提醒他续费域名', messageRef: 'seed', wakeAcceptedAt: at(time, 3) },
  ] }
  await mkdir(join(s.home, 'tasks'), { recursive: true })
  await writeFile(join(s.home, 'tasks/index.json'), JSON.stringify(state))
  // A grant proposal whose confirmation card died with an earlier host process.
  await s.extensions.register({ id: 'dead-card', kind: 'connector', name: '日历', transport: 'http', endpoint: 'https://example.test' })
  await s.extensions.change((ledger) => { ledger.items.find(({ id }) => id === 'dead-card').createdAt = at(time, 1) })
  await mkdir(join(s.home, 'workspace/memory'), { recursive: true })
  await writeFile(join(s.home, 'workspace/memory/2026-11-20.md'), '- 21:14 她说：好，周五下午三点前我提醒你交报销单。\n- 21:20 （无事）\n')
  // Let the re-arm caused by the ledger change settle before the clock moves.
  await s.triggers.scheduler.refresh()
  time += DAY + 2 * 3_600_000
  const [fired] = await s.triggers.scheduler.refresh()
  return { ...s, now, runId: fired.runId, advance: (ms) => { time += ms } }
}

test('a granted run closes exactly the stale entries, files what was missed and reports once', async (t) => {
  const { home, tasks, extensions, housekeeping, triggers, runId, now } = await seeded(t)
  const run = await housekeeping.authorize(runId)
  assert.equal(run.trigger.id, 'nightly-cleanup')
  const review = await housekeeping.review(run)
  assert.deepEqual(review.stale.map(({ ref }) => ref), ['task:old', 'promise:gone:p-gone', 'reminder:r-zombie', 'proposal:dead-card'])
  assert.deepEqual(review.said, ['2026-11-21 21:14 她说：好，周五下午三点前我提醒你交报销单。'].map((line) => line.replace('2026-11-21', '2026-11-20')))
  assert.equal(review.actionsLeft, 20)
  assert.match(review.now, /^2026-11-21T05:29:00[+-]\d\d:\d\d$/)

  // Only stale entries can be closed, each with a reason.
  await assert.rejects(housekeeping.close(run, { ref: 'task:fresh', reason: '看着没用' }), /不在 stale 里/)
  await assert.rejects(housekeeping.close(run, { ref: 'task:old' }), /reason/)
  for (const { ref } of review.stale) await housekeeping.close(run, { ref, reason: '过期了' })
  await assert.rejects(housekeeping.close(run, { ref: 'task:old', reason: '再关一次' }), /不在 stale 里/)
  const old = await tasks.get('old')
  assert.deepEqual([old.status, old.promises[0].status, old.comments.at(-1).author, old.comments.at(-1).body], ['cancelled', 'withdrawn', 'housekeeping', '例行清理关闭：过期了'])
  assert.equal((await tasks.get('fresh')).status, 'in_progress')
  assert.equal((await tasks.get('gone')).promises[0].status, 'withdrawn')
  assert.deepEqual((await tasks.listReminders()).map(({ id, status }) => [id, status]), [['r-zombie', 'withdrawn']])
  assert.equal((await extensions.get('dead-card')).status, 'rejected')
  assert.deepEqual((await housekeeping.review(run)).stale, [])

  // File what was said but never recorded; the same thing is not filed twice.
  const filed = await housekeeping.file(run, { kind: 'reminder', text: '提醒他交报销单', dueAt: '2026-11-27T15:00:00+08:00', evidence: review.said[0] })
  assert.match(filed.filed, /^reminder:/)
  await assert.rejects(housekeeping.file(run, { kind: 'reminder', text: '提醒他交报销单。' }), /已经有同样内容/)
  await assert.rejects(housekeeping.file(run, { kind: 'reminder', text: '昨天的事', dueAt: '2026-11-01T09:00:00+08:00' }), /将来时间/)
  const task = await housekeeping.file(run, { kind: 'task', text: '把相册导出脚本改成增量备份' })
  assert.deepEqual([(await tasks.get(task.filed.slice(5))).status, (await tasks.get(task.filed.slice(5))).labels], ['open', ['housekeeping']])

  // One problem per run, delivered as a reminder so it reaches him outside quiet hours.
  await housekeeping.report(run, { problem: '导出 CSV 的交付等你验收 5 天了，需要你看一眼。' })
  await assert.rejects(housekeeping.report(run, { problem: '还有一件' }), /已经报过一件/)
  const reminders = (await tasks.listReminders()).filter(({ status }) => status === 'open')
  assert.deepEqual(reminders.map(({ outcome }) => outcome), ['提醒他交报销单', '例行清理发现一个问题：导出 CSV 的交付等你验收 5 天了，需要你看一眼。'])
  assert.equal(Date.parse(reminders[1].dueAt), now() + 60_000)
  assert.equal(await tasks.nextPromiseWakeAt(), now() + 60_000)

  const journal = (await readFile(join(home, 'housekeeping/runs.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(journal.every((entry) => entry.runId === runId && entry.trigger === 'nightly-cleanup'))
  assert.deepEqual(journal.map(({ action }) => action), ['review', 'close', 'close', 'close', 'close', 'review', 'file', 'file', 'report'])
  // A run files at most three things, however many actions it has left.
  await housekeeping.file(run, { kind: 'task', text: '给博客换一个评论系统' })
  await assert.rejects(housekeeping.file(run, { kind: 'task', text: '整理书签里的稍后读' }), /最多补记 3 条/)
  assert.equal((await triggers.grant(runId)).trigger.id, 'nightly-cleanup')
})

test('housekeeping is refused outside a granted run and stops at the run budget', async (t) => {
  const { extensions, housekeeping, triggers, usages, runId, advance, home } = await seeded(t)
  await assert.rejects(housekeeping.authorize(null), /只在获准的例行触发运行里可用/)
  await assert.rejects(housekeeping.authorize('trigger:nightly-cleanup:123'), /只在获准/)
  // A trigger without the permission gets nothing, even for a run that really fired.
  await extensions.install({ id: 'plain', kind: 'trigger', schedule: '@every 1h', prompt: 'x' })
  await triggers.scheduler.refresh()
  advance(3_700_000)
  const fired = (await triggers.scheduler.refresh()).find(({ id }) => id === 'plain')
  assert.equal(fired.fired, true)
  assert.equal((await triggers.grant(fired.runId)).trigger.id, 'plain')
  await assert.rejects(housekeeping.authorize(fired.runId), /只在获准/)
  // The grant ends with the run window, and at once when the trigger is revoked.
  assert.equal((await housekeeping.authorize(runId)).runId, runId)
  await extensions.revoke('nightly-cleanup', { actor: 'user' })
  await assert.rejects(housekeeping.authorize(runId), /只在获准/)
  await usages.enable('nightly-cleanup')
  advance(3 * 3_600_000)
  await assert.rejects(housekeeping.authorize(runId), /只在获准/)

  // Budget: a run cannot make more changes than its usage allows.
  const run = { runId: 'trigger:tiny:1', trigger: { id: 'tiny', permissions: ['housekeeping'], maxActions: 2 } }
  await housekeeping.close(run, { ref: 'task:old', reason: '过期' })
  await housekeeping.close(run, { ref: 'reminder:r-zombie', reason: '过期' })
  await assert.rejects(housekeeping.close(run, { ref: 'proposal:dead-card', reason: '过期' }), /改动次数已用完（上限 2）/)
  assert.equal((await extensions.get('dead-card')).status, 'proposed')
  assert.equal((await readFile(join(home, 'housekeeping/runs.jsonl'), 'utf8')).trim().split('\n').length, 2)
})

test('the tool takes the run from the turn input, and answers a plain turn with a refusal', async (t) => {
  const { housekeeping, runId } = await seeded(t)
  let tool
  registerHousekeepingTool({ tools: { register: (definition) => { tool = definition; return () => {} } } }, housekeeping)
  const turn = (events) => ({ agent: { session: { snapshotEvents: () => events } } })
  const wake = { type: 'user/message', data: { id: 'm1', source: { kind: 'user', rpcId: runId }, content: [] } }
  const chat = { type: 'user/message', data: { id: 'm2', source: { kind: 'user', rpcId: 'web-123' }, content: [] } }
  const confirmation = { type: 'user/message', data: { id: 'm3', source: { kind: 'whale-confirmation' }, content: [] } }
  assert.equal(turnRequestId(turn([chat, wake, confirmation])), runId)
  assert.equal(turnRequestId(turn([wake, { type: 'agent/inbox/spliced', data: { inserted: [chat.data] } }])), 'web-123')
  assert.equal(turnRequestId(turn([])), null)

  const ok = await tool.execute({ action: 'review' }, turn([chat, wake]))
  assert.equal(ok.ok, true)
  assert.equal(ok.stale.length, 4)
  // He spoke after the wake: the turn is his now, and housekeeping is off.
  const refused = await tool.execute({ action: 'close', ref: 'task:old', reason: '过期' }, turn([wake, chat]))
  assert.deepEqual([refused.ok, /只在获准的例行触发运行里可用/.test(refused.error)], [false, true])
  // An action outside the fixed set never reaches the host service.
  await assert.rejects(async () => tool.execute({ action: 'purge' }, turn([wake])), /"action" must be one of/)
})
