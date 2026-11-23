export const extensionMessages = {
  zh: {
    status: '状态', risk: '风险', scope: '授权范围', expiry: '有效期', unknown: '未提供',
    global: '全局', task: '任务', noExpiry: '无到期时间', invalidExpiry: '到期时间无效',
    proposed: '待确认', approved: '已批准（尚未生效）', active: '已生效', rejected: '已拒绝', revoked: '已撤销', expired: '已过期',
    read: '只读', reversible: '可撤销操作', irreversible: '不可逆操作', 'grants-capability': '授予能力',
  },
  en: {
    status: 'Status', risk: 'Risk', scope: 'Scope', expiry: 'Expiry', unknown: 'Not provided',
    global: 'Global', task: 'Task', noExpiry: 'No expiry', invalidExpiry: 'Invalid expiry',
    proposed: 'Awaiting approval', approved: 'Approved (not active)', active: 'Active', rejected: 'Rejected', revoked: 'Revoked', expired: 'Expired',
    read: 'Read only', reversible: 'Reversible action', irreversible: 'Irreversible action', 'grants-capability': 'Grant capability',
  },
}

export function extensionDetails(entry: { status?: string; riskLevel?: string; scope?: { type: string; taskId?: string }; expiresAt?: string | null }, locale: 'zh' | 'en') {
  const messages = extensionMessages[locale]
  const label = (value?: string) => messages[value as keyof typeof messages] ?? messages.unknown
  const date = entry.expiresAt ? new Date(entry.expiresAt) : null
  return [
    [messages.status, label(entry.status)],
    [messages.risk, label(entry.riskLevel)],
    [messages.scope, entry.scope?.type === 'global' ? messages.global : entry.scope?.type === 'task'
      ? `${messages.task} · ${entry.scope.taskId || messages.unknown}` : messages.unknown],
    [messages.expiry, entry.expiresAt === null ? messages.noExpiry : !date ? messages.unknown : Number.isNaN(date.getTime())
      ? messages.invalidExpiry : date.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour12: false, timeZoneName: 'short' })],
  ]
}
