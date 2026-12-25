// Static descriptors + runtime state binders for host/gateway-owned domains
// (`channels`, `pet`, `stickers`, `agents`, `skills`).
// Exported statically so `scripts/gen-self-docs.mjs` and `scripts/check-arch.mjs`
// can project docs and verify contracts without booting a live host.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listInstalledSkills } from '../../lib/work-http.mjs'
import { DESKTOP_PET_BODY_CAPABILITIES } from '../../protocol/body-surface.mjs'
import { defineDescriptor } from '../../protocol/manifest.mjs'
import { readEndpoint } from '../../protocol/runtime-endpoints.mjs'
import { resolveWhaleHome, resolveWhaleRuntime } from '../../protocol/whale-home.mjs'
import { manifestDescriptor as workersDescriptor } from '../worker/agent.mjs'

export const RUNTIME_DESCRIPTORS = Object.freeze({
  channels: defineDescriptor({
    id: 'channels',
    category: 'surface',
    order: 30,
    uri: 'whale://settings/channels',
    summary: '桌面、桌宠、飞书与自定义 Webhook 通道状态及排障',
    tools: ['channel_list', 'channel_send', 'channel_action', 'card_send', 'card_update'],
    doc: [
      '全部外部与桌面通道统一由 Gateway 路由到同一个 HEAD：',
      '- desktop：主对话窗口（你直接输出的文字默认落在这里）。',
      '- pet：3D 蓝莓鲸桌宠（用 channel_send(channel="pet") 冒气泡，用 channel_action(channel="pet", action="cue") 做动作）。',
      '- feishu：飞书私聊（在 [设置 → 通道 → 飞书](whale://settings/channels/feishu) 扫码授权或填写凭证，授权完成即可直接双向私聊）。',
      '- webhook：自定义外部 Webhook 通道（在 [设置 → 通道](whale://settings/channels) 配置与审批）。',
      '- `~/.whale/channels/<id>.json` schema：`{ id, adapter: "webhook" | "feishu", name, config: { preset?: "bark" | "ntfy" | "generic", url }, secretRefs?: { [field]: "ENV_OR_SECRET_NAME" } }`。',
      '若某个通道离线，可引导用户点击对应的 `[名称](whale://settings/channels/...)` Markdown 链接查看或重连。',
    ].join('\n'),
  }),
  pet: defineDescriptor({
    id: 'pet',
    category: 'surface',
    order: 40,
    uri: 'whale://settings/channels/pet',
    summary: '3D 蓝莓鲸桌宠动作、表情、走位与气泡能力',
    tools: ['channel_send', 'channel_action'],
    doc: [
      '桌面 3D 蓝莓鲸桌宠使用统一 Body Surface 协议：',
      `- 支持的动作 cue（channel_action(channel="pet", action="cue")）：${DESKTOP_PET_BODY_CAPABILITIES.supportedCues.map((c) => c.name).join('、')}。`,
      `- 支持的情绪 mood：${DESKTOP_PET_BODY_CAPABILITIES.supportedMoods.join('、')}。`,
      '- 调用 point_at(x, y) 指向屏幕位置时，先通过 self_inspect("pet") 读取 state.geometry（displayPx / workAreaPx / petFootPx，单位为物理像素）再计算坐标。',
      '- 桌宠显隐与视线跟随开关在 [设置 → 通道 → 桌宠](whale://settings/channels/pet)。',
    ].join('\n'),
  }),
  stickers: defineDescriptor({
    id: 'stickers',
    category: 'surface',
    order: 50,
    summary: '实时可用表情贴纸目录与唯一合法插入语法',
    doc: [
      '在回复中使用 ![简短描述](whale://sticker/<id>) 插入贴纸（id 取自 state.stickers），桌面、飞书与网页都会渲染为真实图片。',
      '用户可在 ~/.whale/stickers/ 放入自定义图片热覆盖或扩展贴纸，实时生效。',
    ].join('\n'),
  }),
  agents: defineDescriptor({
    id: 'agents',
    category: 'runtime',
    order: 20,
    uri: 'whale://agent/head',
    summary: '后台 Agent（主助手、系统 Agent、Worker Agent）与唤醒开关',
    doc: [
      '一级导航 [后台](whale://agent/head) 按 Agent 维度展示主助手、记忆整理、做梦反思、持续学习与异步 Worker Agent。',
      '用户可在对应 Agent 详情页开关心跳、记忆整理、做梦反思等例行唤醒，或停止正在运行的 Worker Agent。',
    ].join('\n'),
  }),
  skills: defineDescriptor({
    id: 'skills',
    category: 'extensions',
    order: 10,
    uri: 'whale://memory',
    summary: '已加载的可复用办事技能（SKILL.md）清单',
    doc: [
      '技能位于工作区或内置 skills/ 目录，以 SKILL.md 的 name 与 description 描述适用场景与流程。',
      '用户可在 [记忆 → 知识](whale://memory) 浏览已加载技能；新增或修改技能须经持续学习草稿审批卡确认。',
    ].join('\n'),
  }),
})

