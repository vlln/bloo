import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import * as dshSystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as dshTools from '@deepseek-ai/dsh-tools'
import * as dshToolRegistryNative from '@deepseek-ai/dsh-tool-registry-native'
import * as httpRouterPlugin from 'whale-girl-bot/plugins/http-router'
import * as debugRegistryPlugin from 'whale-girl-bot/plugins/debug-registry'
import * as routinesPlugin from 'whale-girl-bot/plugins/routines'
import * as feedPlugin from 'whale-girl-bot/plugins/feed'
import * as feedAgentPlugin from 'whale-girl-bot/plugins/feed/agent'
import * as gatewayAgentPlugin from 'whale-girl-bot/gateway/agent'
import * as learningPlugin from 'whale-girl-bot/plugins/learning'
import * as learningAgentPlugin from 'whale-girl-bot/plugins/learning/agent'
import * as dreamPlugin from 'whale-girl-bot/plugins/dream'
import * as dreamAgentPlugin from 'whale-girl-bot/plugins/dream/agent'
import { formatWorkerSessionTitle } from 'whale-girl-bot/plugins/worker/local-runtime'

function makeRes() {
  let status = 0
  let raw = ''
  return {
    writeHead(code) { status = code },
    end(body) { raw = String(body || '') },
    get status() { return status },
    json() { return JSON.parse(raw) },
  }
}

