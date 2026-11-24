import { usageLocale, type UsageLocale } from './usage-list-text'

export type SettingsLocale = UsageLocale
export const settingsLocale = usageLocale

interface SectionWords {
  imChannels: string
  surfaces: string
  workersAndHosts: string
  automations: string
  skillsAndExtensions: string
  confirmations: string
  memory: string
  appearance: string
  limits: string
  statistics: string
  secrets: string
}

export interface SettingsMessages {
  view: Record<'channels' | 'capabilities' | 'internal', string>
  section: SectionWords
  surface: { current: string; online: string; idle: string; offline: string; empty: string }
  worker: { default: string; busy: string; idle: string; offline: string; disabled: string }
  connections: {
    readOnly: string
    drivers: string
    workers: string
    grants: string
    empty: string
    kind: { trigger: string; schedule: string; event: string; skill: string; mcp: string }
    disabled: string
  }
  pairing: {
    detail: string
    placeholder: string
    submit: string
    submitting: string
    ok: string
    failed: (message: string) => string
    hosts: string
    none: string
  }
  usage: { triggered: string; onDemand: string }
  confirmation: {
    hint: string
    none: string
    always: string
    skip: string
    switchLabel: (label: string) => string
    labels: Record<'work_stop' | 'send_message' | 'promise.withdraw' | 'remember.revoke', string>
    hints: Record<'work_stop' | 'send_message' | 'promise.withdraw' | 'remember.revoke', string>
  }
  accessKey: {
    title: string
    saved: string
    unsaved: string
    replace: string
    save: string
    remove: string
    feishuNote: string
  }
  limits: {
    none: string
    maxConcurrent: string
    dispatchTimeout: string
    note: string
    tasks: (n: number) => string
    ms: (n: number) => string
  }
  memory: { facts: string; dreams: string; noDreams: string }
  appearance: { darkMode: string; palette: string }
  switcher: string
}

