// Standalone Cordis plugin: `ctx.manifest` (System Manifest Reflection Spine).
// Domain plugins register co-located static `__doc__` + optional live `state()` here.
// Consumers (Agent `self_inspect`, `scripts/gen-self-docs.mjs`, diagnostics) read through
// `list()`, `get(id)`, and `inspect(topic)` with zero coupling between providers and consumers.
import { APP_VIEWS, SETTINGS_MAP } from '../../protocol/app-map.mjs'
import { assertSafeState, defineDescriptor, MANIFEST_CATEGORIES } from '../../protocol/manifest.mjs'

export const name = 'whale-manifest'
export const STATE_TIMEOUT_MS = 1_500

export const BUILTIN_DESCRIPTORS = Object.freeze([
  defineDescriptor({
    id: 'ui',
    category: 'surface',
    order: 10,
    uri: 'whale://chat',
    summary: '应用一级导航、快捷键与合法 whale:// 深链规范',
    doc: [
      '桌面主窗口采用左中右三栏：左侧 L1 导航（窄窗 <680px 自动收起为左侧抽屉），中间主内容区，对话页右侧为助手信息栏（<960px 自动退化为右侧抽屉）。',
      '在回复中指向应用内页面或对象时必须写成 Markdown 链接 [中文名](whale://...)（禁止裸写 whale://...），桌面端点击可一步直达，外部渠道自动降级保留中文名；指向具体文件时使用本地文件路径。',
      '可用一级视图：' + APP_VIEWS.map((v) => `[${v.label}](${v.uri})（${v.shortcut}）`).join('、') + '。',
    ].join('\n'),
  }),
  defineDescriptor({
    id: 'settings',
    category: 'surface',
    order: 20,
    uri: 'whale://settings',
    summary: '设置页全部分区、子页深链与配置引导',
    doc: [
      '设置页分为「外观」「通道」「能力与安全」三大分类，支持通过 Markdown 深链一步直达并高亮对应项：',
      ...SETTINGS_MAP.map((s) => `- [${s.label}](${s.uri})：${s.doc}`),
      '遇到飞书连接、模型接入、外部笔记库或 MCP 配置问题时，直接给出对应 `[名称](whale://settings/...)` Markdown 链接引导用户打开，不要裸输出地址，也不要编造不存在的菜单名称。',
    ].join('\n'),
  }),
  defineDescriptor({
    id: 'architecture',
    category: 'runtime',
    order: 10,
    uri: 'whale://agent/head',
    summary: 'HyperAgent 全局运行架构与各模块职责关系',
    doc: [
      '蓝莓鲸（Bloo）采用「唯一主助手 HEAD + 正交后台域」架构：',
      '- 前台出口：桌面主窗口、3D 蓝莓鲸桌宠、飞书私聊与动态（feed）全部连通到同一个 HEAD，共享同一份记忆与工作认知。',
      '- 事实与反思物理隔离：memory（MEMORY.md + notes/ + topics/）只记录无推测事实；dream（self/SELF.md + self/dreams/）负责 2 阶异步反思推断，绝不污染事实层。',
      '- 工作推进：跨轮长期事务归入 matters（事项 + 归属定时）；耗时/编码/深度调研派给异步 workers（执行器），完成后自动唤醒 HEAD 汇报。',
      '- 自扩展边界：技能（SKILL.md）与 MCP/Webhook 扩展需经用户审批生效；凭据与代码边界由用户掌控。',
    ].join('\n'),
  }),
])

function withTimeout(promise, ms) {
  let timer
  return Promise.race([
    Promise.resolve().then(() => promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`state() timed out after ${ms}ms`)), ms)
      timer.unref?.()
    }),
  ]).finally(() => clearTimeout(timer))
}

export function createManifestRegistry({ stateTimeoutMs = STATE_TIMEOUT_MS } = {}) {
  const entries = new Map() // id -> descriptor

  function register(spec) {
    const desc = defineDescriptor(spec)
    entries.set(desc.id, desc)
    return () => {
      if (entries.get(desc.id) === desc) entries.delete(desc.id)
    }
  }

  function list() {
    const catOrder = new Map(MANIFEST_CATEGORIES.map((c, i) => [c, i]))
    return [...entries.values()]
      .sort((a, b) =>
        (catOrder.get(a.category) ?? 99) - (catOrder.get(b.category) ?? 99)
        || a.order - b.order
        || a.id.localeCompare(b.id),
      )
      .map(({ id, category, summary, uri }) => ({
        id,
        category,
        summary,
        ...(uri ? { uri } : {}),
      }))
  }

  function resolveId(raw) {
    const needle = String(raw ?? '').trim().toLowerCase()
    if (!needle) return null
    if (entries.has(needle)) return needle
    const keys = [...entries.keys()]
    const prefix = keys.filter((k) => k.startsWith(needle))
    if (prefix.length === 1) return prefix[0]
    const sub = keys.filter((k) => k.includes(needle))
    if (sub.length === 1) return sub[0]
    return null
  }

  function get(id) {
    const resolved = resolveId(id)
    return resolved ? entries.get(resolved) : null
  }

  async function inspect(topic) {
    if (topic === undefined || topic === null || String(topic).trim() === '') {
      return { ok: true, mode: 'index', topics: list() }
    }
    const desc = get(topic)
    if (!desc) {
      return {
        ok: false,
        error: 'unknown_topic',
        requested: String(topic),
        available: list().map((t) => t.id),
      }
    }
    let state
    if (typeof desc.state === 'function') {
      try {
        const raw = await withTimeout(desc.state(), stateTimeoutMs)
        state = assertSafeState(desc.id, raw)
      } catch (err) {
        state = { available: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    return {
      ok: true,
      mode: 'detail',
      id: desc.id,
      category: desc.category,
      summary: desc.summary,
      ...(desc.uri ? { uri: desc.uri } : {}),
      doc: desc.doc,
      ...(state !== undefined ? { state } : {}),
    }
  }

  for (const desc of BUILTIN_DESCRIPTORS) {
    entries.set(desc.id, desc)
  }

  return {
    register,
    list,
    get,
    inspect,
    listIds: () => [...entries.keys()],
    snapshotStatic: () => [...entries.values()].map(({ state: _s, ...rest }) => rest),
  }
}

export function apply(ctx) {
  const registry = createManifestRegistry()
  if (typeof ctx.provide === 'function') ctx.provide('manifest', registry)
  else ctx.manifest = registry
  return registry
}
