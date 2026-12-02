import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildArtifactCard,
  createCardStore,
  degradeCardToText,
  normalizeCardRecord,
} from 'whale-girl-bot/protocol/cards'
import { createGateway } from 'whale-girl-bot/gateway'
import { channelToolSpecs } from 'whale-girl-bot/gateway/channel-tools'

test('CardStore persists across restarts, updates in-place, and enforces 5-state-machine idempotency', () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-cards-'))
  const file = join(dir, 'cards.jsonl')
  try {
    const store1 = createCardStore(file)
    const created = store1.create({
      title: '每日快讯订阅设置',
      summary: '选择推送时间与关注的领域',
      inputs: [
        {
          name: 'time',
          label: '推送时间',
          kind: 'single_select',
          options: [
            { value: '17:00', label: '每天 17:00' },
            { value: '09:00', label: '每天 09:00' },
          ],
        },
      ],
      actions: [{ id: 'confirm', label: '确认订阅', style: 'primary', kind: 'submit' }],
    })
    assert.equal(created.status, 'pending')

    // In-place update preserves card_id & created_at.
    const updated = store1.update(created.card_id, {
      summary: '选择推送时间与领域（更新版）',
    })
    assert.equal(updated.card_id, created.card_id)
    assert.equal(updated.created_at, created.created_at)

    // First resolve succeeds and folds summary; second resolve is rejected idempotently.
    const r1 = store1.resolve(created.card_id, {
      actionId: 'confirm',
      label: '确认订阅',
      values: { time: '17:00' },
    })
    assert.equal(r1.ok, true)
    assert.equal(r1.card.status, 'resolved')
    assert.match(r1.card.resolved_summary, /确认订阅/)
    assert.match(r1.card.resolved_summary, /17:00/)

    const r2 = store1.resolve(created.card_id, { actionId: 'confirm', label: '重复点击' })
    assert.equal(r2.ok, false)
    assert.equal(r2.alreadySettled, true)

    // Reload from disk restores the exact settled snapshot.
    const store2 = createCardStore(file)
    const reloaded = store2.get(created.card_id)
    assert.equal(reloaded?.status, 'resolved')
    assert.equal(reloaded?.resolved_summary, r1.card.resolved_summary)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildArtifactCard & degradeCardToText enforce title/summary fallback and omit app:// nav on plain text', () => {
  const art = buildArtifactCard({
    artifactId: 'abc123',
    title: 'AI 行业快讯 · 2026-12-02',
    summary: '9 条要闻：DeepSeek 开源昇腾推理等',
    path: '/tmp/ai-brief.md',
    goalTitle: 'AI 行业快讯',
  })
  assert.equal(art.card_id, 'art_abc123')
  assert.equal(art.status, 'active')
  assert.equal(art.actions?.[0]?.kind, 'open')
  assert.equal(art.actions?.[0]?.label, '阅读全文')

  const mixed = normalizeCardRecord({
    title: '调研进展',
    summary: '正在整理 3 篇核心论文',
    steps: [
      { label: '检索近 24h 论文', state: 'done' },
      { label: '汇总对比表', state: 'running' },
    ],
    actions: [
      { id: 'open_settings', label: '打开设置', kind: 'open', target: 'app://settings/model' },
      { id: 'stop', label: '提前结束', kind: 'submit' },
    ],
  })
  const plain = degradeCardToText(mixed)
  assert.match(plain, /【调研进展】/)
  assert.match(plain, /✓ 检索近 24h 论文/)
  assert.match(plain, /▸ 汇总对比表/)
  assert.match(plain, /提前结束/)
  assert.doesNotMatch(plain, /app:\/\//)
})

test('card_send, card_update & handleCardAction broadcast card_upsert SSE and degrade cleanly on weak channels', async () => {
  const delivered = []
  const upserts = []
  const gw = createGateway()
  gw.registerChannel({
    id: 'web',
    kind: 'web',
    deliver: async (env) => {
      delivered.push(env)
      return { delivered: true, externalId: env.id }
    },
  })
  gw.registerChannel({
    id: 'im:wechat',
    kind: 'im',
    capabilities: [],
    deliver: async (env) => {
      delivered.push(env)
      return { delivered: true, externalId: env.id }
    },
  })
  gw.subscribe((ev) => {
    if (ev.type === 'card_upsert') upserts.push(ev.card)
  })

  const tools = Object.fromEntries(channelToolSpecs(gw).map((t) => [t.name, t]))

  // 1. Send structured card to desktop (full fidelity).
  const sent = await tools.card_send.execute({
    title: '今日 AI 行业快讯',
    summary: '共 2 条精选要闻',
    items: [
      { title: 'DeepSeek 开源推理优化', subtitle: '吞吐提升 2.1x', url: 'https://example.com/1' },
      { title: 'AI Benchmark 普查', subtitle: '覆盖 33,735 条记录' },
    ],
    actions: [{ id: 'subscribe', label: '每天 17:00 推送', style: 'primary', kind: 'submit' }],
  })
  assert.equal(sent.delivered, true)
  assert.equal(sent.channel_id, 'desktop')
  assert.equal(sent.degraded, undefined)
  assert.equal(delivered.at(-1)?.card?.card_id, sent.card_id)

  // 2. Update card in-place via card_update -> broadcasts card_upsert without re-sending outbound message.
  const beforeDelivered = delivered.length
  const updated = await tools.card_update.execute({
    card_id: sent.card_id,
    summary: '共 3 条精选要闻（已补充）',
  })
  assert.equal(updated.ok, true)
  assert.equal(delivered.length, beforeDelivered)
  assert.equal(upserts.at(-1)?.summary, '共 3 条精选要闻（已补充）')

  // 3. User submits action -> settles card and broadcasts settled card_upsert.
  const acted = await gw.handleCardAction({
    card_id: sent.card_id,
    action_id: 'subscribe',
    label: '每天 17:00 推送',
  })
  assert.equal(acted.ok, true)
  assert.equal(acted.card.status, 'resolved')
  assert.equal(upserts.at(-1)?.status, 'resolved')

  // 4. Send card to plain-text channel -> degrades cleanly with degraded: true.
  const weak = await tools.card_send.execute({
    channel: 'im:wechat',
    title: '方案选择',
    summary: '请选择默认输出格式',
    actions: [{ id: 'a', label: '精简版', kind: 'submit' }],
  })
  assert.equal(weak.delivered, true)
  assert.equal(weak.degraded, true)
  assert.match(delivered.at(-1)?.blocks?.[0]?.text || '', /【方案选择】/)
})
