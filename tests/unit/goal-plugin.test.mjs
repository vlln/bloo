import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGoalService, goalToolSpecs } from 'whale-girl-bot/plugins/goal'

function createMockScheduleService() {
  let seq = 0
  const tasks = new Map()
  return {
    tasks,
    async create({ title, rrule, prompt, target }) {
      const id = `sch_${++seq}`
      const task = {
        id,
        title,
        rrule,
        prompt,
        target,
        active: true,
        nextRunAt: '2026-11-28T08:00:00.000Z',
        updatedAt: '2026-11-27T10:00:00.000Z',
        deliveries: [],
      }
      tasks.set(id, task)
      return task
    },
    async catalog() {
      return [...tasks.values()]
    },
    async view({ id }) {
      const task = tasks.get(id)
      if (!task) throw new Error(`Not found: ${id}`)
      return task
    },
    async edit({ id, action, patch, title, prompt, rrule, active, target }) {
      const task = tasks.get(id)
      if (!task) throw new Error(`Not found: ${id}`)
      if (action === 'delete') {
        tasks.delete(id)
        return { id, deleted: true }
      }
      const nextTitle = patch?.title ?? title
      const nextPrompt = patch?.prompt ?? prompt
      const nextRrule = patch?.rrule ?? rrule
      const nextActive = patch?.active ?? active
      const nextTarget = patch?.target ?? target
      if (nextTitle !== undefined) task.title = nextTitle
      if (nextPrompt !== undefined) task.prompt = nextPrompt
      if (nextRrule !== undefined) task.rrule = nextRrule
      if (nextActive !== undefined) task.active = nextActive
      if (nextTarget !== undefined) task.target = nextTarget
      task.updatedAt = '2026-11-27T11:00:00.000Z'
      return task
    },
  }
}

test('plugins/goal enforces 1-level nesting, appends timeline, and reversibly pauses/resumes schedules on close/reopen', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-goal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const mockSchedule = createMockScheduleService()
  let currentSessionId = 'ses_1'
  const service = createGoalService({
    storePath: join(dir, 'goals.json'),
    schedule: mockSchedule,
    getTargetSessionId: () => currentSessionId,
  })

  const parent = await service.create({
    title: 'M2 架构重构',
    description: '完成插件收敛与通道解耦',
    paths: ['~/Projects/whale-girl-bot'],
  })
  assert.match(parent.goal_id, /^goal_[0-9a-f]{12}$/)

  const child = await service.create({
    title: '实现 Goal 插件',
    description: '支持 1 层嵌套与定时绑定',
    parent_id: parent.goal_id,
  })

  // 2nd level nesting must be rejected.
  await assert.rejects(
    () => service.create({ title: '孙子目标', description: '不应允许', parent_id: child.goal_id }),
    /1 level/,
  )

  // Attach schedules to both parent and child.
  const s1 = await service.scheduleCreate({
    goal_id: parent.goal_id,
    title: '每日巡检',
    rrule: 'FREQ=DAILY;BYHOUR=9',
    prompt: '检查 M2 进度',
  })
  const s2 = await service.scheduleCreate({
    goal_id: child.goal_id,
    title: '子任务提醒',
    rrule: 'FREQ=DAILY;BYHOUR=18',
    prompt: '检查单测',
  })
  assert.equal(mockSchedule.tasks.get(s1.id).target.sessionId, 'ses_1')

  // Simulate head/rotated -> rebindSession updates all active schedules to ses_2.
  currentSessionId = 'ses_2'
  const rebound = await service.rebindSession('ses_2')
  assert.equal(rebound.rebound, 2)
  assert.equal(mockSchedule.tasks.get(s1.id).target.sessionId, 'ses_2')
  assert.equal(mockSchedule.tasks.get(s2.id).target.sessionId, 'ses_2')

  // Worker can append progress via goal_log.
  await service.log({ goal_id: child.goal_id, entry: '完成核心单测', current_state: '单测全绿' })
  const childDetail = await service.get({ goal_id: child.goal_id })
  assert.equal(childDetail.entries.at(-1).author, 'worker')
  assert.equal(childDetail.current_state, '单测全绿')

  // Add a second schedule on parent and manually pause it before closing.
  const sManual = await service.scheduleCreate({
    goal_id: parent.goal_id,
    title: '手动暂停的周报',
    rrule: 'FREQ=WEEKLY;BYHOUR=10',
    prompt: '发周报',
  })
  await service.scheduleEdit({ id: sManual.id, action: 'update', active: false })
  assert.equal(mockSchedule.tasks.get(sManual.id).active, false)

  // Closing parent cascades to child and pauses active schedules without deleting them.
  await service.update({ goal_id: parent.goal_id, status: 'done' })
  assert.equal(mockSchedule.tasks.size, 3)
  assert.equal(mockSchedule.tasks.get(s1.id).active, false)
  assert.equal(mockSchedule.tasks.get(s2.id).active, false)
  assert.equal(mockSchedule.tasks.get(sManual.id).active, false)
  const closedChild = await service.get({ goal_id: child.goal_id })
  assert.equal(closedChild.status, 'done')
  assert.equal(closedChild.schedules.length, 1)

  // Reopening parent resumes only the schedule paused by closing; manually paused stays paused.
  await service.update({ goal_id: parent.goal_id, status: 'active' })
  assert.equal(mockSchedule.tasks.get(s1.id).active, true)
  assert.equal(mockSchedule.tasks.get(sManual.id).active, false)

  // Explicit delete permanently removes the schedule.
  await service.scheduleEdit({ id: sManual.id, action: 'delete' })
  assert.equal(mockSchedule.tasks.has(sManual.id), false)
  const parentAfterDelete = await service.get({ goal_id: parent.goal_id })
  assert.deepEqual(parentAfterDelete.schedules.map((s) => s.id), [s1.id])

  // Structured artifact delivery: attaches to Goal, persists, and enforces read allowlist.
  const reportPath = join(dir, 'daily-brief.md')
  writeFileSync(reportPath, '# 今日 AI 快讯\n\n- 要点 1\n', 'utf8')
  const unregisteredPath = join(dir, 'secret.txt')
  writeFileSync(unregisteredPath, 'top secret', 'utf8')

  const delivered = await service.deliverArtifact({
    path: reportPath,
    title: '今日 AI 快讯',
    summary: '过去 24 小时 5 条重点',
    goal: parent.slug,
  })
  assert.equal(delivered.goal_id, parent.goal_id)
  assert.equal(service.listArtifacts({ goal: parent.goal_id }).artifacts.length, 1)
  const parentWithArt = await service.get({ goal_id: parent.goal_id })
  assert.equal(parentWithArt.artifacts.length, 1)
  assert.equal(parentWithArt.artifacts[0].title, '今日 AI 快讯')
  assert.match(service.readArtifactContent(reportPath).content, /今日 AI 快讯/)
  assert.throws(() => service.readArtifactContent(unregisteredPath), /not registered/i)

  // Role-scoped tool surfaces match spec.
  assert.deepEqual(
    goalToolSpecs(service, { role: 'worker' }).map((x) => x.name),
    ['goal_get', 'goal_log'],
  )
  assert.deepEqual(
    goalToolSpecs(service, { role: 'hyperagent' }).map((x) => x.name),
    ['goal_create', 'goal_update', 'goal_list', 'goal_get', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit', 'artifact_deliver'],
  )
})
