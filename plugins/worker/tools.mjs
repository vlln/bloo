// Unified Agent-scope orchestration tools backed by WorkerRegistry.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { WorkerRegistry } from './registry.mjs'

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

const field = (description, required = false) => ({
  type: 'string',
  description,
  ...(required ? { required: true } : {}),
})

const factsField = (description) => ({
  type: 'array',
  items: { type: 'string' },
  description,
})

function ensureRegistry(storeOrRegistry) {
  if (storeOrRegistry && typeof storeOrRegistry.dispatch === 'function') return storeOrRegistry
  return new WorkerRegistry(storeOrRegistry)
}

function registerBatch(ctx, specs) {
  const releases = specs.map(([name, description, parameters, execute]) =>
    ctx.tools.register(
      defineTool({
        name,
        description,
        parameters,
        output,
        async execute(args) {
          try {
            const value = await execute(args ?? {})
            if (value && value.ok === false) return value
            return { ok: true, ...value }
          } catch (error) {
            return { ok: false, error: String(error?.message ?? error) }
          }
        },
      }),
    ),
  )
  return () => {
    for (const release of releases) {
      if (typeof release === 'function') release()
    }
  }
}

function createSharedHandlers(registry) {
  return {
    listDrivers: async ({ driver = 'dsh', target } = {}) => {
      const drivers = registry.listDrivers()
      const drv = registry.drivers.has(driver) ? registry.getDriver(driver) : null
      if (!drv) return { drivers, hosts: [] }
      const hosts = typeof drv.listTargets === 'function' ? await drv.listTargets() : []
      if (target && typeof drv.listSessions === 'function') {
        return { drivers, hosts, sessions: await drv.listSessions(target) }
      }
      return { drivers, hosts }
    },
    dispatch: (args) => registry.dispatch(args),
    send: (args) => registry.send(args),
    read: (args) => registry.read(args),
    track: (args) => registry.track(args),
    update: (args) => registry.update(args),
    stop: (args) => registry.stop(args),
  }
}

/** Register the backward-compatible worker_* orchestration toolset in Agent scope. */
export function registerWorkerTools(ctx, storeOrRegistry) {
  const registry = ensureRegistry(storeOrRegistry)
  const h = createSharedHandlers(registry)
  return registerBatch(ctx, [
    [
      'worker_hosts',
      '列出已注册的 Worker 驱动、已连接的 DSH 宿主及其普通工作 Session；不读取执行结果。',
      {
        target: field('指定宿主时同时列出它的 Session'),
        driver: field('驱动类型，默认 dsh（可选 claude / codex 等）'),
      },
      h.listDrivers,
    ],
    [
      'worker_start',
      '创建 Worker 并立即交办。text是自然语言目标、必要上下文和约束；driver默认dsh，也可指定claude/codex等已注册驱动。工具只确认已投递，不等待执行。',
      {
        text: field('完整自然语言交办内容', true),
        goal: field('便于恢复的一句话工作索引', true),
        driver: field('Worker 驱动类型，默认 dsh'),
        target: field('宿主地址或名称；仅一个连接或本地驱动时可省略'),
        cwd: field('工作目录；省略时若关联 taskId 则继承 Task 的 workspaceDir'),
        taskId: field('可选：关联的 Task/Issue ID（自动回链 runIds 并继承目录与能力）'),
        requiredCapabilities: factsField('可选：本次执行需要授权的扩展能力 ID 列表'),
        facts: factsField('需要注入的当前有效事实列表'),
      },
      h.dispatch,
    ],
    [
      'worker_send',
      '继续联系原Worker，发送用户补充、修改后的约束或提问答复。运行中默认steer引导继续；工具不等待回复。不要因改要求重新建Session。',
      {
        work: field('工作索引id', true),
        text: field('给Worker的普通文本或回答', true),
        requestId: field('同一次不确定投递的重试沿用此id；新消息不复用'),
        mode: field('steer（默认）或followup/queue'),
        factsDelta: factsField('本次新增或变更的事实约束'),
      },
      h.send,
    ],
    [
      'worker_read',
      '拉取工作状态、阻塞提问及已结束turn的最后Agent回复。只有final=true的turn是Worker给出的回复；outcome为interrupted-unclosed/error/aborted等的turn没有结果。offset用于分页。',
      {
        work: field('省略列出工作索引与可用驱动；填写读取该Worker结果'),
        offset: { type: 'number', description: '结果分页起点，默认0' },
      },
      h.read,
    ],
    [
      'worker_track',
      '接管已有Session并加入轻量工作索引。不会改变Worker提示词或重新派发任务。',
      {
        target: field('目标宿主或工作目录'),
        session: field('已有Session ID', true),
        goal: field('一句话目标', true),
        note: field('相关要求及下一步'),
        driver: field('驱动类型，默认 dsh'),
        facts: factsField('关联当前事实'),
      },
      h.track,
    ],
    [
      'worker_update',
      '更新工作索引。读完并处理结果后用handledThrough确认已处理的endSeq；note记现在等什么和下一步；status可标记accepted/rejected。active=false仅停止自动跟进。',
      {
        work: field('工作id', true),
        note: field('当前有效要求、等待或下一步'),
        handledThrough: { type: 'number', description: '已处理结果的endSeq，不是API throughSeq' },
        active: { type: 'boolean', description: '是否自动跟进' },
        status: field('显式状态：accepted / rejected / delivered / interrupted 等'),
        handoffSummary: field('交接摘要'),
        factsDelta: factsField('增量补充事实'),
      },
      h.update,
    ],
    [
      'worker_stop',
      '请求停止Worker当前回合，保留Session与历史；这不是删除工作。',
      {
        work: field('工作id', true),
      },
      h.stop,
    ],
  ])
}

