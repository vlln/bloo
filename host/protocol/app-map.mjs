// Single source of truth for Bloo (蓝莓鲸) UI views and `whale://settings/...` deep links.
// Consumed by:
// - App frontend (App.tsx, SettingsView.tsx) for deep-link routing and highlight pulses
// - Host `plugins/manifest` for `ui` & `settings` self-inspection
// - `scripts/gen-self-docs.mjs` and `scripts/check-arch.mjs` for doc projection & contract guardrails

export const APP_VIEWS = Object.freeze([
  Object.freeze({
    id: 'chat',
    label: '对话',
    uri: 'whale://chat',
    shortcut: '⌘1',
    doc: '与蓝莓鲸的连续主对话流，支持 @ 引用、/ 命令、富交互卡片与产物交付。',
  }),
  Object.freeze({
    id: 'feed',
    label: '动态',
    uri: 'whale://feed',
    shortcut: '⌘2',
    doc: '朋友圈式异步动态流（含她的随笔、做梦反思与按时间排列的后台活动时间线）。',
  }),
  Object.freeze({
    id: 'goals',
    label: '事项',
    uri: 'whale://matter',
    shortcut: '⌘3',
    doc: '长期事项、项目与归属定时任务管理（今日、计划、随时、项目与周期安排）。',
  }),
  Object.freeze({
    id: 'files',
    label: '资料',
    uri: 'whale://files',
    shortcut: '⌘4',
    doc: '交付产物与对话附件的统一资料库，支持类型筛选与预览。',
  }),
  Object.freeze({
    id: 'notes',
    label: '笔记',
    uri: 'whale://notes',
    shortcut: '⌘5',
    optional: true,
    doc: '外部本地笔记库（如 Obsidian Vault）的只读浏览视图；仅在挂载外部笔记库后显示。',
  }),
  Object.freeze({
    id: 'memory',
    label: '记忆',
    uri: 'whale://memory',
    shortcut: '⌘6',
    doc: '统一管理知识（专题与技能）、日志（每日笔记与梦境）与人格（关于你、她自己与三观）。',
  }),
  Object.freeze({
    id: 'agents',
    label: '后台',
    uri: 'whale://agent/head',
    shortcut: '⌘7',
    doc: '查看主助手、系统 Agent（记忆整理/做梦反思/持续学习）与后台执行器状态及唤醒开关。',
  }),
  Object.freeze({
    id: 'settings',
    label: '设置',
    uri: 'whale://settings',
    shortcut: '⌘,',
    doc: '外观主题、消息通道（桌宠/飞书/Webhook）、外部笔记库、MCP 与模型接入配置。',
  }),
])

export const SETTINGS_MAP = Object.freeze([
  Object.freeze({
    id: 'appearance',
    uri: 'whale://settings/appearance',
    category: 'appearance',
    subView: 'root',
    label: '外观',
    doc: '切换浅色/深色/跟随系统、主题色板与勿扰模式。',
  }),
  Object.freeze({
    id: 'channels',
    uri: 'whale://settings/channels',
    category: 'channels',
    subView: 'root',
    label: '通道',
    doc: '管理桌面桌宠与外部消息渠道（飞书、自定义 Webhook）的连接状态。',
  }),
  Object.freeze({
    id: 'channels/pet',
    uri: 'whale://settings/channels/pet',
    category: 'channels',
    subView: 'pet',
    label: '桌宠',
    doc: '控制 3D 蓝莓鲸桌面桌宠的显示隐藏与视线跟随开关。',
  }),
  Object.freeze({
    id: 'channels/feishu',
    uri: 'whale://settings/channels/feishu',
    category: 'channels',
    subView: 'feishu',
    label: '飞书',
    doc: '扫码一键创建/授权飞书机器人，或手动填写 App ID 与 App Secret 连接飞书私聊。',
  }),
  Object.freeze({
    id: 'capabilities',
    uri: 'whale://settings/capabilities',
    category: 'capabilities',
    subView: 'root',
    label: '能力与安全',
    doc: '管理外部笔记库挂载、MCP 服务器接入、模型接入与 DSH 后台控制台入口。',
  }),
  Object.freeze({
    id: 'capabilities/vault',
    uri: 'whale://settings/capabilities/vault',
    category: 'capabilities',
    subView: 'root',
    highlightItem: 'vault',
    label: '外部笔记库',
    doc: '选择本地笔记库根目录及允许她写入的子文件夹（默认只读）。',
  }),
  Object.freeze({
    id: 'capabilities/mcp',
    uri: 'whale://settings/capabilities/mcp',
    category: 'capabilities',
    subView: 'root',
    highlightItem: 'mcp',
    label: 'MCP 服务器',
    doc: '查看、审批、启停、探活或添加外部 MCP 工具服务器。',
  }),
  Object.freeze({
    id: 'model',
    uri: 'whale://settings/model',
    category: 'capabilities',
    subView: 'model-auth',
    label: '模型接入',
    doc: '登录 DeepSeek 账号或配置自定义 API Base URL、API Key 与默认模型。',
  }),
])

export const VALID_APP_URIS = Object.freeze(new Set([
  ...APP_VIEWS.map((v) => v.uri),
  ...SETTINGS_MAP.map((s) => s.uri),
  'whale://agent',
  'whale://worker',
  'whale://skill',
]))

/**
 * Resolve a parsed `whale://settings[/<id>[/<sub...>]]` address to SettingsView routing state.
 */
export function resolveSettingsTarget(address) {
  if (!address || address.kind !== 'settings') {
    return { category: 'appearance', subView: 'root', highlightItem: null }
  }
  const segments = [address.id, ...(Array.isArray(address.path) ? address.path : [])].filter(Boolean)
  const key = segments.join('/').toLowerCase()
  if (!key) return { category: 'appearance', subView: 'root', highlightItem: null }

  const exact = SETTINGS_MAP.find((entry) => entry.id === key)
  if (exact) {
    return {
      category: exact.category,
      subView: exact.subView,
      highlightItem: exact.highlightItem ?? null,
    }
  }
  // Friendly aliases: `whale://settings/feishu` or `whale://settings/pet` or `whale://settings/mcp`
  const byLeaf = SETTINGS_MAP.find((entry) => entry.id.split('/').pop() === key)
  if (byLeaf) {
    return {
      category: byLeaf.category,
      subView: byLeaf.subView,
      highlightItem: byLeaf.highlightItem ?? null,
    }
  }
  // Fallback to category prefix if first segment matches
  const first = segments[0]?.toLowerCase()
  if (first === 'appearance' || first === 'channels' || first === 'capabilities') {
    return { category: first, subView: 'root', highlightItem: null }
  }
  return { category: 'appearance', subView: 'root', highlightItem: null }
}
