import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildArtifactCard,
  buildObjectReceiptCard,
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

    // First resolve succeeds and folds summary using human-readable labels, omitting blanks & machine payloads.
    const r1 = store1.resolve(created.card_id, {
      actionId: 'confirm',
      label: '确认订阅',
      values: { time: '17:00', note: '', choice: 'wait' },
    })
    assert.equal(r1.ok, true)
    assert.equal(r1.card.status, 'resolved')
    assert.match(r1.card.resolved_summary, /确认订阅/)
    assert.match(r1.card.resolved_summary, /推送时间：每天 17:00/)
    assert.equal(r1.card.resolved_summary.includes('note'), false, 'empty fields are omitted from resolved_summary')
    assert.equal(r1.card.resolved_summary.includes('choice'), false, 'machine action payload keys never leak into resolved_summary')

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
  assert.equal(art.actions?.length, 1, 'artifact card keeps a single primary open action without redundant file-view button')
  assert.equal(art.actions?.[0]?.kind, 'open')
  assert.equal(art.actions?.[0]?.label, '阅读全文')
  const navCard = normalizeCardRecord({
    title: '目标更新',
    summary: '已更新目标状态',
    actions: [{ id: 'view', label: '查看', kind: 'open', target: 'whale://files/artifacts/abc123' }],
  })
  assert.equal(degradeCardToText(navCard).includes('whale://'), false, 'plain-text channels drop the in-app link')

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
  // 回归（2026-12-04）：模型给 html/html_path 却漏写 mode 时必须推断为 html，
  // 否则 html 被 structured 归一化静默丢弃，交互卡退化成空壳。
  const inferred = normalizeCardRecord({
    title: '泡泡场',
    summary: '交互演示',
    height: 380,
    html: '<!doctype html><html><body>hi</body></html>',
  })
  assert.equal(inferred.mode, 'html')
  assert.ok(inferred.html?.includes('<!doctype html>'), 'html payload survives normalization')
  assert.equal(inferred.height, 380)
  const inferredPath = normalizeCardRecord({
    title: '文件卡',
    summary: '来自文件',
    html_path: '/tmp/widget.html',
  })
  assert.equal(inferredPath.mode, 'html')
  // 显式 mode 仍然优先：显式 structured 不应被 html 字段翻案
  const explicit = normalizeCardRecord({
    title: '显式',
    summary: '显式 structured',
    mode: 'structured',
    html: '<p>ignored</p>',
  })
  assert.equal(explicit.mode, 'structured')
  assert.equal(explicit.html, undefined)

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

test('Rich Cards Phase 2: mode=html validates payload, loads html_path, merges state, and degrades on non-html channels', async () => {
  assert.throws(
    () => normalizeCardRecord({ title: 'Empty', summary: 'Missing html', mode: 'html' }),
    /html or html_path/i,
  )
  const clamped = normalizeCardRecord({
    title: 'Checklist',
    summary: 'Interactive checklist',
    mode: 'html',
    html: '<div>ok</div>',
    height: 9999,
    state: { checked: ['a'] },
  })
  assert.equal(clamped.height, 560)
  assert.deepEqual(clamped.state, { checked: ['a'] })

  const dir = mkdtempSync(join(tmpdir(), 'whale-html-card-'))
  try {
    const htmlFile = join(dir, 'widget.html')
    writeFileSync(htmlFile, '<div id="app">Widget Body</div>', 'utf8')
    const storePath = join(dir, 'cards.jsonl')
    const gw = createGateway({ cardStorePath: storePath })
    const delivered = []
    await gw.registerChannel({
      id: 'web',
      kind: 'local',
      getState: () => ({ status: 'online', focused: true }),
      deliver: async (env) => { delivered.push(env); return { delivered: true } },
    })
    await gw.registerChannel({
      id: 'im:feishu',
      kind: 'im',
      getState: () => ({ status: 'online' }),
      deliver: async (env) => { delivered.push(env); return { delivered: true } },
    })

    const tools = Object.fromEntries(channelToolSpecs(gw).map((t) => [t.name, t]))
    const res = await tools.card_send.execute({
      channel: 'desktop',
      mode: 'html',
      title: '对比表格',
      summary: '三款机型参数对比',
      html_path: htmlFile,
      height: 300,
      state: { selected: 'A' },
    })
    assert.equal(res.delivered, true)
    assert.equal(res.degraded, undefined)
    assert.equal(delivered.at(-1)?.card?.html, '<div id="app">Widget Body</div>')
    assert.equal(delivered.at(-1)?.card?.height, 300)

    // Incremental state persistence via updateCard merges with existing state and survives reload.
    const stateRes = await gw.updateCard({ card_id: res.card_id, patch: { state: { checked: true } } })
    assert.equal(stateRes.ok, true)
    assert.deepEqual(stateRes.card.state, { selected: 'A', checked: true })

    const reloaded = createCardStore(storePath)
    assert.deepEqual(reloaded.get(res.card_id)?.state, { selected: 'A', checked: true })

    // Channel without card:html degrades to text + html_path attachment.
    const degradedRes = await tools.card_send.execute({
      channel: 'feishu',
      mode: 'html',
      title: '对比表格',
      summary: '三款机型参数对比',
      html_path: htmlFile,
    })
    assert.equal(degradedRes.delivered, true)
    assert.equal(degradedRes.degraded, true)
    assert.match(delivered.at(-1)?.blocks?.[0]?.text || '', /【对比表格】/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildObjectReceiptCard builds lightweight single-line receipt anchors for goal and schedule creation', () => {
  const goalCard = buildObjectReceiptCard({ kind: 'goal', id: 'g_abc', title: '每日热点快讯' })
  assert.equal(goalCard.card_id, 'rcpt_goal_g_abc')
  assert.equal(goalCard.actions[0].kind, 'open')
  assert.equal(goalCard.actions[0].target, 'whale://goal/g_abc')

  const schedCard = buildObjectReceiptCard({
    kind: 'schedule',
    id: 'sch_1',
    title: '早间快讯',
    detail: 'FREQ=DAILY;BYHOUR=8 · 每日热点快讯',
  })
  assert.equal(schedCard.card_id, 'rcpt_schedule_sch_1')
  assert.equal(schedCard.summary, 'FREQ=DAILY;BYHOUR=8 · 每日热点快讯')
  assert.equal(schedCard.actions[0].target, 'whale://schedule/sch_1')
})
