export const confirmationMessages = {
  zh: {
    'confirmation.capability.grant': '授予能力',
    'confirmation.memory.revoke': '撤回记忆',
    'confirmation.memory.correct': '纠正记忆',
    'confirmation.memory.add': '添加记忆',
    'confirmation.work.stop': '停止任务',
    'confirmation.message.send': '发送消息',
    'confirmation.promise.withdraw': '撤回承诺',
    'confirmation.execute': '确认执行',
    'confirmation.details': '查看原始参数',
    'confirmation.approve': '确认',
    'confirmation.reject': '拒绝',
    'confirmation.badge': '需要你确认',
    'confirmation.field.request': '请求',
    'confirmation.field.allows': '确认后',
    'confirmation.field.risk': '风险',
    'confirmation.field.scope': '范围',
    'confirmation.field.expiry': '有效期',
    'confirmation.timeout': '10 分钟内未处理会自动按拒绝处理。',
    'confirmation.submitting': '正在提交…',
    'confirmation.approved': '已确认',
    'confirmation.rejected': '已拒绝',
    'confirmation.gone': '已失效',
    'confirmation.goneHint': '这项请求已在别处处理或已超时，这里不用再操作。',
    'confirmation.retry': '提交失败，请重试',
    'confirmation.unknown': '未提供',
    'confirmation.once': '仅本次有效，确认后立即执行，不会保留授权',
    'confirmation.risk.low': '低',
    'confirmation.risk.medium': '中',
    'confirmation.risk.high': '高',
  },
  en: {
    'confirmation.capability.grant': 'Grant capability',
    'confirmation.memory.revoke': 'Revoke memory',
    'confirmation.memory.correct': 'Correct memory',
    'confirmation.memory.add': 'Add memory',
    'confirmation.work.stop': 'Stop task',
    'confirmation.message.send': 'Send message',
    'confirmation.promise.withdraw': 'Withdraw promise',
    'confirmation.execute': 'Confirm action',
    'confirmation.details': 'View raw arguments',
    'confirmation.approve': 'Approve',
    'confirmation.reject': 'Reject',
    'confirmation.badge': 'Needs your approval',
    'confirmation.field.request': 'Request',
    'confirmation.field.allows': 'If approved',
    'confirmation.field.risk': 'Risk',
    'confirmation.field.scope': 'Scope',
    'confirmation.field.expiry': 'Expiry',
    'confirmation.timeout': 'Unanswered requests are rejected automatically after 10 minutes.',
    'confirmation.submitting': 'Submitting…',
    'confirmation.approved': 'Approved',
    'confirmation.rejected': 'Rejected',
    'confirmation.gone': 'No longer pending',
    'confirmation.goneHint': 'This request was handled elsewhere or timed out. Nothing more to do here.',
    'confirmation.retry': 'Could not submit, try again',
    'confirmation.unknown': 'Not provided',
    'confirmation.once': 'This time only; runs right after approval and leaves no standing grant',
    'confirmation.risk.low': 'Low',
    'confirmation.risk.medium': 'Medium',
    'confirmation.risk.high': 'High',
  },
}

type Locale = 'zh' | 'en'

export function confirmationText(summary: { key: string; text: string } | undefined, locale: Locale) {
  const messages = confirmationMessages[locale]
  const label = messages[summary?.key as keyof typeof messages] || messages['confirmation.execute']
  return summary?.text ? `${label}${locale === 'zh' ? '：' : ': '}${summary.text}` : label
}

export type ConfirmationKind = 'capability' | 'work_stop' | 'send_message' | 'promise_withdraw' | 'memory_revoke' | 'memory' | 'generic'
export type ConfirmationRisk = 'low' | 'medium' | 'high'

export interface ConfirmationDescription {
  kind: ConfirmationKind
  /** Short card title, e.g. 授予能力. */
  title: string
  /** One plain sentence: what is being asked. */
  request: string
  /** Quoted payload the user should read before deciding (message body, memory text, reason). */
  quote?: string
  /** What approving lets the assistant do. */
  allows: string
  risk: { level: ConfirmationRisk; label: string; text: string }
  scope: string
  expiry: string
  /** Extra label/value facts (entrypoint, permissions, recipient…). */
  facts: Array<[string, string]>
}

