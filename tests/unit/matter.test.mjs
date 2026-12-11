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

function makeFakeSchedule() {
  const items = new Map()
  let seq = 0
  return {
    items,
    async create(payload) {
      const id = `sch_${++seq}`
      const rec = {
        id,
        title: payload.title,
        rrule: payload.rrule,
        prompt: payload.prompt,
        targetSessionId: payload.targetSessionId || null,
        active: true,
        nextRunAt: '2026-12-11T08:00:00.000Z',
      }
      items.set(id, rec)
      return rec
    },
    async update(id, patch) {
      const rec = items.get(id)
      if (!rec) return null
      Object.assign(rec, patch)
      return rec
    },
    async remove(id) {
      items.delete(id)
      return true
    },
    catalog() {
      return [...items.values()]
    },
  }
}

test('matter v2: single atom, assignee/schedule 2x2, depth <= 1, reversible parent pause & schedule sync', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-v2-'))
  try {
    const sch = makeFakeSchedule()
    const svc = createMatterService({
      storePath: join(dir, 'matters.json'),
      legacyGoalsPath: join(dir, 'nonexistent-goals.json'),
      schedule: sch,
      getTargetSessionId: () => 'sess_head_1',
    })

    // 1. Composite parent matter (Tokyo trip) with mixed user & agent sub-matters
    const { item: trip } = await svc.create({
      title: '东京自由行',
      assignee: 'user',
      area: '旅行',
      notes: '下个月出发',
    })
    assert.equal(trip.assignee, 'user')
    assert.equal(trip.area, '旅行')
    assert.equal(trip.progress, undefined)

    const { item: flights } = await svc.create({
      title: '查机票和酒店对比',
      assignee: 'agent',
      parent_id: trip.id,
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      prompt: '检查东京机票低价并汇报',
    })
    assert.equal(flights.parent_id, trip.id)
    assert.equal(flights.assignee, 'agent')
    assert.ok(flights.schedule?.schedule_id)
    assert.equal(sch.items.get(flights.schedule.schedule_id).targetSessionId, 'sess_head_1')

    const { item: visa } = await svc.create({
      title: '办理日本签证',
      assignee: 'user',
      parent_id: trip.id,
      deadline: '2026-12-20',
    })

    // Depth constraint: sub-matter cannot have children
    await assert.rejects(
      () => svc.create({ title: '非法第三层', parent_id: visa.id }),
      /more than 1 level deep/i,
    )

    // Progress computed only when parent has sub-matters
    let detail = await svc.get(trip.id)
    assert.deepEqual(detail.matter.progress, { done: 0, total: 2, ratio: 0 })
    assert.equal(detail.submatters.length, 2)

    // Mark agent sub-matter done + append entry with middle-layer ref
    await svc.update({
      id: flights.id,
      status: 'done',
      entry: { text: '已整理 3 家航司对比表', uri: 'whale://file/tokyo-flights.md' },
    })
    detail = await svc.get(trip.id)
    assert.deepEqual(detail.matter.progress, { done: 1, total: 2, ratio: 0.5 })
    assert.equal(sch.items.get(flights.schedule.schedule_id).active, false)

    // Re-open flights so it's active again, then test reversible parent pause
    await svc.update({ id: flights.id, status: 'active' })
    assert.equal(sch.items.get(flights.schedule.schedule_id).active, true)

    await svc.update({ id: trip.id, status: 'someday' })
    assert.equal(sch.items.get(flights.schedule.schedule_id).active, false)

    await svc.update({ id: trip.id, status: 'active' })
    assert.equal(sch.items.get(flights.schedule.schedule_id).active, true)

    // Head rotation rebinds active schedule targetSessionId
    await svc.rebindHeadSession('sess_head_2')
    assert.equal(sch.items.get(flights.schedule.schedule_id).targetSessionId, 'sess_head_2')

    // Deleting parent cascades to sub-matters and removes managed schedule
    await svc.remove({ id: trip.id })
    const snap = await svc.snapshot()
    assert.equal(snap.matters.length, 0)
    assert.equal(sch.items.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter v2: v1 single-shell recurring project flattens into single agent routine Matter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-matter-v1-mig-'))
  try {
    const storePath = join(dir, 'matters.json')
    writeFileSync(storePath, JSON.stringify({
      version: 1,
      areas: [{ id: 'area_1', title: '资讯', order: 10, created_at: '2026-12-01T00:00:00.000Z' }],
      projects: [
        {
          id: 'prj_news',
          slug: 'daily-news',
          title: '每日热点快讯',
          description: '每天早上收集今日热点新闻，整理成快讯交付给他。',
          area_id: 'area_1',
          status: 'active',
          paths: [],
          headings: [],
          entries: [
            { id: 'e1', at: '2026-12-09T08:01:00.000Z', author: 'whale', text: '交付产物：今日快讯 · 2026-12-09 — 国内外要闻 8 条' },
            { id: 'e0', at: '2026-12-08T04:29:00.000Z', author: 'whale', text: 'Goal created: 每日热点快讯' },
          ],
          order: 10,
          created_at: '2026-12-08T04:29:00.000Z',
          updated_at: '2026-12-09T08:01:00.000Z',
        },
      ],
      todos: [
        {
          id: 'td_news',
          title: '每日热点快讯',
          notes: '',
          status: 'open',
          project_id: 'prj_news',
          heading_id: null,
          area_id: null,
          when: null,
          deadline: null,
          rrule: 'DTSTART;TZID=America/Los_Angeles:20261208T080000\nRRULE:FREQ=DAILY',
          active: true,
          prompt: '搜集热点并交付快讯',
          schedule_id: 'sch_old_1',
          checklist: [],
          tags: [],
          order: 10,
          created_at: '2026-12-08T04:29:00.000Z',
          updated_at: '2026-12-09T08:01:00.000Z',
        },
        {
          id: 'td_water',
          title: '每日喝水提醒',
          notes: '每天早上 3:00 通过桌宠提醒他喝水。',
          status: 'open',
          project_id: null,
          heading_id: null,
          area_id: null,
          when: null,
          deadline: null,
          rrule: 'DTSTART;TZID=America/Los_Angeles:20261205T030000\nRRULE:FREQ=DAILY',
          active: true,
          prompt: '用桌宠提醒他喝水',
          schedule_id: 'sch_old_2',
          checklist: [],
          tags: [],
          order: 20,
          created_at: '2026-12-05T03:00:00.000Z',
          updated_at: '2026-12-05T03:00:00.000Z',
        },
      ],
    }, null, 2))

    const svc = createMatterService({ storePath, legacyGoalsPath: join(dir, 'none.json') })
    const snap = await svc.snapshot()
    assert.equal(snap.version, 2)
    assert.equal(snap.matters.length, 2)

    const news = snap.matters.find((m) => m.title === '每日热点快讯')
    assert.ok(news)
    assert.equal(news.assignee, 'agent')
    assert.equal(news.parent_id, null)
    assert.equal(news.area, '资讯')
    assert.equal(news.progress, undefined)
    assert.equal(news.schedule?.schedule_id, 'sch_old_1')
    assert.match(news.schedule?.last_summary || '', /国内外要闻 8 条/)
    assert.equal(news.entries.length, 2)

    const water = snap.matters.find((m) => m.title === '每日喝水提醒')
    assert.ok(water)
    assert.equal(water.assignee, 'agent')
    assert.equal(water.schedule?.schedule_id, 'sch_old_2')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('matter v2: HTTP routes, tools, and cold-start migration from legacy goals.json', async () => {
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

    const sch = makeFakeSchedule()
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

    // Tools surface
    const tools = Object.fromEntries(matterToolSpecs(svc).map((t) => [t.name, t]))
    const created = await tools.matter_create.execute({ title: '周五交报税材料', assignee: 'user', area: '财务', deadline: '2026-12-18' })
    assert.equal(created.item.assignee, 'user')

    const listed = await tools.matter_list.execute({ view: 'active', assignee: 'user' })
    assert.equal(listed.matters.length, 1)
    assert.equal(listed.matters[0].title, '周五交报税材料')

    // HTTP GET /whale/matters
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
    assert.equal(parsed.version, 2)
    assert.equal(parsed.matters.length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
