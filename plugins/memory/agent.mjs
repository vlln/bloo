// Cordis Agent-scope plugin: mounts memory_* tools backed by ctx.memory onto ctx.tools.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { memoryServiceFor } from './index.mjs'

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function registerMemoryTools(ctx, memory) {
  const service = memory ?? memoryServiceFor('default')
  const specs = [
    [
      'memory_facts_update',
      '读取或更新当前有效工作事实（facts）。支持 merge（合并新增）、set（整体替换）、clear（清空）或 read（读取）。',
      {
        scopeId: { type: 'string', description: '事实作用域，默认 global，也可传具体 taskId' },
        mode: { type: 'string', description: '操作类型：merge / set / clear / read，默认 read' },
        facts: { type: 'array', items: { type: 'string' }, description: '事实条目标注列表' },
      },
      async ({ scopeId = 'global', mode = 'read', facts = [] }) => {
        if (mode === 'set') {
          return { scopeId, facts: await service.facts.set(scopeId, facts) }
        }
        if (mode === 'merge') {
          return { scopeId, ...(await service.facts.merge(scopeId, facts)) }
        }
        if (mode === 'clear') {
          await service.facts.clear(scopeId)
          return { scopeId, facts: [] }
        }
        return { scopeId, facts: service.facts.list(scopeId) }
      },
    ],
    [
      'memory_search',
      '检索当前有效工作事实、USER.md 偏好、MEMORY.md 长期记忆、NOTES.md 及近期日记。',
      {
        query: { type: 'string', description: '检索关键词或短语', required: true },
        limit: { type: 'number', description: '最多返回条数，默认 10' },
      },
      async ({ query, limit = 10 }) => ({
        hits: await service.experiences.search(query, { limit }),
      }),
    ],
    [
      'memory_preference_upsert',
      '新增、更新或删除 USER.md / MEMORY.md 中的长期记忆条目。',
      {
        target: { type: 'string', description: '目标：user 或 memory，默认 memory' },
        op: { type: 'string', description: '操作：upsert（默认）或 delete' },
        id: { type: 'string', description: '更新或删除时的条目编号（如 u1、m2）' },
        text: { type: 'string', description: '条目正文（删除时可省略）' },
        source: { type: 'string', description: '来源：user 或 agent，默认 agent' },
      },
      async ({ target = 'memory', op = 'upsert', id, text, source = 'agent' }) => {
        if (op === 'delete') {
          return service.preferences.remove({ target, id })
        }
        return service.preferences.upsert({ target, id, text, source })
      },
    ],
    [
      'memory_experience_append',
      '向今天的经验日记（memory/YYYY-MM-DD.md）追加一条记录。',
      {
        text: { type: 'string', description: '要记录的一行经历或结论', required: true },
      },
      async ({ text }) => ({
        appended: await service.experiences.appendDaily(text),
      }),
    ],
  ]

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

export const name = 'whale-memory-agent'
export const inject = ['tools', 'memory']

export function apply(ctx) {
  const dispose = registerMemoryTools(ctx, ctx.memory)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'whale-memory-agent: tools')
  }
  return dispose
}