export const settingsMessages: Record<SettingsLocale, SettingsMessages> = {
  zh: {
    view: {
      channels: '通道',
      capabilities: '能力',
      internal: '内部',
    } as Record<'channels' | 'capabilities' | 'internal', string>,
    section: {
      imChannels: 'IM 渠道',
      surfaces: '表达表面',
      workersAndHosts: 'Worker 与宿主',
      automations: '自动化与触发器',
      skillsAndExtensions: '技能与扩展',
      confirmations: '操作确认',
      memory: '记忆',
      appearance: '外观',
      limits: '用量限制',
      statistics: '统计',
      secrets: '访问密钥',
    },
    surface: {
      current: '当前',
      online: '在线',
      idle: '空闲',
      offline: '离线',
      empty: '暂无其他表达表面',
    },
    worker: {
      default: '默认',
      busy: '工作中',
      idle: '空闲',
      offline: '离线',
      disabled: '停用',
    },
    connections: {
      readOnly: '这些连接由宿主管理，这里只读。新的授权请求会以确认卡片出现在对话里，在那里确认或拒绝。',
      drivers: '已注册 Worker 驱动',
      workers: 'Worker',
      grants: '能力与授权',
      empty: '暂无已配置的连接',
      kind: {
        trigger: '触发器',
        schedule: '定时',
        event: '事件',
        skill: '技能',
        mcp: 'MCP',
      },
      disabled: '停用',
    },
    pairing: {
      detail: '把一个 dsh 宿主接进她的工作面板：粘贴它的地址，配对后会出现在下面。',
      placeholder: 'dsh 宿主地址，如 http://127.0.0.1:3080',
      submit: '配对',
      submitting: '正在配对…',
      ok: '已配对',
      failed: (message: string) => `配对失败：${message}`,
      hosts: '已配对宿主',
      none: '还没有已配对的宿主',
    },
    usage: {
      triggered: '定时/事件触发',
      onDemand: '对话中生效',
    },
    confirmation: {
      hint: '打开开关的操作以后会直接执行，不再出确认卡。能力授权始终需要在对话里确认，不能在这里关闭。',
      none: '宿主没有提供确认设置',
      always: '每次都确认',
      skip: '以后不用确认',
      switchLabel: (label: string) => `${label}：以后不用确认`,
      labels: {
        work_stop: '停止 Worker 执行',
        send_message: '发送外部消息',
        'promise.withdraw': '撤回承诺',
        'remember.revoke': '撤回用户提供的记忆',
      },
      hints: {
        work_stop: '终止正在执行任务的 Worker',
        send_message: '向钉钉等外部渠道发出消息',
        'promise.withdraw': '撤回已经对你做出的交付承诺',
        'remember.revoke': '撤回你亲口确认过的记忆',
      },
    },
    accessKey: {
      title: '工作面板访问密钥',
      saved: '本标签页已保存，不回显',
      unsaved: '本标签页未保存密钥',
      replace: '更换',
      save: '保存',
      remove: '移除此标签页的密钥',
      feishuNote: '飞书应用凭证仍在「通道 → 渠道」管理，不会显示在这里。',
    },
    limits: {
      none: '宿主没有提供派发限制',
      maxConcurrent: '未完成工单派发上限',
      dispatchTimeout: '单次远端操作超时',
      note: '超出并发上限的工单排队。限制由宿主配置；目前没有自动 token 或费用预算。',
      tasks: (n: number) => `${n} 个`,
      ms: (n: number) => `${n.toLocaleString()} ms`,
    },
    memory: {
      facts: '事实',
      dreams: '夜间整理',
      noDreams: '暂无夜间整理摘要',
    },
    appearance: {
      darkMode: '深色外观',
      palette: '主题配色',
    },
    switcher: '设置视图',
  },
  en: {
    view: {
      channels: 'Channels',
      capabilities: 'Capabilities',
      internal: 'Internal',
    } as Record<'channels' | 'capabilities' | 'internal', string>,
    section: {
      imChannels: 'IM channels',
      surfaces: 'Surfaces',
      workersAndHosts: 'Workers & hosts',
      automations: 'Automations & triggers',
      skillsAndExtensions: 'Skills & extensions',
      confirmations: 'Confirmations',
      memory: 'Memory',
      appearance: 'Appearance',
      limits: 'Limits',
      statistics: 'Statistics',
      secrets: 'Access key',
    },
    surface: {
      current: 'Current',
      online: 'Online',
      idle: 'Idle',
      offline: 'Offline',
      empty: 'No other surfaces',
    },
    worker: {
      default: 'Default',
      busy: 'Working',
      idle: 'Idle',
      offline: 'Offline',
      disabled: 'Disabled',
    },
    connections: {
      readOnly: 'These connections are managed by the host and read-only here. New grant requests arrive as confirmation cards in the conversation, where you approve or reject them.',
      drivers: 'Registered Worker drivers',
      workers: 'Workers',
      grants: 'Capabilities and grants',
      empty: 'No connections configured yet',
      kind: {
        trigger: 'Trigger',
        schedule: 'Scheduled',
        event: 'Event',
        skill: 'Skill',
        mcp: 'MCP',
      },
      disabled: 'Disabled',
    },
    pairing: {
      detail: 'Attach a dsh host to her work panel: paste its address and it will show up below once paired.',
      placeholder: 'dsh host URL, e.g. http://127.0.0.1:3080',
      submit: 'Pair',
      submitting: 'Pairing…',
      ok: 'Paired',
      failed: (message: string) => `Pairing failed: ${message}`,
      hosts: 'Paired hosts',
      none: 'No paired hosts yet',
    },
    usage: {
      triggered: 'Scheduled / event-triggered',
      onDemand: 'Takes effect in conversation',
    },
    confirmation: {
      hint: 'Switched-on operations run directly afterwards and no longer raise a confirmation card. Capability grants always need an in-conversation confirmation and cannot be turned off here.',
      none: 'The host does not expose confirmation settings',
      always: 'Confirm every time',
      skip: 'Skip future confirmations',
      switchLabel: (label: string) => `${label}: skip future confirmations`,
      labels: {
        work_stop: 'Stop a Worker run',
        send_message: 'Send an external message',
        'promise.withdraw': 'Withdraw a promise',
        'remember.revoke': 'Revoke a memory you gave her',
      },
      hints: {
        work_stop: 'Stops the Worker mid-task',
        send_message: 'Sends a message to an external channel such as DingTalk',
        'promise.withdraw': 'Withdraws a delivery promise she made to you',
        'remember.revoke': 'Revokes a memory you confirmed yourself',
      },
    },
    accessKey: {
      title: 'Work panel access key',
      saved: 'Saved for this tab; not echoed back',
      unsaved: 'No key saved for this tab',
      replace: 'Replace',
      save: 'Save',
      remove: 'Remove the key for this tab',
      feishuNote: 'Feishu app credentials are still managed under Channels → Channels and are never shown here.',
    },
    limits: {
      none: 'The host does not expose dispatch limits',
      maxConcurrent: 'Open task dispatch cap',
      dispatchTimeout: 'Remote operation timeout',
      note: 'Tasks beyond the concurrency cap wait in a queue. The limits come from the host; there is no automatic token or cost budget yet.',
      tasks: (n: number) => `${n}`,
      ms: (n: number) => `${n.toLocaleString()} ms`,
    },
    memory: {
      facts: 'Facts',
      dreams: 'Nightly tidy-up',
      noDreams: 'No nightly tidy-up summary yet',
    },
    appearance: {
      darkMode: 'Dark appearance',
      palette: 'Color theme',
    },
    switcher: 'Settings views',
  },
} as const
