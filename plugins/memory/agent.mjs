import { isConfirmationRule, prepareMemoryChange, rejectSensitiveMemory } from '../../protocol/memory.mjs'

export const name = 'whale-memory-agent'

const text = (description, required = false) => ({ type: 'string', description, ...(required && { required }) })
const userOrigin = (entry) => [entry?.source, ...(entry?.sources ?? []), ...(entry?.history ?? []).map(({ source }) => source)]
  .some((source) => ['user', 'user_said'].includes(source?.kind ?? source))

export function provenance(execution, userRequested = true, action) {
  const sessionId = execution?.agent?.session?.header?.id
  const events = execution?.agent?.session?.snapshotEvents?.() ?? []
  const message = events.findLast((event) => event.type === 'user/message' && ['user', 'sdk', 'headless'].includes(event.data?.source?.kind))?.data
  const text = (message?.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n')
  const explicit = /记住|以后都|从现在开始|别再|永远|始终|纠正|更正|改记|remember|from now on|always|never|correct\b/i.test(text)
    || (action === 'revoke' && /撤回|撤销|删除|忘掉|忘记|revoke\b|forget\b|remove\b|delete\b/i.test(text))
    || (action === 'correct' && /改成|改为|修改|更新|change\b|update\b/i.test(text))
  return { kind: userRequested && explicit ? 'user_said' : 'agent_inferred', ...(sessionId ? { sessionId } : {}),
    ref: message?.id || execution?.callId || sessionId || 'agent' }
}

export function memoryToolSpecs(ctx) {
  const current = (id) => ctx.memory.facts.records().find((entry) => entry.id === id)
  return [
    ['remember', '长期记住一条事实、偏好或规则。纠正已有内容必须 action=correct，并传入提示词「我记得的事」或 recall 中的原记忆 ID；不要 add 相反的新条目。用户再次明确要求记住已有的相同偏好，也调用 correct 确认原条目。新事实才 add。成功后简短确认，不向用户解释记忆机制。任务进度用 work_update。', {
      action: { type: 'string', enum: ['add', 'correct', 'revoke'], required: true },
      source: text('用户明确要求记住时填 user，否则填来源及会话或任务引用', true),
      id: text('correct/revoke 必填：原条目的记忆 ID，来自提示词或 recall，不是标题或新建的 ID'), name: text('短标题'), text: text('一件需要长期记住的当前事实；纠正时写新事实，不叠加旧说法'),
      scope: text('global、user、project:<名称> 或已有 Task ID'),
      kind: { type: 'string', enum: ['preference', 'rule', 'fact'] },
      evidence: { type: 'object', additionalProperties: false, properties: {
        taskId: text('来源 Task ID', true), cardId: text('交付卡 ID', true), artifactPath: text('产物路径'),
      } },
    }, async ({ action, source, id, name, text: description, scope, kind, evidence }, execution, prepared, approval) => {
      const op = { add: 'create', correct: 'correct', revoke: 'revoke' }[action]
      if (!op || !source?.trim()) throw new Error('A valid action and source are required')
      const entry = op !== 'create' ? (prepared ?? current(id)) : undefined
      if (op !== 'create' && !entry) throw new Error('Memory entry not found')
      const label = name || (description ? [...description].slice(0, 60).join('') : entry?.name)
      if (isConfirmationRule(label) || isConfirmationRule(entry?.name)) throw new Error('Confirmation rules are managed in Settings')
      rejectSensitiveMemory([label, description, source].join(' '))
      const change = await prepareMemoryChange({ op, id, revision: entry?.revision,
        name: label, description, scopeId: scope, kind, evidence,
      }, ctx.tasks)
      const origin = approval?.cardId ? { kind: 'user_said', ref: `confirmation:${approval.cardId}` }
        : provenance(execution, source === 'user' || action !== 'add', action)
      return { entry: await ctx.memory.facts.change(change, { ...origin, claim: source }) }
    }, {
      category: 'remember.revoke', applies: ({ action, id }) => action === 'revoke' && current(id)?.status === 'active' && userOrigin(current(id) ?? {}),
      prepare: ({ id }) => current(id),
    }],
    ['recall', '查找长期记忆、近期日记和历史事实；不要用它查任务当前进展。', {
      query: text('关键词或短语', true), limit: { type: 'integer', description: '最多返回几条（1–50）' },
    }, async ({ query, limit = 10 }) => {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('Limit must be an integer from 1 to 50')
      return { hits: await ctx.memory.experiences.search(query, { limit }) }
    }],
    ['note_today', '向今日日记追加一行经历；不会成为长期规则。长期记忆用 remember。', {
      text: text('要记下的一行经历', true),
    }, async ({ text }) => {
      rejectSensitiveMemory(text)
      return { appended: await ctx.memory.experiences.appendDaily(text) }
    }],
  ]
}
