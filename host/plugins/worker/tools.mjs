import { randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ISSUE_STATUS, workReviewFeedback } from '../../protocol/task.mjs'
import { createConfirmationGate } from '../../protocol/confirmation.mjs'
import { modelHostId, modelToolValue } from './model-view.mjs'
import { collectUserInputs } from './review-context.mjs'

const str = (description, required = false) => ({ type: 'string', description, ...(required && { required }) })
const strings = { type: 'array', items: { type: 'string' } }
const work = str('Task ID', true)
const action = (...values) => ({ type: 'string', enum: values, required: true })
const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}
const artifactRefs = { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
  path: str('宿主 artifacts/ 中的产物路径', true),
  version: { type: 'string' }, label: { type: 'string' },
  evidence: { type: 'object', additionalProperties: false, properties: {
    kind: action('patch', 'test', 'recording'),
    files: { type: 'integer' }, added: { type: 'integer' }, removed: { type: 'integer' },
    passed: { type: 'integer' }, failed: { type: 'integer' }, skipped: { type: 'integer' },
  } },
} } }
const verification = { type: 'object', additionalProperties: false, properties: {
  kind: action('node-tap'),
  tests: { ...strings, required: true, description: '相对于补丁根目录的 Node 测试文件；测试文件必须在补丁或宿主配置的基线中。' },
} }
const ui = { type: 'object', additionalProperties: false, properties: {
  kind: action('app', 'change'),
  entry: str('相对于补丁根目录的 Node 界面启动入口；从 PORT 读取端口。', true),
} }

function userInputs(execution) {
  const session = execution?.agent?.session
  return collectUserInputs(session?.snapshotEvents?.() ?? [], session?.header?.id)
}

