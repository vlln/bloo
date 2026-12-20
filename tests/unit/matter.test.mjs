import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createMatterService,
  handleMatterHttp,
} from 'whale-girl-bot/plugins/matter'
import { matterToolSpecs } from 'whale-girl-bot/plugins/matter/agent'

function makeDshScheduleStub() {
  const items = new Map()
  let seq = 0
  return {
    items,
    async create(request) {
      assert.ok(request.title, 'dsh-schedule create requires title')
      assert.ok(request.prompt, 'dsh-schedule create requires prompt')
      assert.ok(request.timing && typeof request.timing === 'object', 'dsh-schedule create requires timing object')
      if (request.timing.kind === 'rrule') {
        assert.match(request.timing.rrule, /^DTSTART;TZID=.+\nRRULE:/, 'dsh-schedule rrule timing requires 2-line DTSTART + RRULE')
      } else if (request.timing.kind === 'at') {
        assert.ok(Number.isFinite(Date.parse(request.timing.at)), 'dsh-schedule at timing requires valid ISO timestamp')
      } else {
        assert.fail(`unexpected timing.kind: ${request.timing.kind}`)
      }
      assert.ok(request.target && (request.target.kind === 'session' || request.target.kind === 'new_once'), 'dsh-schedule create requires target')
      const id = `schedule-${++seq}`
      const rec = {
        id,
        kind: request.timing.kind,
        title: request.title,
        prompt: request.prompt,
        rrule: request.timing.kind === 'rrule' ? request.timing.rrule : undefined,
        at: request.timing.kind === 'at' ? request.timing.at : undefined,
        target: request.target,
        status: 'active',
        active: true,
        scheduledAt: request.timing.kind === 'at' ? request.timing.at : '2026-12-11T08:00:00.000Z',
      }
      items.set(id, rec)
      return rec
    },
    async edit(request) {
      const rec = items.get(request.id)
      if (!rec) return { id: request.id, code: 'schedule_not_found' }
      if (request.action === 'delete') {
        items.delete(request.id)
        return { id: request.id, deleted: true }
      }
      if (request.action === 'update') {
        const p = request.patch || {}
        if (p.title !== undefined) rec.title = p.title
        if (p.prompt !== undefined) rec.prompt = p.prompt
        if (p.timing !== undefined) {
          if (p.timing.kind === 'rrule') {
            assert.match(p.timing.rrule, /^DTSTART;TZID=.+\nRRULE:/)
            rec.rrule = p.timing.rrule
          } else if (p.timing.kind === 'at') {
            rec.at = p.timing.at
            rec.scheduledAt = p.timing.at
          }
        }
        if (p.active !== undefined) {
          rec.active = p.active
          rec.status = p.active ? 'active' : 'paused'
        }
        if (p.target !== undefined) rec.target = p.target
        return rec
      }
      assert.fail(`unexpected edit action: ${request.action}`)
    },
    catalog() {
      return [...items.values()]
    },
  }
}

