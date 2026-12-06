import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGoalService, goalToolSpecs } from 'whale-girl-bot/plugins/goal'
import { createLocalDshWorkerRuntime } from 'whale-girl-bot/plugins/worker/local-runtime'
import { convergedWorkerToolSpecs } from 'whale-girl-bot/plugins/worker/v2-tools'
import { channelToolSpecs } from 'whale-girl-bot/gateway/channel-tools'
import { loadPersonaText } from 'whale-girl-bot/plugins/persona-whale/agent'
import { parseHistoryRef } from 'whale-girl-bot/plugins/history-read'

test('persona files have zero unconsumed YAML frontmatter and assemble in IDENTITY -> WORLD -> VALUES -> SOUL order', () => {
  for (const name of ['IDENTITY.md', 'WORLD.md', 'VALUES.md', 'SOUL.md']) {
    const raw = readFileSync(join(process.cwd(), 'host', 'personas', name), 'utf8').trimStart()
    assert.ok(raw.length > 0, `${name} must not be empty`)
    assert.equal(raw.startsWith('---'), false, `${name} must not start with YAML frontmatter`)
  }
  const emptyDir = mkdtempSync(join(tmpdir(), 'wg-ax-persona-'))
  try {
    const assembled = loadPersonaText({ personaDir: emptyDir })
    const iIdx = assembled.indexOf('## IDENTITY')
    const wIdx = assembled.indexOf('## WORLD')
    const vIdx = assembled.indexOf('## VALUES')
    const sIdx = assembled.indexOf('## SOUL')
    assert.ok(iIdx >= 0 && wIdx > iIdx && vIdx > wIdx && sIdx > vIdx, 'static prompt must follow IDENTITY -> WORLD -> VALUES -> SOUL order')
  } finally {
    rmSync(emptyDir, { recursive: true, force: true })
  }
})