export function registerMainTools(ctx, registry, { send, memorySpecs = [] } = {}) {
  const tasks = ctx.tasks ?? registry.tasks
  const gate = createConfirmationGate(ctx)
  const entries = () => registry.store.list()
  const runs = async (taskId) => (await entries()).filter((item) => item.taskId === taskId)
  const resolve = async (taskId) => {
    const task = await tasks?.get(taskId)
    if (!task) throw new Error('Unknown Task')
    const candidates = await runs(task.id)
    const run = task.dispatch
      ? candidates.find(({ id }) => id === task.dispatch.runId)
      : candidates.at(-1)
    if (!run) throw new Error('Task has no Worker run')
    return { task, run }
  }
  // Her own conversation (and other rooms of her preset) are never candidates for adoption.
  const self = (execution) => {
    const session = execution?.agent?.session
    return { sessionId: session?.header?.id, preset: session?.header?.agentPreset }
  }
  const requestId = (execution) => execution?.callId
    ? `tool:${execution.agent?.session?.header?.id ?? execution.agent?.id ?? ''}:${execution.callId}`
    : randomUUID()
  const specs = [
    ['work_start', '有事情需要执行时交给 Worker。一次只交办一件；补充原任务用 work_send，不要重复派发。', {
      goal: str('任务的一句话目标', true), text: str('完整目标、背景及约束', true),
      mode: { type: 'string', enum: ['single'] }, driver: str('Worker 驱动，默认 dsh'),
      target: str('可选：work_list 返回的执行端 ID，不填写地址'), cwd: str('工作目录'), taskId: str('继续已有 Task 时填入'),
      facts: strings, requiredCapabilities: strings,
    }, async ({ mode = 'single', ...args }, execution) => {
      if (mode !== 'single') throw new Error('Only single work is supported')
      if (args.target?.startsWith('host-')) {
        const driver = args.driver ?? 'dsh'
        const host = (await registry.listTargets(driver)).find((host) => modelHostId(host.id ?? host.origin, driver) === args.target)
        if (!host) throw new Error('Unknown Worker host')
        args.target = host.id ?? host.origin
      }
      const id = requestId(execution)
      const inputs = userInputs(execution).slice(-4)
      const latest = inputs.pop()
      return registry.dispatch({ ...args, requestId: id, persist: true, ensureTask: true,
        reviewRequest: latest && { ...latest, previous: inputs.map(({ text }) => text), delegated: args.text } })
    }],
    ['work_send', '把新增要求、约束或用户答复发给原 Worker；不要为同一件事另起 Worker。work 填 tasks[].id（Task ID），不是 works[].id（run ID）。', {
      work, text: str('要发给 Worker 的内容', true), mode: { type: 'string', enum: ['steer', 'followup', 'queue'] },
      factsDelta: strings,
    }, async ({ work: taskId, ...args }, execution) => registry.send({
      ...args, work: (await resolve(taskId)).run.id, requestId: requestId(execution), reviewInput: userInputs(execution).at(-1),
    })],
    ['work_read', '读取指定任务的实际结果。宿主提示完成或待交付，或用户要求核对产出、交付时，先读取结果再回复或交付；work_list 的 running 不代表没有就绪的结果。不要轮询；中断或出错的半截内容不算结果，用 work_send 继续。', {
      work,
    }, async ({ work: taskId }) => {
      const { run } = await resolve(taskId)
      const result = await registry.readNew(run)
      const reviewFeedback = workReviewFeedback(await tasks.get(taskId))
      return { ...result, ...(reviewFeedback ? { reviewFeedback } : {}) }
    }],
    ['work_update', '记录任务当前要求、等待什么或下一步；停止执行用 work_stop，交付用 deliver。', {
      work, note: str('当前要求、等待条件或下一步'),
      status: { type: 'string', enum: [ISSUE_STATUS.OPEN, ISSUE_STATUS.IN_PROGRESS, ISSUE_STATUS.BLOCKED] },
      active: { type: 'boolean', description: '是否自动跟进；不会停止执行' },
    }, async ({ work: taskId, note, status, active }) => {
      const task = await tasks.get(taskId)
      if (!task) throw new Error('Unknown Task')
      if (status && ![ISSUE_STATUS.OPEN, ISSUE_STATUS.IN_PROGRESS, ISSUE_STATUS.BLOCKED].includes(task.status)) {
        throw new Error('Task status is managed by its review or terminal state')
      }
      if (status && ![ISSUE_STATUS.OPEN, ISSUE_STATUS.IN_PROGRESS, ISSUE_STATUS.BLOCKED].includes(status)) {
        throw new Error('Invalid work status')
      }
      if (status && task.currentCardId) throw new Error('Current card manages Task status')
      if (active !== undefined) await registry.update({ work: (await resolve(taskId)).run.id, note, active })
      else if (note !== undefined) {
        const run = (await runs(taskId)).at(-1)
        if (run) await registry.update({ work: run.id, note })
      }
      return { task: await tasks.update(taskId, { expectedRevision: task.revision,
        ...(note !== undefined && { handoffSummary: note }), ...(status && { status }),
      }) }
    }],
    ['work_stop', '仅当用户明确终止某项任务的执行时用。打断当前说话、暂停听补充要求或询问进度，不是终止任务，不调用本工具。只取消跟进用 work_update。宿主会请求确认。', {
      work,
    }, async ({ work: taskId }, _execution, target) => {
      const current = (await resolve(taskId)).run
      if (target && (current.id !== target.id || current.session !== target.session || current.observedSeq !== target.observedSeq)) {
        throw new Error('Worker changed while awaiting confirmation')
      }
      return registry.stop({ work: current.id })
    }, { category: 'work_stop', prepare: async ({ work: taskId }) => (await resolve(taskId)).run }],
    ['work_list', '列出未完成的事及连接的 Worker；恢复或压缩后先用它，不要用来反复查执行结果；对话插话先文字接话。', {
      driver: str('查看指定驱动的宿主，默认 dsh'),
      sessions: { type: 'boolean', description: '同时列出该驱动下已有的会话（含用户自己开的），供 work_adopt 接管' },
    }, async ({ driver = 'dsh', sessions = false }, execution) => {
      const existing = !sessions ? null : registry.drivers.has(driver)
        ? await registry.listSessions({ driver, self: self(execution) }) : { supported: false, sessions: [] }
      return {
        tasks: await tasks?.list({ openOnly: true }) ?? [],
        reminders: await tasks?.listReminders() ?? [],
        works: (await entries()).filter(({ active }) => active),
        drivers: registry.listDrivers(),
        hosts: registry.drivers.has(driver) ? await registry.listTargets(driver) : [],
        ...(existing ? { sessions: existing.sessions } : {}),
        ...(existing && !existing.supported ? { sessionsNote: '该驱动不支持接管已有会话' } : {}),
        ...(existing?.unreachable ? { sessionsUnreachable: existing.unreachable } : {}),
      }
    }],
    ['work_adopt', '接管一个已经存在的会话（任意驱动，通常是用户在别处自己开的），之后用 work_send/work_read/work_stop 像自己派发的任务一样跟进。只在用户要你接手、查看或继续某个已有会话时用；本工具不向该会话发送任何内容，返回的 last 是它此前最后的回复。接管的会话读到结果后直接告诉用户，不走 deliver。', {
      session: str('work_list(sessions: true) 返回的会话 ID', true), goal: str('接管后要跟进的事，一句话', true),
      driver: str('该会话所属的 Worker 驱动，默认 dsh'), note: str('当前要求或下一步'), facts: strings,
    }, async ({ session, driver = 'dsh', ...args }, execution) => {
      const { sessions } = await registry.listSessions({ driver, limit: 500, self: self(execution) })
      const found = sessions.find(({ id }) => id === session)
      if (!found) throw new Error('没有这个会话；先用 work_list(sessions: true) 查看')
      return registry.adopt({ ...args, driver, target: found.target, session: found.sessionId, cwd: found.cwd, self: self(execution) })
    }],
    ['deliver', '将最新完整结果私下提交宿主复跑和独立评审，不会立即给用户看。checking/revising 时尚未交付；宿主会处理退修，不用 work_send，也不要转述草稿。只有 published 表示卡已发布；不代表用户验收。', {
      work, text: str('面向用户的交付说明', true), promiseId: str('结果符合当前承诺时引用'), artifactRefs, verification, ui,
    }, async ({ work: taskId, ...args }, execution) => {
      const { task, run } = await resolve(taskId)
      const { sessionId, seq } = task.reviewRequest ?? {}
      const followups = userInputs(execution).filter((input) => input.sessionId === sessionId && input.seq > seq)
      const result = await registry.publishWorkCard({
        ...args, taskId, runId: run.id, expectedRevision: task.revision,
        endSeq: run.lastReadFinalSeq, requireRead: true, followups,
      })
      if (result?.status === 'checking') return { ...result, publicStatus: '还在核对，结果暂不公布。' }
      if (result?.status === 'revising') return { ...result, publicStatus: '还在修改，结果暂不公布。' }
      return result
    }],
    ['ask_user', '只有缺少关键回答、决定或确认时才找用户。可自行判断时不要打扰；不可逆操作直接调用对应工具。', {
      kind: action('question', 'decision', 'approval'), text: str('面向用户的简短问题', true),
      options: strings, work: str('需要原 Worker 收到答复时填 Task ID'),
    }, async ({ kind, text, options, work: taskId }, execution) => {
      const choices = [...new Set((options ?? []).map((option) => option.trim()).filter(Boolean))]
      if (kind === 'decision' ? choices.length < 2 || choices.length > 4 : choices.length !== 0) {
        throw new Error('Only a decision takes two to four distinct options')
      }
      if (taskId && kind !== 'approval') {
        const { task, run } = await resolve(taskId)
        return { card: await registry.publishWorkCard({ taskId, runId: run.id,
          expectedRevision: task.revision, text, options: choices, requestId: requestId(execution) }) }
      }
      return gate.ask({ kind, text, choices }, execution)
    }],
    ['promise', '记录交付承诺或独立的定时提醒。纯提醒不填 work，不创建 Task 或 Worker；到期检查时按 outcome 提醒。期限有变则延期，不能兑现才撤回。不是任务备注。', {
      action: action('set', 'extend', 'withdraw'), work: str('可选 Task ID；独立提醒不填'), dueAt: str('带时区的交付时间'),
      outcome: str('承诺交付的结果'), messageRef: str('承诺原话或消息引用'),
      promiseId: str('当前承诺 ID'), reason: str('撤回原因'),
    }, async ({ action: op, work: taskId, promiseId, reason, ...args }, execution) => {
      if (op === 'withdraw') return { promise: await tasks.withdrawPromise({ taskId, promiseId, reason }) }
      if (op === 'extend' && !promiseId) throw new Error('Extension requires the current promise')
      const prior = op === 'extend' ? (taskId ? (await tasks.get(taskId))?.promises : await tasks.listReminders())?.find(({ id }) => id === promiseId) : null
      if (op === 'extend' && (!prior || Date.parse(args.dueAt) <= Date.parse(prior.dueAt))) {
        throw new Error('Extension requires a later deadline')
      }
      return { promise: await tasks.setPromise({ outcome: prior?.outcome, ...args, taskId,
        replaces: op === 'extend' ? promiseId : undefined, requestId: requestId(execution) }) }
    }, { category: 'promise.withdraw', applies: ({ action: op }) => op === 'withdraw' }],
    ...memorySpecs,
    ['send_message', '发送用户要求对外发布的文字消息；和当前用户对话用普通回复。宿主会展示收件人和原文并请求确认。', {
      channel: action('dingtalk'), to: str('钉钉群或个人地址', true), text: str('要发送的完整文字', true),
    }, async ({ channel, to, text }) => {
      if (channel !== 'dingtalk') throw new Error('Unsupported message channel')
      return send({ to, text })
    }, { category: 'send_message' }],
  ]
  const releases = specs.map(([name, description, parameters, execute, effect]) => {
    const tool = defineTool({
      name, description, parameters, output,
      async execute(args, execution) {
        try {
          const invoke = (input, target, approval) => execute(input, execution, target, approval)
          const value = effect && (!effect.applies || effect.applies(args))
            ? await gate.run({ name, effect, args, execution, invoke }) : await invoke(args)
          const result = value?.ok === false || value?.status === 'needs_confirmation' ? value : { ok: true, ...value }
          return JSON.parse(JSON.stringify(modelToolValue(result, args.driver)))
        } catch (error) {
          return { ok: false, error: modelToolValue(String(error?.message ?? error)) }
        }
      },
    })
    if (effect) tool.effect = 'irreversible'
    return ctx.tools.register(tool)
  })
  return () => {
    gate.dispose()
    for (const release of releases) if (typeof release === 'function') release()
  }
}