interface ConfirmationInput {
  tool: string
  detail: string
  summary?: { key: string; text: string }
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

function parseDetail(detail: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(detail)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const copy = {
  zh: {
    quote: (value: string) => `「${value}」`,
    kinds: { skill: '技能', connector: '连接器', device: '设备' } as Record<string, string>,
    capability: '能力',
    grantRequest: (kind: string, name: string) => `{who}想启用${kind}${name}。`,
    grantAllows: (kind: string, transport: string) => `助手和它派出的 Worker 可以调用这个${kind}${transport ? `（通过 ${transport}）` : ''}，直到授权到期或被撤销。`,
    permissions: '权限', entrypoint: '启动命令', endpoint: '服务地址', skillPath: '说明文件', transport: '接入方式',
    riskText: {
      read: '只读取信息，不会改动任何内容。',
      reversible: '会做出改动，但改动可以撤销。',
      irreversible: '可能做出无法撤销的改动。',
      'grants-capability': '会让助手获得新的能力，之后无需再逐次确认。',
      unknown: '宿主没有提供风险等级，请按高风险对待。',
    } as Record<string, string>,
    scopeGlobal: '全局：所有任务都能使用',
    scopeTask: (id: string) => `仅限任务 ${id}`,
    noExpiry: '没有到期时间，撤销前一直有效',
    invalidExpiry: '到期时间无效，请拒绝后让助手重新申请',
    until: (date: string) => `到 ${date} 为止`,
    stopRequest: (goal: string) => goal ? `{who}想停止任务${goal}。` : '{who}想停止一项正在执行的任务。',
    stopAllows: '正在执行这项任务的 Worker 会被终止，未完成的步骤不再继续。',
    stopRisk: '已经做完的改动不会回滚；之后要继续需要重新派发。',
    stopScope: (id: string) => id ? `仅限任务 ${id}` : '仅限这一项任务',
    task: '任务',
    sendRequest: (to: string, channel: string) => `{who}想${channel ? `通过${channel}` : ''}向 ${to || '对方'} 发出下面这条消息。`,
    sendAllows: '这条消息会原样发给上面的收件人。',
    sendRisk: '消息发出后无法撤回，对方会直接看到。',
    sendScope: '仅这一条消息、这一个收件人',
    recipient: '收件人', channel: '渠道', channels: { dingtalk: '钉钉' } as Record<string, string>,
    withdrawRequest: '{who}想撤回一项已经对你做出的交付承诺。',
    withdrawAllows: '这项承诺会被标记为已撤回，不再按原定期限交付。',
    withdrawRisk: '撤回后不会再有到期提醒；任务本身不会被删除。',
    withdrawScope: (id: string) => id ? `仅限任务 ${id} 的这一项承诺` : '仅限这一项承诺',
    reason: '原因',
    revokeRequest: '{who}想撤回一条你亲口确认过的记忆。',
    revokeAllows: '这条记忆会被撤回，之后的对话和任务不再依据它。',
    revokeRisk: '撤回后助手会忘掉这条内容；需要时得重新告诉它。',
    revokeScope: '仅这一条记忆',
    memoryId: '记忆 ID',
    memoryRequest: (action: string) => action === 'correct' ? '{who}想修改一条已有的记忆。' : '{who}想记下一条新的记忆。',
    memoryAllows: '记忆会按下面的内容更新，并用于之后的对话和任务。',
    memoryRisk: '可以在「行为 → 记忆」里查看和撤回。',
    genericRequest: (tool: string) => `{who}想执行一项需要你确认的操作（${tool}）。`,
    genericAllows: '宿主会按原始参数执行这项操作。',
    genericRisk: '宿主没有提供这类操作的说明，请先查看原始参数。',
    genericScope: '仅这一次操作',
  },
  en: {
    quote: (value: string) => `“${value}”`,
    kinds: { skill: 'skill', connector: 'connector', device: 'device' } as Record<string, string>,
    capability: 'capability',
    grantRequest: (kind: string, name: string) => `{who} wants to enable the ${kind} ${name}.`,
    grantAllows: (kind: string, transport: string) => `The assistant and its Workers may call this ${kind}${transport ? ` (over ${transport})` : ''} until the grant expires or is revoked.`,
    permissions: 'Permissions', entrypoint: 'Command', endpoint: 'Endpoint', skillPath: 'Skill file', transport: 'Transport',
    riskText: {
      read: 'Reads information only; changes nothing.',
      reversible: 'Makes changes that can be undone.',
      irreversible: 'May make changes that cannot be undone.',
      'grants-capability': 'Gives the assistant a new capability it can use without asking each time.',
      unknown: 'The host did not provide a risk level; treat it as high risk.',
    } as Record<string, string>,
    scopeGlobal: 'Global: every task may use it',
    scopeTask: (id: string) => `Task ${id} only`,
    noExpiry: 'No expiry; stays active until revoked',
    invalidExpiry: 'Invalid expiry; reject and ask the assistant to request again',
    until: (date: string) => `Until ${date}`,
    stopRequest: (goal: string) => goal ? `{who} wants to stop the task ${goal}.` : '{who} wants to stop a running task.',
    stopAllows: 'The Worker running this task is terminated and unfinished steps do not continue.',
    stopRisk: 'Changes already made are not rolled back; continuing later needs a new dispatch.',
    stopScope: (id: string) => id ? `Task ${id} only` : 'This task only',
    task: 'Task',
    sendRequest: (to: string, channel: string) => `{who} wants to send the message below to ${to || 'the recipient'}${channel ? ` via ${channel}` : ''}.`,
    sendAllows: 'The message is sent to the recipient exactly as shown.',
    sendRisk: 'A sent message cannot be recalled; the recipient sees it right away.',
    sendScope: 'This one message to this one recipient',
    recipient: 'Recipient', channel: 'Channel', channels: { dingtalk: 'DingTalk' } as Record<string, string>,
    withdrawRequest: '{who} wants to withdraw a delivery promise it made to you.',
    withdrawAllows: 'The promise is marked withdrawn and is no longer due at the original time.',
    withdrawRisk: 'No further overdue reminders for it; the task itself is not deleted.',
    withdrawScope: (id: string) => id ? `This one promise on task ${id}` : 'This one promise',
    reason: 'Reason',
    revokeRequest: '{who} wants to revoke a memory you confirmed yourself.',
    revokeAllows: 'The memory is revoked and no longer used in later conversations or tasks.',
    revokeRisk: 'The assistant forgets this; you would have to tell it again.',
    revokeScope: 'This one memory',
    memoryId: 'Memory ID',
    memoryRequest: (action: string) => action === 'correct' ? '{who} wants to change an existing memory.' : '{who} wants to save a new memory.',
    memoryAllows: 'The memory is updated as shown and used in later conversations and tasks.',
    memoryRisk: 'You can review and revoke it under Behavior → Memory.',
    genericRequest: (tool: string) => `{who} wants to run an action that needs your approval (${tool}).`,
    genericAllows: 'The host runs this action with the raw arguments.',
    genericRisk: 'The host gave no description for this kind of action; check the raw arguments first.',
    genericScope: 'This one action',
  },
}

const grantRiskLevel: Record<string, ConfirmationRisk> = { read: 'low', reversible: 'medium', irreversible: 'high', 'grants-capability': 'high' }

function formatExpiry(value: unknown, locale: Locale) {
  const words = copy[locale]
  if (value == null || value === '') return words.noExpiry
  const date = new Date(String(value))
  if (Number.isNaN(date.getTime())) return words.invalidExpiry
  return words.until(date.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour12: false, timeZoneName: 'short' }))
}