test('matter v3: Project container + Matter atom (checklist, areas[], optional schedule with default prompt) & reversible project pause', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-v3-'))
  try {
    const sch = makeDshScheduleStub()
    const svc = createMatterService({
      storePath: join(dir, 'matters.json'),
      legacyGoalsPath: join(dir, 'nonexistent-goals.json'),
      schedule: sch,
      getTargetSessionId: () => 'sess_head_1',
    })

    // 1. Project with multi-area tags
    const { item: trip } = await svc.create({
      kind: 'project',
      title: '东京自由行',
      areas: ['旅行', '生活'],
      notes: '下个月出发',
    })
    assert.ok(trip.id.startsWith('prj_'))
    assert.deepEqual(trip.areas, ['旅行', '生活'])
    assert.deepEqual(trip.progress, { done: 0, total: 0, ratio: 0 })

    // 2. Recurring matter inside project (even without explicit prompt, defaults to reminder prompt)
    const { item: flights } = await svc.create({
      title: '查机票和酒店对比',
      project_id: trip.id,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    })
    assert.equal(flights.project_id, trip.id)
    assert.ok(flights.schedule?.schedule_id)
    assert.match(sch.items.get(flights.schedule.schedule_id).prompt, /查机票和酒店对比/)

    // 3. Matter with in-card checklist
    const { item: visa } = await svc.create({
      title: '办理日本签证',
      project_id: trip.id,
      deadline: '2026-12-20',
      checklist: ['准备在职证明', '预约送签'],
    })
    assert.equal(visa.checklist.length, 2)
    assert.equal(visa.checklist[0].done, false)

    // Progress computed automatically
    let detail = await svc.get(trip.id)
    assert.equal(detail.kind, 'project')
    assert.deepEqual(detail.project.progress, { done: 0, total: 2, ratio: 0 })
    assert.equal(detail.matters.length, 2)

    // Reversible project pause/resume pauses/resumes project-owned recurring matters
    await svc.update({ id: trip.id, status: 'someday' })
    assert.equal(sch.items.get(flights.schedule.schedule_id).active, false)

    await svc.update({ id: trip.id, status: 'active' })
    assert.equal(sch.items.get(flights.schedule.schedule_id).active, true)

    // Mark flights done -> progress 1/2
    await svc.update({ id: flights.id, status: 'done', entry: '已整理对比表' })
    detail = await svc.get(trip.id)
    assert.deepEqual(detail.project.progress, { done: 1, total: 2, ratio: 0.5 })

    // Rebind head session
    await svc.update({ id: flights.id, status: 'active' })
    await svc.rebindHeadSession('sess_head_2')
    assert.deepEqual(sch.items.get(flights.schedule.schedule_id).target, { kind: 'session', sessionId: 'sess_head_2' })

    // Soft-deleting project cascades to its matters and pauses schedules; permanent delete removes them
    await svc.remove({ id: trip.id })
    assert.equal((await svc.list({ view: 'active' })).projects.length, 0)
    assert.equal((await svc.list({ view: 'trash' })).projects.length, 1)
    assert.equal((await svc.list({ view: 'trash' })).matters.length, 2)
    assert.equal(sch.items.get(flights.schedule.schedule_id).active, false)

    await svc.remove({ id: trip.id, permanent: true })
    const snap = await svc.snapshot()
    assert.equal(snap.projects.length, 0)
    assert.equal(snap.matters.length, 0)
    assert.equal(sch.items.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter: rebindHeadSession also rebinds legacy HEAD-targeted schedules not owned by any matter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-rebind-legacy-'))
  try {
    const sch = makeDshScheduleStub()
    // A legacy Goal-owned recurring schedule (created before plugins/goal was retired),
    // still active, targeting an old HEAD session. It has no owning matter.
    const legacy = await sch.create({
      title: '每日喝水提醒',
      prompt: '提醒喝水',
      timing: { kind: 'rrule', rrule: 'DTSTART;TZID=UTC:20261205T030000\nRRULE:FREQ=DAILY' },
      target: { kind: 'session', sessionId: 'whale-20261211-214956' },
    })
    // A non-HEAD target must be left alone.
    const workerTask = await sch.create({
      title: 'worker task',
      prompt: 'work',
      timing: { kind: 'rrule', rrule: 'DTSTART;TZID=UTC:20261205T030000\nRRULE:FREQ=DAILY' },
      target: { kind: 'session', sessionId: 'wrk_123' },
    })
    const svc = createMatterService({
      storePath: join(dir, 'matters.json'),
      legacyGoalsPath: join(dir, 'nonexistent-goals.json'),
      schedule: sch,
      getTargetSessionId: () => 'whale-20261218-202910',
    })

    await svc.rebindHeadSession('whale-20261218-202910')

    assert.deepEqual(sch.items.get(legacy.id).target, { kind: 'session', sessionId: 'whale-20261218-202910' })
    assert.deepEqual(sch.items.get(workerTask.id).target, { kind: 'session', sessionId: 'wrk_123' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter v3: v2 parent Matter upgrades to Project while standalone Matters stay project_id=null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-v2-mig-'))
  try {
    const storePath = join(dir, 'matters.json')
    writeFileSync(storePath, JSON.stringify({
      version: 2,
      matters: [
        {
          id: 'mt_parent',
          title: '整理书房',
          notes: '周末大扫除',
          status: 'active',
          assignee: 'user',
          parent_id: null,
          area: '生活',
          when: null,
          deadline: null,
          schedule: null,
          refs: [],
          entries: [],
          order: 10,
          created_at: '2026-12-10T00:00:00Z',
          updated_at: '2026-12-10T00:00:00Z',
        },
        {
          id: 'mt_child_1',
          title: '清理书桌',
          notes: '',
          status: 'active',
          assignee: 'user',
          parent_id: 'mt_parent',
          area: '生活',
          when: null,
          deadline: null,
          schedule: null,
          refs: [],
          entries: [],
          order: 20,
          created_at: '2026-12-10T00:00:00Z',
          updated_at: '2026-12-10T00:00:00Z',
        },
        {
          id: 'mt_water',
          title: '每日喝水提醒',
          notes: '',
          status: 'active',
          assignee: 'agent',
          parent_id: null,
          area: '健康',
          when: null,
          deadline: null,
          schedule: { rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', prompt: '提醒喝水', active: true, schedule_id: 'sch_1' },
          refs: [],
          entries: [],
          order: 30,
          created_at: '2026-12-10T00:00:00Z',
          updated_at: '2026-12-10T00:00:00Z',
        },
      ],
    }, null, 2))

    const svc = createMatterService({ storePath, legacyGoalsPath: join(dir, 'none.json') })
    const snap = await svc.snapshot()
    assert.equal(snap.version, 3)
    assert.equal(snap.projects.length, 1)
    assert.equal(snap.projects[0].title, '整理书房')
    assert.deepEqual(snap.projects[0].areas, ['生活'])
    assert.deepEqual(snap.projects[0].progress, { done: 0, total: 1, ratio: 0 })

    const desk = snap.matters.find((m) => m.title === '清理书桌')
    assert.equal(desk.project_id, snap.projects[0].id)

    const water = snap.matters.find((m) => m.title === '每日喝水提醒')
    assert.equal(water.project_id, null)
    assert.deepEqual(water.areas, ['健康'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter v3: HTTP routes, tools, and cold-start migration from legacy goals.json', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-http-'))
  try {
    const goalsDir = join(dir, 'goals')
    mkdirSync(goalsDir, { recursive: true })
    const goalsPath = join(goalsDir, 'goals.json')
    writeFileSync(goalsPath, JSON.stringify({
      version: 1,
      goals: [
        {
          goal_id: 'g_news',
          slug: 'daily-news',
          title: '每日热点快讯',
          description: '每天整理热点',
          status: 'active',
          schedule_ids: ['sch_1'],
          entries: [{ id: 'e1', at: '2026-12-09T08:00:00Z', author: 'whale', text: '交付产物：今日快讯' }],
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-09T08:00:00Z',
        },
      ],
      artifacts: [],
    }))

    const sch = makeDshScheduleStub()
    sch.items.set('sch_1', {
      id: 'sch_1',
      title: '每日热点快讯',
      rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0',
      prompt: '整理热点快讯',
      active: true,
      nextRunAt: '2026-12-10T08:00:00Z',
    })

    const svc = createMatterService({
      storePath: join(dir, 'matters', 'matters.json'),
      legacyGoalsPath: goalsPath,
      schedule: sch,
    })

    const tools = Object.fromEntries(matterToolSpecs(svc).map((t) => [t.name, t]))
    const created = await tools.matter_create.execute({ title: '周五交报税材料', areas: ['财务'], deadline: '2026-12-18' })
    assert.equal(created.item.title, '周五交报税材料')

    const listed = await tools.matter_list.execute({ view: 'active', area: '财务' })
    assert.equal(listed.matters.length, 1)
    assert.equal(listed.matters[0].title, '周五交报税材料')

    const queried = await tools.matter_list.execute({ view: 'active', query: '报税' })
    assert.equal(queried.matters.length, 1)
    assert.equal(queried.matters[0].id, created.item.id)

    const delivered = await tools.matter_update.execute({
      id: created.item.id,
      deliver: { refs: ['/tmp/tax-checklist.md'] },
    })
    assert.equal(delivered.item.delivery.summary, 'tax-checklist.md')
    assert.deepEqual(delivered.item.delivery.refs, ['/tmp/tax-checklist.md'])

    let resCode = 0
    let resBody = ''
    const fakeRes = {
      writeHead(code) { resCode = code },
      end(body) { resBody = body },
    }
    const handled = await handleMatterHttp(
      { method: 'GET' },
      fakeRes,
      new URL('http://localhost/whale/matters'),
      { matters: svc, readBody: async () => ({}) },
    )
    assert.equal(handled, true)
    assert.equal(resCode, 200)
    const parsed = JSON.parse(resBody)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.version, 3)
    assert.equal(parsed.projects.length, 0)
    assert.equal(parsed.matters.length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter when supports YYYY-MM-DDTHH:MM and syncs one-shot reminder lifecycle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-timed-'))
  try {
    const sch = makeDshScheduleStub()
    const svc = createMatterService({
      storePath: join(dir, 'matters', 'matters.json'),
      schedule: sch,
    })

    // Create a future timed matter -> preserves YYYY-MM-DDTHH:MM and creates one-shot `at` host schedule
    const created = await svc.create({
      title: '开会提醒',
      when: '2099-12-25 20:30',
    })
    assert.equal(created.item.when, '2099-12-25T20:30')
    assert.ok(created.item.reminder_schedule_id)
    const hostEntry = sch.items.get(created.item.reminder_schedule_id)
    assert.ok(hostEntry)
    assert.equal(hostEntry.kind, 'at')
    assert.ok(hostEntry.at && hostEntry.at.startsWith('2099-12-'))

    // Completing the matter automatically removes the one-shot reminder
    const done = await svc.update({ id: created.item.id, status: 'done' })
    assert.equal(done.item.reminder_schedule_id, undefined)
    assert.equal(sch.items.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter v3: promoting a Matter to a Project preserves metadata and converts checklist into child matters', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-promote-'))
  try {
    const sch = makeDshScheduleStub()
    const svc = createMatterService({
      storePath: join(dir, 'matters.json'),
      legacyGoalsPath: join(dir, 'nonexistent-goals.json'),
      schedule: sch,
    })
    const created = await svc.create({
      title: '东京自由行',
      notes: '十月出发',
      areas: ['旅行'],
      when: '2099-05-01T09:00',
      checklist: [
        { id: 'c1', title: '办签证', done: true },
        { id: 'c2', title: '订机票', done: false },
      ],
    })
    assert.ok(created.item.reminder_schedule_id)

    const promoted = await svc.update({ id: created.item.id, promote: true })
    assert.equal(promoted.kind, 'project')
    assert.equal(promoted.item.title, '东京自由行')
    assert.equal(promoted.item.notes, '十月出发')
    assert.deepEqual(promoted.item.areas, ['旅行'])
    assert.equal(promoted.item.progress.done, 1)
    assert.equal(promoted.item.progress.total, 2)

    const snap = await svc.list({ view: 'all' })
    assert.equal(snap.projects.length, 1)
    assert.equal(snap.matters.length, 2)
    assert.ok(snap.matters.every((m) => m.project_id === promoted.item.id))
    assert.equal(sch.items.size, 0, 'old one-shot reminder removed on promote')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter v3: recurring schedule auto-hydrates when from next_run_at and preserves when when repeat is cleared', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-when-repeat-'))
  try {
    const sch = makeDshScheduleStub()
    const svc = createMatterService({
      storePath: join(dir, 'matters.json'),
      legacyGoalsPath: join(dir, 'nonexistent-goals.json'),
      schedule: sch,
    })

    const created = await svc.create({
      title: '每日喝水',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    })
    assert.ok(created.item.when, 'when should be auto-hydrated from next_run_at')
    assert.match(created.item.when, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    const hydratedWhen = created.item.when

    // Canceling repeat preserves `when` (downgrades smoothly to a one-shot matter)
    const downgraded = await svc.update({ id: created.item.id, rrule: null })
    assert.equal(downgraded.item.schedule, null)
    assert.equal(downgraded.item.when, hydratedWhen)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter v3: deliver attaches pending delivery to Matter or Checklist step without marking done', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-deliver-'))
  try {
    const sch = makeDshScheduleStub()
    const svc = createMatterService({
      storePath: join(dir, 'matters.json'),
      legacyGoalsPath: join(dir, 'nonexistent-goals.json'),
      schedule: sch,
    })

    const { item: m } = await svc.create({
      title: '整理书架',
      checklist: ['分类清单'],
    })
    const stepId = m.checklist[0].id

    // Deliver on checklist step with multiple refs -> step stays undone, delivery attached
    const stepDelivered = await svc.update({
      id: m.id,
      deliver: { step_id: stepId, summary: '已按三档整理好清单', refs: ['whale://files/books.md', 'whale://files/chart.png'] },
    })
    assert.equal(stepDelivered.item.status, 'active')
    assert.equal(stepDelivered.item.checklist[0].done, false)
    assert.equal(stepDelivered.item.checklist[0].delivery.summary, '已按三档整理好清单')
    assert.deepEqual(stepDelivered.item.checklist[0].delivery.refs, ['whale://files/books.md', 'whale://files/chart.png'])
    assert.ok(stepDelivered.item.refs.includes('whale://files/books.md'))
    assert.ok(stepDelivered.item.refs.includes('whale://files/chart.png'))

    // Deliver on matter itself -> matter stays active, delivery attached
    const matterDelivered = await svc.update({
      id: m.id,
      deliver: { summary: '书架整理方案已出，等你确认' },
    })
    assert.equal(matterDelivered.item.status, 'active')
    assert.equal(matterDelivered.item.delivery.summary, '书架整理方案已出，等你确认')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter v3: soft-delete moves item to trash with 10-day TTL, pauses schedule, supports restore and permanent purge', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-trash-'))
  try {
    let clock = Date.parse('2026-12-01T10:00:00Z')
    const sch = makeDshScheduleStub()
    const svc = createMatterService({
      storePath: join(dir, 'matters.json'),
      legacyGoalsPath: join(dir, 'nonexistent-goals.json'),
      schedule: sch,
      now: () => clock,
    })

    const { item: m1 } = await svc.create({ title: '喝水提醒', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' })
    const { item: m2 } = await svc.create({ title: '临时草稿' })
    assert.equal(sch.items.get(m1.schedule.schedule_id).active, true)

    // Soft-delete m1 -> excluded from active list, visible in trash, schedule paused
    const del1 = await svc.remove({ id: m1.id })
    assert.equal(del1.soft, true)
    assert.equal(sch.items.get(m1.schedule.schedule_id).active, false)
    assert.equal((await svc.list({ view: 'active' })).matters.length, 1)
    assert.equal((await svc.list({ view: 'trash' })).matters.length, 1)

    // Restore m1 -> back in active list, schedule re-armed
    await svc.restore({ id: m1.id })
    assert.equal(sch.items.get(m1.schedule.schedule_id).active, true)
    assert.equal((await svc.list({ view: 'active' })).matters.length, 2)
    assert.equal((await svc.list({ view: 'trash' })).matters.length, 0)

    // Soft-delete m2, advance 9 days -> still in trash; advance 10 days -> auto-purged
    await svc.remove({ id: m2.id })
    clock += 9 * 24 * 60 * 60 * 1000
    assert.equal((await svc.list({ view: 'trash' })).matters.length, 1)
    clock += 2 * 24 * 60 * 60 * 1000
    assert.equal((await svc.list({ view: 'trash' })).matters.length, 0)
    assert.equal((await svc.snapshot()).matters.some((m) => m.id === m2.id), false)

    // Permanent delete removes immediately
    await svc.remove({ id: m1.id, permanent: true })
    assert.equal((await svc.snapshot()).matters.some((m) => m.id === m1.id), false)
    assert.equal(sch.items.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
