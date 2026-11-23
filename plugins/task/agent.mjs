// Cordis Agent-scope plugin: mounts Issue/PR-style Task tools onto ctx.tools.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ISSUE_STATUS } from '../../protocol/task.mjs'

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

const todos = {
  type: 'array',
  items: { oneOf: [
    { type: 'string' },
    {
      type: 'object',
      additionalProperties: false,
      properties: { id: { type: 'string' }, text: { type: 'string', required: true }, done: { type: 'boolean' } },
    },
  ] },
}

function register(ctx, tool) {
  return ctx.tools.register(defineTool({ output, ...tool }))
}

export function registerIssueTaskTools(ctx, tasks) {
  if (!tasks) throw new Error('whale-task-agent requires ctx.tasks service')
  const disposers = []

  disposers.push(
    register(ctx, {
      name: 'issue_create',
      description: '创建一个结构化 Task（类似 GitHub Issue/PR），用于跟踪目标、工作目录、待办清单、产物引用与交接摘要；可被多个 Worker 接力执行。',
      parameters: {
        title: { type: 'string' },
        goal: { type: 'string', required: true },
        workspaceDir: { type: 'string', description: '可选：绑定的工作目录或仓库/worktree 路径' },
        labels: { type: 'array', items: { type: 'string' } },
        todos,
        sourceChannelId: { type: 'string' },
      },
      execute: (params) => tasks.create(params),
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'issue_update',
      description: '更新 Task 的状态（open/in_progress/blocked/in_review/done/cancelled）、待办清单、工作事实、产物版本引用或交接摘要。',
      parameters: {
        id: { type: 'string', required: true },
        expectedRevision: { type: 'integer', description: '可选：按最新 Task revision 更新，拒绝覆盖较新的修改' },
        status: { type: 'string', enum: Object.values(ISSUE_STATUS) },
        workspaceDir: { type: 'string' },
        todos,
        factsDelta: { type: 'array', items: { type: 'string' } },
        artifactRefs: {
          type: 'array',
          items: { oneOf: [
            { type: 'string' },
            {
              type: 'object',
              additionalProperties: false,
              properties: { path: { type: 'string', required: true }, version: { type: 'string' }, label: { type: 'string' } },
            },
          ] },
        },
        handoffSummary: { type: 'string' },
      },
      execute: ({ id, ...patch }) => tasks.update(id, patch),
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'issue_list',
      description: '查看当前持久化 Task/Issue 列表（可按状态、工作目录或仅未完成过滤）。',
      parameters: {
        status: { type: 'string' },
        workspaceDir: { type: 'string' },
        openOnly: { type: 'boolean' },
      },
      execute: async (params) => ({ tasks: await tasks.list(params) }),
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'issue_comment',
      description: '向指定 Task 追加一条进展或评审备注（类似 Issue Comment）。',
      parameters: {
        id: { type: 'string', required: true },
        author: { type: 'string' },
        body: { type: 'string', required: true },
      },
      execute: ({ id, author, body }) => tasks.addComment(id, { author, body }),
    }),
  )

  disposers.push(
    register(ctx, {
      name: 'issue_promise',
      description: '记录已经向用户承诺的 Web 交付和截止时间；延期时引用当前承诺 ID，保留原定结果。',
      parameters: {
        taskId: { type: 'string', required: true },
        dueAt: { type: 'string', description: '带时区的 ISO 8601 时间', required: true },
        outcome: { type: 'string', description: '承诺交付的具体结果', required: true },
        messageRef: { type: 'string', description: '承诺消息引用；没有稳定 ID 时用承诺原文', required: true },
        replaces: { type: 'string', description: '延期时填当前承诺 ID' },
      },
      execute: (params, { callId }) => tasks.setPromise({ ...params, requestId: callId }),
    }),
    register(ctx, {
      name: 'issue_withdraw_promise',
      description: '撤回不能再履行的承诺，记录理由；不要把未兑现的承诺标记为已交付。',
      parameters: {
        taskId: { type: 'string', required: true },
        promiseId: { type: 'string', required: true },
        reason: { type: 'string', required: true },
      },
      execute: (params) => tasks.withdrawPromise(params),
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