export function registerRuntimeDescriptors(manifest, providers = {}) {
  const disposers = []
  const bind = (desc, stateFn) => {
    disposers.push(manifest.register({ ...desc, ...(typeof stateFn === 'function' ? { state: stateFn } : {}) }))
  }
  bind(RUNTIME_DESCRIPTORS.channels, providers.channelsState)
  bind(RUNTIME_DESCRIPTORS.pet, providers.petState)
  bind(RUNTIME_DESCRIPTORS.stickers, providers.stickersState)
  bind(RUNTIME_DESCRIPTORS.agents, providers.agentsState)
  bind(RUNTIME_DESCRIPTORS.skills, providers.skillsState)
  bind(workersDescriptor, providers.workersState)
  return () => {
    for (const fn of disposers) fn()
  }
}

async function fetchGatewayStatusJson(dir) {
  const gw = readEndpoint(resolveWhaleRuntime(), 'gateway') || readEndpoint(dir, 'gateway')
  if (!gw?.origin) return null
  try {
    const res = await fetch(`${gw.origin}/gateway/status`, {
      headers: gw.secret ? { authorization: `Bearer ${gw.secret}` } : {},
      signal: AbortSignal.timeout(1_200),
    })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

/**
 * Bind live runtime state providers from `life.mjs` onto `ctx.manifest`
 * with zero business logic added to `life.mjs`.
 */
export function bindLifeManifest(manifest, { dir, workspace, getRoutines, getLocalWorkers, getSkills } = {}) {
  return registerRuntimeDescriptors(manifest, {
    channelsState: async () => {
      const status = await fetchGatewayStatusJson(dir)
      if (!status) return { gatewayOnline: false }
      return {
        gatewayOnline: true,
        channels: (status.channels || []).map((c) => ({
          id: c.id,
          status: c.status,
          ...(c.rawId ? { rawId: c.rawId } : {}),
        })),
      }
    },
    petState: async () => {
      const status = await fetchGatewayStatusJson(dir)
      const petCh = (status?.channels || []).find((c) => c.id === 'pet' || c.rawId === 'desktop:pet')
      return {
        online: petCh?.status === 'online',
        ...(status?.petGeometry ? { geometry: status.petGeometry } : {}),
        supportedCues: DESKTOP_PET_BODY_CAPABILITIES.supportedCues.map((c) => c.name),
        supportedMoods: DESKTOP_PET_BODY_CAPABILITIES.supportedMoods,
      }
    },
    stickersState: () => {
      const file = join(workspace || join(dir, 'workspace'), 'stickers.catalog.json')
      if (!existsSync(file)) return { syntax: '![alt](whale://sticker/<id>)', stickers: [] }
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'))
        const list = Array.isArray(parsed?.stickers) ? parsed.stickers : Array.isArray(parsed) ? parsed : []
        return {
          syntax: '![alt](whale://sticker/<id>)',
          stickers: list.map((s) => ({
            id: s.id,
            name: s.name || s.id,
            ...(Array.isArray(s.keywords) ? { keywords: s.keywords } : {}),
          })),
        }
      } catch {
        return { syntax: '![alt](whale://sticker/<id>)', stickers: [] }
      }
    },
    agentsState: () => {
      const routines = getRoutines?.()?.list?.() ?? []
      return {
        routines: routines.map((r) => ({
          key: r.key,
          title: r.title,
          enabled: r.enabled !== false,
          agentId: r.agent?.id || 'system',
        })),
      }
    },
    skillsState: () => {
      const live = getSkills?.()
      const skills = Array.isArray(live) && live.length > 0
        ? live
        : listInstalledSkills(join(resolveWhaleHome(), 'skills'))
      return {
        count: skills.length,
        skills: skills.map((s) => ({
          id: s.id || s.name,
          name: s.name,
          description: s.description || '',
        })),
      }
    },
    workersState: () => {
      const workers = getLocalWorkers?.()?.list?.() ?? []
      return {
        running: workers.filter((w) => w.status === 'running').length,
        recentCount: workers.length,
      }
    },
  })
}