test('goal_* and schedule_* accept simplified params and resolve by unique prefix or slug', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wg-ax-goal-'))
  try {
    const schedules = new Map()
    const scheduleSvc = {
      async create(req) {
        const id = `sched_${schedules.size + 1}abcdef`
        const item = { id, ...req, active: true, updatedAt: '2026-11-29T00:00:00Z' }
        schedules.set(id, item)
        return item
      },
      async catalog() { return [...schedules.values()] },
      async view({ id }) { return schedules.get(id) },
      async edit(req) {
        const cur = schedules.get(req.id)
        if (req.action === 'delete') {
          schedules.delete(req.id)
          return { id: req.id, deleted: true }
        }
        Object.assign(cur, req.patch || {})
        return cur
      },
    }
    const svc = createGoalService({ storePath: join(dir, 'goals.json'), schedule: scheduleSvc })
    const tools = Object.fromEntries(goalToolSpecs(svc).map((t) => [t.name, t]))

    // Tool schemas expose clean parameter names without redundant prefixes.
    assert.deepEqual(tools.goal_get.parameters.required, ['id'])
    assert.deepEqual(tools.goal_update.parameters.required, ['id'])
    assert.deepEqual(tools.schedule_create.parameters.required, ['goal', 'title', 'rrule', 'prompt'])

    const created = await tools.goal_create.execute({ title: 'Daily AI Brief', description: 'Send morning brief' })
    const shortPrefix = created.goal_id.slice(0, 8)

    // Lookup by slug and by short prefix both resolve to the exact goal.
    const bySlug = await tools.goal_get.execute({ id: created.slug })
    assert.equal(bySlug.goal_id, created.goal_id)
    const byPrefix = await tools.goal_update.execute({ id: shortPrefix, entry: 'Updated via prefix' })
    assert.equal(byPrefix.goal_id, created.goal_id)

    // Schedule creation via goal slug, view/edit via schedule prefix.
    const sch = await tools.schedule_create.execute({
      goal: created.slug,
      title: 'Morning Run',
      rrule: 'FREQ=DAILY;BYHOUR=8',
      prompt: 'Run brief',
    })
    const schView = await tools.schedule_view.execute({ id: sch.id.slice(0, 7) })
    assert.equal(schView.id, sch.id)
    const schEdit = await tools.schedule_edit.execute({ id: sch.id.slice(0, 7), action: 'update', active: false })
    assert.equal(schEdit.id, sch.id)
    assert.equal(schEdit.active, false)

    // whale:// (and legacy app://) addresses resolve to the same objects as plain ids.
    assert.equal((await tools.goal_get.execute({ id: `whale://goal/${created.goal_id}` })).goal_id, created.goal_id)
    assert.equal((await tools.goal_get.execute({ id: `app://goals/${created.goal_id}` })).goal_id, created.goal_id)
    assert.equal((await tools.schedule_view.execute({ id: `whale://schedule/${sch.id}` })).id, sch.id)
    await assert.rejects(
      () => tools.goal_get.execute({ id: `whale://worker/${created.goal_id}` }),
      /whale:\/\/goal\/<id>/,
    )

    // Actionable error lists active goals.
    await assert.rejects(
      () => tools.goal_get.execute({ id: 'nonexistent-xyz' }),
      (err) => err.message.includes('daily-ai-brief'),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worker_* and channel_* expose simplified id/channel params and prefix matching', async () => {
  const prompts = []
  const ctx = {
    emit() {},
    sessionController: {
      async create() {},
      async prompt(req) { prompts.push(req) },
      async cancel() {},
    },
  }
  const runtime = createLocalDshWorkerRuntime({ ctx, listPresets: async () => [{ id: 'worker-general', name: '通用' }] })
  const workerTools = Object.fromEntries(convergedWorkerToolSpecs(runtime).map((t) => [t.name, t]))
  assert.deepEqual(workerTools.worker_send.parameters.required, ['id'])
  assert.deepEqual(workerTools.worker_stop.parameters.required, ['id'])

  const spawned = await workerTools.worker_spawn.execute({ prompt: 'Inspect logs' })
  const prefix = spawned.worker_id.slice(0, 7)
  const sent = await workerTools.worker_send.execute({ id: prefix, message: 'Focus on errors', interrupt: true })
  assert.equal(sent.worker_id, spawned.worker_id)
  const viaUri = await workerTools.worker_send.execute({ id: `whale://worker/${spawned.worker_id}`, message: 'Also check warnings' })
  assert.equal(viaUri.worker_id, spawned.worker_id)
  const stopped = await workerTools.worker_stop.execute({ id: prefix })
  assert.equal(stopped.worker_id, spawned.worker_id)
  assert.equal(stopped.status, 'interrupted')

  let sentChannel = null
  const channelTools = Object.fromEntries(channelToolSpecs({
    async listChannelStates() { return [] },
    async sendToChannel(req) { sentChannel = req.channelId; return { delivered: true, channel_id: req.channelId } },
    async performChannelAction(req) { return { ok: true, channel: req.channelId } },
  }).map((t) => [t.name, t]))
  // text moved out of schema-required when stickers arrived: a sticker-only send is valid,
  // and validation (text or sticker) happens in execute where the error can say why.
  assert.deepEqual(channelTools.channel_send.parameters.required, ['channel'])
  assert.deepEqual(channelTools.channel_action.parameters.required, ['channel', 'action'])
  await channelTools.channel_send.execute({ channel: 'feishu', text: 'hello' })
  assert.equal(sentChannel, 'feishu')
})

test('history_read refs accept whale://chat anchors alongside <id>#seq:<n>', () => {
  assert.deepEqual(parseHistoryRef('whale://chat/s_019#seq:42'), { sessionId: 's_019', seq: 42 })
  assert.deepEqual(parseHistoryRef('whale://chat/s_019'), { sessionId: 's_019', seq: null })
  assert.deepEqual(parseHistoryRef('s_019#seq:42'), { sessionId: 's_019', seq: 42 })
  assert.throws(() => parseHistoryRef('whale://goal/g_1'), /whale:\/\/chat\/<id>/)
})
