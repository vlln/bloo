import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMatterService, handleMatterHttp, migrateFromLegacyGoals } from 'whale-girl-bot/plugins/matter'
import { parseWhaleUri } from 'whale-girl-bot/protocol/whale-uri'

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'whale-matter-test-'))
}

function makeRes() {
  let status = 0
  let raw = ''
  return {
    writeHead(code) { status = code },
    end(body) { raw = String(body || '') },
    get status() { return status },
    json() { return JSON.parse(raw) },
  }
}

function makeFakeSchedule() {
  const map = new Map()
  let seq = 0
  return {
    map,
    async catalog() {
      return [...map.values()]
    },
    async create(spec) {
      const id = `sch_${++seq}`
      const rec = { id, active: true, next_run_at: '2026-12-11T08:00:00.000Z', ...spec }
      map.set(id, rec)
      return rec
    },
    async update(id, patch) {
      const cur = map.get(id)
      if (!cur) return null
      const next = { ...cur, ...patch }
      map.set(id, next)
      return next
    },
    async delete(id) {
      map.delete(id)
      return { ok: true }
    },
  }
}

test('matter domain model: Area -> Project (Heading) -> To-Do (Checklist), auto progress, and 4-state lifecycle reversibility', async () => {
  const dir = makeTmpDir()
  try {
    const schedule = makeFakeSchedule()
    const matters = createMatterService({
      dshHome: dir,
      schedule,
      getTargetSessionId: () => 'head-s1',
      now: () => Date.parse('2026-12-10T10:00:00.000Z'),
    })

    // 1. Area -> Project -> Heading -> To-Do (with checklist)
    const { item: work } = await matters.create({ kind: 'area', title: '工作' })
    const { item: proj } = await matters.create({
      kind: 'project',
      title: '发布 v0.13',
      description: '完成事项系统并打包发布',
      area_id: work.id,
      paths: ['/tmp/repo'],
    })
    assert.equal(proj.area_id, work.id)
    assert.equal(proj.status, 'active')
    assert.deepEqual(proj.progress, { done: 0, total: 0, ratio: 0 })

    const { item: hdg } = await matters.create({ kind: 'heading', parent: proj.id, title: '收尾验证' })
    const { item: t1 } = await matters.create({
      kind: 'todo',
      project_id: proj.id,
      heading_id: hdg.id,
      title: '跑全套测试',
      when: '2026-12-10',
      checklist: ['单元测试', 'E2E 冒烟'],
    })
    const { item: t2 } = await matters.create({
      kind: 'todo',
      project_id: proj.id,
      title: '每日构建巡检',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      prompt: '检查 CI 构建状态',
    })
    const { item: t3 } = await matters.create({
      kind: 'todo',
      project_id: proj.id,
      title: '废弃草案',
    })

    assert.ok(t2.schedule_id, 'recurring todo with prompt must sync to ctx.schedule')
    assert.equal(schedule.map.get(t2.schedule_id).active, true)

    // 2. Progress = done / (open + done), excluding canceled
    await matters.update({ id: t1.id, status: 'done' })
    await matters.update({ id: t3.id, status: 'canceled' })
    const projAfter = await matters.get(proj.id)
    assert.deepEqual(projAfter.item.progress, { done: 1, total: 2, ratio: 0.5 })

    // 3. Project lifecycle transition to someday pauses project-owned recurring To-Dos; returning to active resumes them
    await matters.update({ id: proj.id, status: 'someday' })
    assert.equal((await matters.get(t2.id)).item.active, false)
    assert.equal(schedule.map.get(t2.schedule_id).active, false)

    await matters.update({ id: proj.id, status: 'active' })
    assert.equal((await matters.get(t2.id)).item.active, true)
    assert.equal(schedule.map.get(t2.schedule_id).active, true)

    // 4. Cold reload preserves all entities
    const reloaded = createMatterService({ dshHome: dir, schedule })
    const snap = await reloaded.snapshot()
    assert.equal(snap.areas.length, 1)
    assert.equal(snap.projects.length, 1)
    assert.equal(snap.todos.length, 3)
    assert.deepEqual(snap.projects[0].progress, { done: 1, total: 2, ratio: 0.5 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter views & HTTP contract: today/upcoming/anytime/logbook and CRUD routes', async () => {
  const dir = makeTmpDir()
  try {
    const matters = createMatterService({
      dshHome: dir,
      now: () => Date.parse('2026-12-10T10:00:00.000Z'),
    })

    const rCreate = makeRes()
    await handleMatterHttp(
      { method: 'POST' },
      rCreate,
      new URL('http://127.0.0.1/whale/matters/create'),
      { matters, readBody: async () => ({ kind: 'todo', title: '买咖啡豆', when: '2026-12-10' }) },
    )
    assert.equal(rCreate.status, 200)
    const id = rCreate.json().item.id

    await matters.create({ kind: 'todo', title: '下周复盘', when: '2026-12-15' })

    const rToday = makeRes()
    await handleMatterHttp(
      { method: 'GET' },
      rToday,
      new URL('http://127.0.0.1/whale/matters?view=today'),
      { matters, readBody: async () => ({}) },
    )
    assert.equal(rToday.status, 200)
    assert.deepEqual(rToday.json().todos.map((t) => t.title), ['买咖啡豆'])

    const rUpcoming = makeRes()
    await handleMatterHttp(
      { method: 'GET' },
      rUpcoming,
      new URL('http://127.0.0.1/whale/matters?view=upcoming'),
      { matters, readBody: async () => ({}) },
    )
    assert.deepEqual(rUpcoming.json().todos.map((t) => t.title), ['下周复盘'])

    // Toggle done via HTTP
    const rUpd = makeRes()
    await handleMatterHttp(
      { method: 'POST' },
      rUpd,
      new URL('http://127.0.0.1/whale/matters/update'),
      { matters, readBody: async () => ({ id, status: 'done' }) },
    )
    assert.equal(rUpd.status, 200)
    assert.equal(rUpd.json().item.status, 'done')

    // whale://matter URI parses cleanly
    assert.deepEqual(parseWhaleUri(`whale://matter/${id}`), {
      kind: 'matter',
      id,
      path: [],
      anchor: null,
      uri: `whale://matter/${id}`,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cold-start migration: single-schedule legacy goals become standalone recurring To-Dos; rich goals become Projects', () => {
  const dir = makeTmpDir()
  try {
    const goalsDir = join(dir, 'goals')
    mkdirSync(goalsDir, { recursive: true })
    const legacyPath = join(goalsDir, 'goals.json')
    writeFileSync(legacyPath, JSON.stringify({
      goals: [
        {
          goal_id: 'goal_water',
          slug: 'water',
          title: '每日喝水提醒',
          description: '每天 3:00 提醒喝水',
          status: 'active',
          schedule_ids: ['sch_water'],
          paths: [],
          entries: [],
        },
        {
          goal_id: 'goal_paper',
          slug: 'paper',
          title: '撰写论文',
          description: '完成投稿',
          status: 'active',
          schedule_ids: [],
          paths: ['/tmp/paper'],
          entries: [],
        },
        {
          goal_id: 'goal_paper_exp',
          parent_id: 'goal_paper',
          slug: 'paper-exp',
          title: '跑消融实验',
          description: '',
          status: 'active',
          schedule_ids: [],
          paths: [],
          entries: [],
        },
      ],
      artifacts: [],
    }))

    const migrated = migrateFromLegacyGoals(legacyPath, [
      { id: 'sch_water', title: '喝水提醒', rrule: 'FREQ=DAILY;BYHOUR=3;BYMINUTE=0', prompt: '提醒喝水', active: true },
    ])

    assert.equal(migrated.projects.length, 1)
    assert.equal(migrated.projects[0].title, '撰写论文')
    assert.equal(migrated.todos.length, 2)

    const water = migrated.todos.find((t) => t.title === '每日喝水提醒')
    assert.ok(water)
    assert.equal(water.project_id, null, 'single-schedule legacy goal migrates as standalone recurring To-Do')
    assert.equal(water.schedule_id, 'sch_water')
    assert.equal(water.rrule, 'FREQ=DAILY;BYHOUR=3;BYMINUTE=0')

    const exp = migrated.todos.find((t) => t.title === '跑消融实验')
    assert.ok(exp)
    assert.equal(exp.project_id, migrated.projects[0].id)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
