export const activityMessages = {
  zh: {
    open: '查看执行活动', close: '收起活动', live: '实时活动', stopped: '执行已停止 · 保留的产出',
    stale: '连接异常 · 保留上次数据', loading: '正在读取活动…', unavailable: '活动暂时无法读取，请检查连接或访问密钥。',
    awaiting: '等待第一条执行活动。', unsupported: '此驱动不提供实时活动；完成后的产出仍会保留。',
    empty: '此执行尚未留下活动或产出，可能在开始工作前已停止。', artifacts: '产出 / 执行检查结果',
    history: '最近活动', imageUnavailable: '图片不可用（未保存在此宿主的任务工作区，或格式不支持）', run: '执行',
    step: '步骤', tool_call: '工具调用', tool_result: '工具结果', stdout: '终端输出', assistant: '助手消息', status: '状态',
    started: '已开始', completed: '已完成', success: '成功', error: '失败', cancelled: '已取消', aborted: '已终止',
    interrupted: '已中断', 'interrupted-unclosed': '中断且尚未结束', blocked: '等待处理', timeout: '超时',
    'max-tokens': '达到输出上限', unknown: '未知状态', stream_unavailable: '活动连接不可用', MISSING_CREDENTIAL: '缺少凭据',
    patch: '代码变更', test: '测试', recording: '检查记录', files: '文件', added: '新增', removed: '删除',
    passed: '通过', failed: '失败', skipped: '跳过', screenshot: '截图',
    httpsRequired: '必须使用安全连接', keyRequired: '需要访问密钥',
  },
  en: {
    open: 'View Worker activity', close: 'Close activity', live: 'Live activity', stopped: 'Stopped · retained output',
    stale: 'Connection issue · showing last data', loading: 'Loading activity…', unavailable: 'Activity unavailable. Check the connection or access key.',
    awaiting: 'Waiting for the first Worker activity.', unsupported: 'This driver has no live stream; completed output is still retained.',
    empty: 'No activity or output was retained. This run may have stopped before starting work.', artifacts: 'Artifacts / Worker-reported checks',
    history: 'Recent activity', imageUnavailable: 'Image unavailable (not in this host’s task workspace, or unsupported format)', run: 'Run',
    step: 'Step', tool_call: 'Tool call', tool_result: 'Tool result', stdout: 'Terminal output', assistant: 'Assistant', status: 'Status',
    started: 'Started', completed: 'Completed', success: 'Success', error: 'Failed', cancelled: 'Cancelled', aborted: 'Aborted',
    interrupted: 'Interrupted', 'interrupted-unclosed': 'Interrupted without completion', blocked: 'Blocked', timeout: 'Timed out',
    'max-tokens': 'Output limit reached', unknown: 'Unknown status', stream_unavailable: 'Activity stream unavailable', MISSING_CREDENTIAL: 'Missing credentials',
    patch: 'Code changes', test: 'Tests', recording: 'Check recording', files: 'Files', added: 'Added', removed: 'Removed',
    passed: 'Passed', failed: 'Failed', skipped: 'Skipped', screenshot: 'Screenshot',
    httpsRequired: 'HTTPS required', keyRequired: 'Access key required',
  },
}

export function activityLocale(language = typeof document === 'undefined' ? 'zh' : document.documentElement.lang): 'zh' | 'en' {
  return language.toLowerCase().startsWith('en') ? 'en' : 'zh'
}

export function activityLabel(value: string, locale: 'zh' | 'en') {
  const key = value.replace(/^worker\//, '') as keyof typeof activityMessages.zh
  return activityMessages[locale][key] ?? activityMessages[locale].unknown
}

export function activityEventText(kind: string, text: string, locale: 'zh' | 'en') {
  if (kind === 'status' && text.replace(/^worker\//, '') in activityMessages.zh) return activityLabel(text, locale)
  const step = kind === 'step' && /^Step (\d+)$/.exec(text)
  return step ? `${activityMessages[locale].step} ${step[1]}` : text
}