/** Turns a host confirmation card into the plain-language fields the chat card shows. Never throws on odd input. */
export function describeConfirmation(card: ConfirmationInput, locale: Locale, assistant?: string): ConfirmationDescription {
  const who = assistant?.trim() || (locale === 'zh' ? '鲸鱼娘' : 'The assistant')
  const described = describeFields(card, locale)
  return { ...described, request: described.request.replace('{who}', () => who) }
}

function describeFields(card: ConfirmationInput, locale: Locale): ConfirmationDescription {
  const messages = confirmationMessages[locale]
  const words = copy[locale]
  const args = parseDetail(card.detail)
  const summary = text(card.summary?.text)
  const risk = (level: ConfirmationRisk, body: string) => ({ level, label: messages[`confirmation.risk.${level}`], text: body })
  const facts = (...entries: Array<[string, unknown]>) => entries
    .map(([label, value]) => [label, Array.isArray(value) ? value.map(text).filter(Boolean).join(locale === 'zh' ? '、' : ', ') : text(value)] as [string, string])
    .filter(([, value]) => value)
  const once = messages['confirmation.once']

  if (card.tool === 'capability_register') {
    const kind = words.kinds[text(args.kind)] ?? words.capability
    const name = summary || text(args.name) || text(args.id)
    const scope = args.scope && typeof args.scope === 'object' ? args.scope as { type?: unknown; taskId?: unknown } : undefined
    const level = text(args.riskLevel)
    return {
      kind: 'capability', title: messages['confirmation.capability.grant'],
      request: words.grantRequest(kind, name ? words.quote(name) : ''),
      quote: text(args.description) || undefined,
      allows: words.grantAllows(kind, text(args.transport).toUpperCase()),
      risk: risk(grantRiskLevel[level] ?? 'high', words.riskText[level] ?? words.riskText.unknown),
      scope: scope?.type === 'global' ? words.scopeGlobal : scope?.type === 'task' && text(scope.taskId)
        ? words.scopeTask(text(scope.taskId)) : messages['confirmation.unknown'],
      expiry: formatExpiry(args.expiresAt, locale),
      facts: facts([words.permissions, args.permissions], [words.entrypoint, args.entrypoint], [words.endpoint, args.endpoint], [words.skillPath, args.skillPath]),
    }
  }
  if (card.tool === 'work_stop') {
    return {
      kind: 'work_stop', title: messages['confirmation.work.stop'],
      request: words.stopRequest(summary ? words.quote(summary) : ''),
      allows: words.stopAllows, risk: risk('medium', words.stopRisk),
      scope: words.stopScope(text(args.work)), expiry: once, facts: [],
    }
  }
  if (card.tool === 'send_message') {
    const channel = text(args.channel)
    const to = text(args.to)
    const body = text(args.text) || (summary.startsWith(`${to}: `) ? summary.slice(to.length + 2) : summary)
    return {
      kind: 'send_message', title: messages['confirmation.message.send'],
      request: words.sendRequest(to, words.channels[channel] ?? channel),
      quote: body || undefined, allows: words.sendAllows, risk: risk('high', words.sendRisk),
      scope: words.sendScope, expiry: once,
      facts: facts([words.recipient, to], [words.channel, words.channels[channel] ?? channel]),
    }
  }
  if (card.tool === 'promise') {
    return {
      kind: 'promise_withdraw', title: messages['confirmation.promise.withdraw'],
      request: words.withdrawRequest, quote: text(args.reason) || summary || undefined,
      allows: words.withdrawAllows, risk: risk('medium', words.withdrawRisk),
      scope: words.withdrawScope(text(args.work)), expiry: once, facts: [],
    }
  }
  if (card.tool === 'remember') {
    const action = text(args.action)
    if (action === 'revoke') {
      return {
        kind: 'memory_revoke', title: messages['confirmation.memory.revoke'],
        request: words.revokeRequest, quote: summary || undefined,
        allows: words.revokeAllows, risk: risk('medium', words.revokeRisk),
        scope: words.revokeScope, expiry: once, facts: [],
      }
    }
    return {
      kind: 'memory', title: messages[action === 'correct' ? 'confirmation.memory.correct' : 'confirmation.memory.add'],
      request: words.memoryRequest(action), quote: summary || text(args.text) || undefined,
      allows: words.memoryAllows, risk: risk('low', words.memoryRisk),
      scope: text(args.scope) || messages['confirmation.unknown'], expiry: once, facts: [],
    }
  }
  return {
    kind: 'generic', title: messages['confirmation.execute'],
    request: words.genericRequest(card.tool || messages['confirmation.unknown']),
    allows: words.genericAllows, risk: risk('high', words.genericRisk),
    scope: words.genericScope, expiry: once, facts: [],
  }
}
