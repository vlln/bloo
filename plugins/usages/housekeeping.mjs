// Host side of the `housekeeping` permission: the review a cleanup run reads and the few changes it
// may make to the bot's own ledgers. Every change is checked against the host's own stale rules,
// counted against the run's budget and journaled; the run itself is just a usage on a trigger.
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HOUSEKEEPING_PERMISSION, STALE, alreadyRecorded, localIso, nextMorning, reviewLedger } from '../../protocol/housekeeping.mjs'
import { pendingConfirmations } from '../../protocol/confirmation.mjs'

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })
const clean = (value, max) => [...String(value ?? '').trim()].slice(0, max).join('')
const DEFAULT_ACTIONS = 20
const SAID_DAYS = 2
const SAID_LINES = 30

export function createHousekeeping({ home, tasks, extensions, triggers = () => null, workers = () => null, memory = () => null, now = Date.now }) {
  const dir = join(home, 'housekeeping')
  const journalPath = join(dir, 'runs.jsonl')
  let tail = Promise.resolve()
  const serial = (fn) => { const run = tail.then(fn); tail = run.catch(() => {}); return run }

  async function journal(runId) {
    try {
      return (await readFile(journalPath, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => !runId || entry.runId === runId)
    } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  async function record(run, entry) {
    await mkdir(dir, { recursive: true })
    const line = { runId: run.runId, trigger: run.trigger.id, at: new Date(now()).toISOString(), ...entry }
    await appendFile(journalPath, `${JSON.stringify(line)}\n`)
    return line
  }

  /** What was said in the last two days, straight from her daily journal: the raw material for "said but never recorded". */
  async function said() {
    const lines = []
    for (let back = SAID_DAYS - 1; back >= 0; back -= 1) {
      const date = new Date(now() - back * 86_400_000)
      const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      const raw = await readFile(join(home, 'workspace', 'memory', `${day}.md`), 'utf8').catch(() => '')
      for (const line of raw.split('\n')) if (/说：/.test(line)) lines.push(`${day} ${clean(line.replace(/^-\s*/, ''), 200)}`)
    }
    return lines.slice(-SAID_LINES)
  }

  async function ledgers() {
    const [items, reminders, works, proposals, states] = await Promise.all([
      tasks.list(), tasks.listReminders(), workers()?.store?.list?.() ?? [],
      extensions.list().then((list) => list.filter(({ status }) => status === 'proposed')),
      triggers()?.states?.().catch(() => []) ?? [],
    ])
    const liveProposalIds = (memory() ? pendingConfirmations(memory()) : []).filter(({ tool }) => tool === 'capability_register')
      .map(({ detail }) => { try { return JSON.parse(detail).id } catch { return null } }).filter(Boolean)
    return { tasks: items, reminders, works, proposals, liveProposalIds, triggers: states }
  }

  /** The registration behind this turn, when it is a run that may do housekeeping; anything else is refused. */
  async function authorize(runId) {
    const grant = runId ? await triggers()?.grant?.(runId) : null
    if (!grant?.trigger?.permissions?.includes(HOUSEKEEPING_PERMISSION)) {
      throw fail('housekeeping 只在获准的例行触发运行里可用；现在不是这样的运行，不要调用。', 403)
    }
    return grant
  }

  async function budget(run) {
    const limit = Number(run.trigger.maxActions) > 0 ? Number(run.trigger.maxActions) : DEFAULT_ACTIONS
    const used = (await journal(run.runId)).filter(({ action }) => ['close', 'file'].includes(action)).length
    return { limit, used, left: Math.max(0, limit - used) }
  }
  async function spend(run) {
    const { left, limit } = await budget(run)
    if (!left) throw fail(`这次运行的改动次数已用完（上限 ${limit}）；剩下的留到下次。`, 429)
  }

  async function review(run) {
    const state = await ledgers()
    const result = reviewLedger({ now: now(), ...state })
    await record(run, { action: 'review', stale: result.stale.map(({ ref }) => ref), problems: result.problems.map(({ kind, ref }) => `${kind}:${ref}`) })
    const { left } = await budget(run)
    return { now: localIso(now()), defaultDueAt: localIso(nextMorning(now())), ...result, said: await said(), actionsLeft: left,
      rules: 'close 只接受 stale 里的 ref；file 的 reminder 要带时区的 dueAt，不填就用 defaultDueAt；report 每次运行一件。' }
  }

  const close = (run, { ref, reason } = {}) => serial(async () => {
    const why = clean(reason, 300)
    if (!why) throw fail('close 需要一句话的 reason')
    await spend(run)
    const state = await ledgers()
    const entry = reviewLedger({ now: now(), ...state }).stale.find((item) => item.ref === String(ref ?? '').trim())
    if (!entry) throw fail('这个 ref 不在 stale 里（没过期、已经关了，或写错了），不能关。先 review 再照抄 ref。', 409)
    const note = `例行清理关闭：${why}`
    const [, first, second] = entry.ref.split(':')
    if (entry.kind === 'task') {
      const task = state.tasks.find(({ id }) => id === first)
      const promise = task.promises?.at(-1)
      if (promise?.status === 'open') await tasks.withdrawPromise({ taskId: task.id, promiseId: promise.id, reason: note })
      await tasks.addComment(task.id, { author: 'housekeeping', body: note })
      await tasks.update(task.id, { status: 'cancelled' })
      for (const work of state.works.filter((item) => item.taskId === task.id && item.active)) {
        await workers()?.update?.({ work: work.id, active: false }).catch(() => {})
      }
    } else if (entry.kind === 'promise') await tasks.withdrawPromise({ taskId: first, promiseId: second, reason: note })
    else if (entry.kind === 'reminder') await tasks.withdrawPromise({ promiseId: first, reason: note })
    else if (entry.kind === 'proposal') await extensions.reject(first, { actor: 'housekeeping', reason: note })
    await record(run, { action: 'close', ref: entry.ref, kind: entry.kind, what: entry.what, hostReason: entry.why, reason: why })
    return { closed: entry.ref, kind: entry.kind, what: entry.what, actionsLeft: (await budget(run)).left }
  })

  const file = (run, { kind, text, dueAt, evidence } = {}) => serial(async () => {
    const body = clean(text, 500)
    if (!['reminder', 'task'].includes(kind) || !body) throw fail('file 需要 kind（reminder 或 task）和 text')
    await spend(run)
    // Filing is for what was plainly promised and never written down, not for rebuilding the Task list at night.
    if ((await journal(run.runId)).filter(({ action }) => action === 'file').length >= STALE.filed) throw fail(`一次运行最多补记 ${STALE.filed} 条；其余的留到下次。`, 429)
    const state = await ledgers()
    if (alreadyRecorded(body, state)) throw fail('已经有同样内容的事项或提醒，不用再记。', 409)
    const source = clean(evidence, 300)
    const suffix = createHash('sha256').update(`${kind}:${body}`).digest('hex').slice(0, 12)
    let filed
    if (kind === 'reminder') {
      const due = dueAt ? String(dueAt).trim() : new Date(nextMorning(now())).toISOString()
      if (!(Date.parse(due) > now())) throw fail('提醒的 dueAt 要是带时区的将来时间；拿不准就不填，用 defaultDueAt。')
      const promise = await tasks.setPromise({ dueAt: due, outcome: body, messageRef: source || `例行清理补记 ${run.runId}`, requestId: `${run.runId}:file:${suffix}` })
      filed = { ref: `reminder:${promise.id}`, dueAt: promise.dueAt }
    } else {
      const task = await tasks.create({ title: clean(body, 60), goal: body, labels: ['housekeeping'], facts: source ? [`依据：${source}`] : [],
        handoffSummary: '例行清理补记：说过要做但一直没有记录，还没开始。' })
      filed = { ref: `task:${task.id}` }
    }
    await record(run, { action: 'file', kind, text: body, ...filed, ...(source && { evidence: source }) })
    return { filed: filed.ref, kind, ...(filed.dueAt && { dueAt: filed.dueAt }), actionsLeft: (await budget(run)).left }
  })

  const report = (run, { problem } = {}) => serial(async () => {
    const body = clean(problem, 400)
    if (!body) throw fail('report 需要 problem：一句话写清是哪件事、等了多久、需要他做什么')
    if ((await journal(run.runId)).some(({ action }) => action === 'report')) throw fail('这次运行已经报过一件了；一次只报最要紧的一件。', 409)
    // Filed as a reminder due now: the promise clock raises it with him, and holds it until quiet hours end.
    const promise = await tasks.setPromise({ dueAt: new Date(now() + 60_000).toISOString(), outcome: `例行清理发现一个问题：${body}`,
      messageRef: `例行清理 ${run.runId}`, requestId: `${run.runId}:report` })
    await record(run, { action: 'report', problem: body, ref: `reminder:${promise.id}` })
    return { reported: true, deliveredBy: '宿主会在免打扰时段之后提醒他，你现在不用再说。' }
  })

  return { authorize, review, close, file, report, journal }
}
