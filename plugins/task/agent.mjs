// Cordis Agent-scope plugin: mounts Issue/PR-style Task tools onto ctx.tools.
import { ISSUE_STATUS } from '../../protocol/task.mjs'

function register(ctx, tool) {
  if (typeof ctx?.tools?.register === 'function') {
    return ctx.tools.register(tool)
  }
  if (typeof ctx?.registerTool === 'function') {
    return ctx.registerTool(tool)
  }
  return () => {}
}

function asJsonResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

export function registerIssueTaskTools(ctx, tasks) {
  if (!tasks) throw new Error('whale-task-agent requires ctx.tasks service')
  const disposers = []

  disposers.push(
    register(ctx, {
      name: 'issue_create',
      description: '创建一个结构化 Task（类似 GitHub Issue/PR），用于跟踪目标、工作目录、待办清单、产物引用与交接摘要；可被多个 Worker 接力执行。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          goal: { type: 'string' },
          workspaceDir: { type: 'string', description: '可选：绑定的工作目录或仓库/worktree 路径' },
          labels: { type: 'array', items: { type: 'string' } },
          todos: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, text: { type: 'string' }, done: { type: 'boolean' } },
              required: ['text'],
            },
          },
          sourceChannelId: { type: 'string' },
        },
        required: ['goal'],
      },
      async execute(_callId, params) {
        return asJsonResult(await tasks.create(params))
      },
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'issue_update',
      description: '更新 Task 的状态（open/in_progress/blocked/in_review/done/cancelled）、待办清单、工作事实、产物版本引用或交接摘要。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: { type: 'string', enum: Object.values(ISSUE_STATUS) },
          workspaceDir: { type: 'string' },
          todos: { type: 'array' },
          factsDelta: { type: 'array', items: { type: 'string' } },
          artifactRefs: { type: 'array' },
          handoffSummary: { type: 'string' },
        },
        required: ['id'],
      },
      async execute(_callId, { id, ...patch }) {
        return asJsonResult(await tasks.update(id, patch))
      },
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'issue_list',
      description: '查看当前持久化 Task/Issue 列表（可按状态、工作目录或仅未完成过滤）。',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          workspaceDir: { type: 'string' },
          openOnly: { type: 'boolean' },
        },
      },
      async execute(_callId, params = {}) {
        return asJsonResult({ tasks: await tasks.list(params) })
      },
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'issue_comment',
      description: '向指定 Task 追加一条进展或评审备注（类似 Issue Comment）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          author: { type: 'string' },
          body: { type: 'string' },
        },
        required: ['id', 'body'],
      },
      async execute(_callId, { id, author, body }) {
        return asJsonResult(await tasks.addComment(id, { author, body }))
      },
    }),
  )

  return () => {
    for (const dispose of disposers) dispose?.()
  }
}

export const name = 'whale-task-agent'
export const inject = ['tools', 'tasks']

export function apply(ctx) {
  const dispose = registerIssueTaskTools(ctx, ctx.tasks)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-task-agent: tools')
  }
  return dispose
}