/** Register the HyperAgent task_* orchestration toolset in Agent scope. */
export function registerTaskTools(ctx, storeOrRegistry) {
  const registry = ensureRegistry(storeOrRegistry)
  const h = createSharedHandlers(registry)
  return registerBatch(ctx, [
    [
      'worker_drivers',
      '列出当前已注册的 Worker 驱动类型、能力声明与可用目标。',
      {
        driver: field('指定驱动类型时同时列出它的目标或会话'),
        target: field('指定目标时列出其会话'),
      },
      h.listDrivers,
    ],
    [
      'task_dispatch',
      '选择指定 Worker 驱动创建持久化 Task 并异步派发执行。',
      {
        text: field('完整自然语言目标与约束', true),
        goal: field('一句话任务摘要', true),
        driver: field('驱动类型（如 dsh / claude / codex），默认 dsh'),
        target: field('目标宿主或实例标识；本地驱动可省略'),
        cwd: field('执行工作目录'),
        facts: factsField('注入给 Worker 的当前有效事实'),
      },
      h.dispatch,
    ],
    [
      'task_steer',
      '向运行中或等待回答的 Task 发送补充要求、事实变更或用户答复。',
      {
        work: field('Task id', true),
        text: field('引导文本或提问答复', true),
        requestId: field('重试沿用的幂等请求 id'),
        mode: field('steer（默认）或 followup'),
        factsDelta: factsField('新增或修改的事实约束'),
      },
      h.send,
    ],
    [
      'task_read',
      '读取 Task 状态、阻塞提问、产物列表及已完成回合结果。',
      {
        work: field('省略列出全部 Task 与可用驱动；填写读取该 Task 详情'),
        offset: { type: 'number', description: '回合分页起点，默认 0' },
      },
      h.read,
    ],
    [
      'task_update',
      '确认已处理的游标，更新交接摘要、后续事实或验收结论（accepted / rejected）。',
      {
        work: field('Task id', true),
        note: field('当前等待条件或下一步'),
        handledThrough: { type: 'number', description: '已处理结果的 endSeq' },
        active: { type: 'boolean', description: '是否继续自动跟进' },
        status: field('显式任务状态，如 accepted / rejected'),
        handoffSummary: field('结构化交接摘要'),
        factsDelta: factsField('增量更新事实'),
      },
      h.update,
    ],
    [
      'task_abort',
      '请求中止指定 Task 的当前执行回合，保留上下文以便后续恢复。',
      {
        work: field('Task id', true),
      },
      h.stop,
    ],
  ])
}