test('real Cordis + real dsh-tools integration (M5): feed + learning + learning/agent + dream activate cleanly and complete proposal->accept roundtrip', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-m5-int-'))
  const ctx = new Context()

  try {
    // Provide lightweight workspaceRegistry & sessionController spies to verify real workspace & preset wiring
    const createdWorkspaces = []
    const createdSessions = []
    ctx.provide('workspaceRegistry', {
      async create(path, name) {
        createdWorkspaces.push({ path, name })
        return { id: `ws-${createdWorkspaces.length}`, path, name }
      },
    })
    ctx.provide('sessionController', {
      async create(opts) {
        createdSessions.push(opts)
        return { id: opts.sessionId }
      },
      async rename() {},
      async prompt(req) {
        ctx.emit('session/event', { header: { id: req.sessionId } }, { type: 'turn/end' })
      },
    })

    // Real dsh 0.3 systemPrompt injects sessionProjections, and dsh-tools injects systemPrompt.
    ctx.provide('sessionProjections', {
      register: async () => ({ stateOf: () => ({}) }),
    })
    ctx.plugin(dshSystemPrompt.default ?? dshSystemPrompt, { persona: 'default-host-persona' })
    ctx.plugin(dshTools.default ?? dshTools)
    ctx.plugin(dshToolRegistryNative.default ?? dshToolRegistryNative)
    ctx.plugin(httpRouterPlugin)
    ctx.plugin(debugRegistryPlugin)
    ctx.plugin(routinesPlugin, { statePath: join(dir, 'routines.json'), whaleHome: dir })
    ctx.plugin(feedPlugin, { whaleHome: dir })
    ctx.plugin(learningPlugin, { whaleHome: dir })
    ctx.plugin(dreamPlugin, { whaleHome: dir })
    await new Promise((r) => setTimeout(r, 15))

    const scopeKey = 'whale-m5-agent-test'
    const { ctx: agentScope } = createScope(ctx, scopeKey)
    agentScope.plugin(feedAgentPlugin)
    agentScope.plugin(gatewayAgentPlugin, { whaleHome: dir })
    agentScope.plugin(learningAgentPlugin)
    agentScope.plugin(dreamAgentPlugin)
    await new Promise((r) => setTimeout(r, 15))

    let scopedTools = null
    await new Promise((resolve) => {
      agentScope.inject(['tools'], (scoped) => {
        scopedTools = scoped.tools
        resolve()
      })
    })
    assert.ok(ctx.whaleHttp)
    assert.ok(ctx.routines)
    assert.ok(ctx.feed)
    assert.ok(ctx.learning)
    assert.ok(ctx.dream)
    const allTools = scopedTools.getAll(scopeKey)
    const proposeTool = allTools.find((spec) => spec.name === 'learning_propose')
    const dreamPublishTool = allTools.find((spec) => spec.name === 'dream_publish')
    const channelListTool = allTools.find((spec) => spec.name === 'channel_list')
    const channelSendTool = allTools.find((spec) => spec.name === 'channel_send')
    const legacyFeedReply = allTools.find((spec) => spec.name === 'feed_reply')
    assert.ok(proposeTool, 'learning_propose must register cleanly in real @deepseek-ai/dsh-tools')
    assert.equal(dreamPublishTool, undefined, 'dream_publish must not be registered; HEAD owns all feed posts')
    assert.ok(channelListTool && channelSendTool, 'unified channel_* tools must register cleanly')
    assert.equal(legacyFeedReply, undefined, 'feed_reply must not exist; feed uses channel_send')

    // 2. Background routines registered for L1 「后台」
    const routineKeys = ctx.routines.list().map((r) => r.key).sort()
    assert.deepEqual(routineKeys, ['dream:reflect', 'learning:review'])

    // 3. Tool call -> pending draft + main chat approval card -> card/action accept -> live SKILL.md written
    const deliveredCards = []
    ctx.on('card/deliver', (card) => deliveredCards.push(card))
    const toolRes = await proposeTool.execute({
      kind: 'skill',
      name: 'm5-smoke-skill',
      summary: 'M5 smoke skill',
      content: '---\nname: m5-smoke-skill\n---\n# Smoke Skill',
      reason: 'Verified in real Cordis integration test.',
      refs: ['whale://goal/g1'],
    })
    assert.equal(toolRes.ok, true)
    assert.equal(toolRes.status, 'pending')
    assert.ok(toolRes.cardId)
    assert.equal(deliveredCards.length, 1)
    assert.equal(deliveredCards[0].card_id, toolRes.cardId)

    const liveSkillPath = join(dir, 'skills', 'm5-smoke-skill', 'SKILL.md')
    assert.equal(existsSync(liveSkillPath), false, 'pending draft must not write live skill')

    // Accept via real Cordis card/action event (main chat card click)
    ctx.emit('card/action', { card: deliveredCards[0], actionId: 'accept' })
    assert.equal(ctx.learning.getDraft(toolRes.draftId).status, 'accepted')
    assert.equal(existsSync(liveSkillPath), true)
    assert.match(readFileSync(liveSkillPath, 'utf8'), /# Smoke Skill/)

    // 4. Dispatch GET /whale/self/index through real ctx.whaleHttp router
    const rSelf = makeRes()
    const handledSelf = await ctx.whaleHttp.dispatch(
      { method: 'GET' },
      rSelf,
      new URL('http://127.0.0.1/whale/self/index'),
      { readBody: async () => ({}) },
    )
    assert.equal(handledSelf, true)
    assert.equal(rSelf.status, 200)
    assert.equal(rSelf.json().selfPath, 'SELF.md')

    // 5. Data-driven 3-primitive Debug Registry + real workspace/preset background sessions
    const panels = await ctx.debugRegistry.collectPanels()
    assert.deepEqual(panels.map((p) => p.id), ['feed', 'learning', 'dream'])
    assert.equal(panels.find((p) => p.id === 'learning').routinePrefix, 'learning:')
    assert.equal(panels.find((p) => p.id === 'dream').routinePrefix, 'dream:')
    assert.equal(panels.find((p) => p.id === 'dream').snapshot.editor.title, 'SELF.md')

    // Trigger real learning:review & dream:reflect via debugRegistry actions
    const revRes = await ctx.debugRegistry.runAction('learning.review', {})
    assert.equal(revRes.found, true)
    assert.equal(revRes.result.ok, true)
    const refRes = await ctx.debugRegistry.runAction('dream.reflect', {})
    assert.equal(refRes.found, true)
    assert.equal(refRes.result.ok, true)

    assert.deepEqual(createdWorkspaces.map((w) => w.name), ['持续学习', '做梦反思'])
    assert.deepEqual(createdSessions.map((s) => s.agentPreset), ['whale-learning', 'whale-dream'])

    // Online save SELF.md via dream.saveSelf
    const saveSelf = await ctx.debugRegistry.runAction('dream.saveSelf', { content: '# Self\n- Updated from debug console\n' })
    assert.equal(saveSelf.found, true)
    assert.match(ctx.dream.readFile('SELF.md').content, /Updated from debug console/)

    // 6. Unified channel_list exposes feed; channel_send(channel="feed") posts a Moment and replies under it
    const chList = await channelListTool.execute({})
    assert.equal(chList.channels.some((c) => c.id === 'feed'), true)
    const postRes = await channelSendTool.execute({
      channel: 'feed',
      text: '今天夕阳很好看',
    })
    assert.equal(postRes.delivered, true)
    assert.equal(postRes.mode, 'post')
    assert.ok(postRes.entryId)
    const replyRes = await channelSendTool.execute({
      channel: 'feed',
      reply_to: `whale://feed/${postRes.entryId}`,
      text: '记下了！',
    })
    assert.equal(replyRes.delivered, true)
    assert.equal(replyRes.mode, 'reply')
    assert.equal(ctx.feed.get(postRes.entryId).comments.at(-1).author, 'whale')

    // 7. Incremental feed context injection (`whale:feed-recent`, mode: 'diff'): baseline -> diff -> no-op
    ctx.feed.toggleLike(postRes.entryId, true)
    const sessionEvents = []
    const fakeAgent = {
      id: 'head-int-test',
      session: {
        id: 'head-int-test',
        snapshotEvents: () => sessionEvents,
      },
    }
    const step1 = await agentScope.waterfall('agent/pre-step', { agent: fakeAgent, signal: new AbortController().signal }, async () => ({ kind: 'allow', messages: [] }))
    const feedMsg1 = (step1?.messages || []).find((m) => m?.source?.kind === 'whale:feed-recent')
    assert.ok(feedMsg1, 'feed state must inject whale:feed-recent baseline on agent/pre-step')
    assert.ok(feedMsg1.content[0].text.includes(postRes.entryId))
    assert.ok(feedMsg1.content[0].text.includes('"liked":true'))
    sessionEvents.push({ seq: 1, type: 'user/message', data: feedMsg1 })

    // No change -> no-op (no duplicate injection)
    const stepNoop = await agentScope.waterfall('agent/pre-step', { agent: fakeAgent, signal: new AbortController().signal }, async () => ({ kind: 'allow', messages: [] }))
    assert.equal((stepNoop?.messages || []).find((m) => m?.source?.kind === 'whale:feed-recent'), undefined)

    // Toggle like off -> incremental update emitted
    ctx.feed.toggleLike(postRes.entryId, false)
    const step2 = await agentScope.waterfall('agent/pre-step', { agent: fakeAgent, signal: new AbortController().signal }, async () => ({ kind: 'allow', messages: [] }))
    const feedMsg2 = (step2?.messages || []).find((m) => m?.source?.kind === 'whale:feed-recent')
    assert.ok(feedMsg2, 'toggling like must emit incremental whale:feed-recent update on agent/pre-step')

    assert.equal(formatWorkerSessionTitle({ kind: 'schedule' }, '收集今日热点快讯'), '定时 · 收集今日热点快讯')
    assert.equal(formatWorkerSessionTitle({ kind: 'chat' }, '修复测试'), '对话 · 修复测试')
    assert.equal(formatWorkerSessionTitle({ kind: 'heartbeat' }, '巡检论文'), '主动 · 巡检论文')
  } finally {
    await ctx.scope?.dispose?.()
    rmSync(dir, { recursive: true, force: true })
  }
})
