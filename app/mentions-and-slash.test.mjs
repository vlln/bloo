import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, composer, mentionText, candidates, slash, stream, model, chatText, goalsView, openTarget

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true, ws: false } })
  composer = await vite.ssrLoadModule('/src/components/chat/PromptComposer.tsx')
  mentionText = await vite.ssrLoadModule('/src/components/chat/MentionText.tsx')
  candidates = await vite.ssrLoadModule('/src/components/chat/mention-candidates.ts')
  slash = await vite.ssrLoadModule('/src/components/chat/slash-commands.ts')
  stream = await vite.ssrLoadModule('/src/components/chat/MessageStream.tsx')
  model = await vite.ssrLoadModule('/src/components/chat/message-model.ts')
  chatText = await vite.ssrLoadModule('/src/components/chat/chat-text.ts')
  goalsView = await vite.ssrLoadModule('/src/components/goals/GoalsView.tsx')
  openTarget = await vite.ssrLoadModule('/src/lib/open-target.ts')
})
after(async () => { await vite?.close() })

test('mentions serialize inline as @[title](handle), dropping brackets that would break the link', () => {
  assert.equal(composer.formatMention('周报', 'whale://goal/g_1'), '@[周报](whale://goal/g_1)')
  assert.equal(composer.formatMention('[草稿] 方案', '/tmp/a.md'), '@[草稿 方案](/tmp/a.md)')
  assert.equal(composer.formatMention('无句柄'), '@无句柄')
  const spaced = '/Users/x/Library/Application Support/whale-girl/dsh/memory/MEMORY.md'
  assert.equal(composer.formatMention('核心记忆', spaced), `@[核心记忆](<${spaced}>)`, 'spaces need CommonMark angle brackets')
  assert.equal(composer.formatMention('a', '/tmp/x (1).md'), '@[a](</tmp/x (1).md>)')
})

test('sent mentions render as chips, not raw link syntax', () => {
  const html = renderToStaticMarkup(React.createElement(mentionText.MentionText, { text: '看下 @[周报](whale://goal/g_1) 和 @[方案](/tmp/a.md) 呢' }))
  assert.match(html, /看下 <button[^>]*title="whale:\/\/goal\/g_1"[^>]*>.*周报<\/button>/)
  assert.match(html, /title="\/tmp\/a.md"/)
  assert.doesNotMatch(html, /@\[/)
  const spaced = renderToStaticMarkup(React.createElement(mentionText.MentionText, {
    text: '@[核心记忆](</Users/x/Library/Application Support/MEMORY.md>) 和 @[im](/Users/x/.dsh/skills/im/SKILL.md)',
  }))
  assert.match(spaced, /title="\/Users\/x\/Library\/Application Support\/MEMORY.md"/)
  assert.match(spaced, /lucide-sparkles[\s\S]*im<\/button>/, 'SKILL.md paths render with the skill icon')
  assert.doesNotMatch(spaced, /@\[/)
})

test('@ candidate rows and read-only viewers ellipsize the long description, never the name itself', async () => {
  // `.truncate` implies overflow:hidden, which zeroes a flex item's automatic minimum size;
  // two truncating siblings shrink proportionally, so a long detail crushed the skill name
  // (two-letter names like "im" collapsed to "i") in both the candidate row and the viewer header.
  // The contract: the description span carries the extra flex-shrink, the name never does.
  const { readFileSync } = await import('node:fs')
  const composerSrc = readFileSync(new URL('./src/components/chat/PromptComposer.tsx', import.meta.url), 'utf8')
  const labelSpan = composerSrc.match(/<span className="([^"]*text-\[12px\][^"]*)">\s*\{item\.label\}/)
  const detailSpan = composerSrc.match(/<span className="([^"]*text-\[11px\][^"]*)">\s*\{item\.detail\}/)
  assert.ok(labelSpan, 'candidate rows render the label span')
  // shrink-0 is the strict contract: proportional shrinking (even 1:100) still crushes
  // two-letter names when the container is narrow — the label must never shrink at all.
  assert.match(labelSpan[1], /shrink-0/, 'the label must be shrink-0, never the shrinking sibling')
  assert.ok(detailSpan, 'candidate rows render the detail span')
  assert.match(detailSpan[1], /min-w-0/, 'the detail span must absorb shrinking via min-w-0')
  const modalSrc = readFileSync(new URL('./src/components/ui/reading-modal.tsx', import.meta.url), 'utf8')
  const titleSpan = modalSrc.match(/<span className="([^"]*text-\[13px\][^"]*)">\{title\}<\/span>/)
  assert.ok(titleSpan, 'the viewer renders a title span')
  assert.match(titleSpan[1], /shrink-0/, 'the viewer title must be shrink-0')
  const subtitleSpan = modalSrc.match(/<span className="([^"]*text-\[11px\][^"]*)">· \{subtitle\}<\/span>/)
  assert.ok(subtitleSpan, 'the viewer renders a subtitle span')
  assert.match(subtitleSpan[1], /min-w-0/, 'the viewer subtitle must absorb shrinking via min-w-0')
})

test('@ candidates give tool objects whale:// handles and files absolute paths', () => {
  const list = candidates.buildMentionCandidates({
    goals: [
      { goal_id: 'g_done', slug: 'old', title: '旧事', status: 'done', current_state: '', schedule_count: 0, paths: [], updated_at: '' },
      { goal_id: 'g_1', slug: 'weekly', title: '周报', status: 'active', current_state: '进行中', schedule_count: 0, paths: [], updated_at: '' },
    ],
    memory: {
      ok: true,
      hot: { rootDir: '/m', path: '/m/MEMORY.md', content: '', lines: 0, overLimit: false, hash: '' },
      notes: [{ name: '2026-12-01.md', path: '/m/notes/2026-12-01.md' }, { name: '2026-12-03.md', path: '/m/notes/2026-12-03.md' }],
      topics: [{ slug: 'fe', name: 'fe.md', path: '/m/topics/fe.md' }],
    },
    artifacts: [{ artifact_id: 'a_1', path: '/w/artifacts/r.md', name: 'r.md', title: '调研', goal_title: '周报', created_at: '' }],
    workers: [{ id: 'w_1', name: 'Runner', status: 'running' }],
    skills: [
      { id: 's1', name: 'deep-research', description: '调研', path: '/s/deep-research/SKILL.md' },
      { id: 's2', name: 'virtual', description: '无文件' },
    ],
  }, '核心记忆')
  const by = (label) => list.find((c) => c.label === label)
  assert.equal(list[0].id, 'g_1', 'active goals come before finished ones')
  assert.equal(by('周报').target, 'whale://goal/g_1')
  assert.equal(by('Runner').target, 'whale://worker/w_1')
  assert.equal(by('deep-research').target, '/s/deep-research/SKILL.md', 'skills are files the model reads directly')
  assert.equal(by('virtual').target, undefined, 'virtual skills stay a plain @name')
  assert.equal(by('核心记忆').target, '/m/MEMORY.md')
  assert.equal(by('fe').target, '/m/topics/fe.md')
  assert.equal(by('调研').target, '/w/artifacts/r.md')
  assert.deepEqual(list.filter((c) => c.id.startsWith('memory:2026')).map((c) => c.label), ['2026-12-03', '2026-12-01'])
})

test('/ panels summarize her runtime from existing data and render as a local-only card', () => {
  const words = chatText.chatMessages[chatText.chatLocale()]
  const status = {
    ok: true,
    channels: [],
    workers: [{ id: 'w_1', name: 'Runner', status: 'running', currentTask: '跑测试' }],
    routines: [{ name: 'memory:capture', lastStatus: 'ok', lastRunAt: '2026-12-03T01:00:00Z' }, { name: 'heartbeat', running: true }],
    skills: [],
  }
  const act = (over) => ({ id: 'x', kind: 'routine', key: 'k', owner: { kind: 'system' }, title: 't', description: '', enabled: true, toggle: 'routine', status: 'idle', lastRunAt: null, nextRunAt: null, ...over })
  const activity = slash.activityPanel(words, [
    act({ id: 'routine:heartbeat', title: '心跳', status: 'running' }),
    act({ id: 'routine:memory:capture', title: '记忆即时沉淀', enabled: false }),
    act({ id: 'schedule:s1', kind: 'schedule', title: '晨报', owner: { kind: 'goal', id: 'g', title: '周报' }, nextRunAt: '2026-12-04T00:00:00Z' }),
    act({ id: 'worker:w1', kind: 'worker', title: 'Runner', status: 'running', toggle: 'stop' }),
    act({ id: 'worker:w0', kind: 'worker', title: 'old', status: 'done', toggle: null }),
  ])
  assert.equal(activity.rows.length, 4, 'finished workers are left out')
  assert.equal(activity.rows[0].value, words.slashRunning)
  assert.equal(activity.rows[1].value, words.slashOff)
  assert.match(activity.rows[2].value, /^周报 · /)
  assert.equal(slash.activityPanel(words, []).rows.length, 0)
  const memory = slash.memoryPanel(words, status, { ok: true, hot: { rootDir: '', path: '', content: '', lines: 42, overLimit: false, hash: '' }, notes: [], topics: [] })
  assert.deepEqual(memory.rows.map((r) => r.label), ['memory:capture', words.slashHotLines, words.slashNotes, words.slashTopics])
  assert.equal(slash.skillsPanel(words, status).rows.length, 0)

  const html = renderToStaticMarkup(React.createElement(stream.MessageStream, {
    messages: [{ id: 'local-1', role: 'system', text: activity.title, at: new Date().toISOString(), panel: activity }],
    personaName: '鲸鱼娘',
    connected: true,
  }))
  assert.ok(html.includes(`aria-label="${activity.title}"`))
  assert.match(html, /心跳/)
})

test('/usage and /context read HEAD token accounting; no data yet shows an empty state', () => {
  const words = chatText.chatMessages[chatText.chatLocale()]
  const ctx = {
    ok: true, sessionId: 'whale-head-1', lastActiveAt: null, rotatedAt: '2026-12-03T00:00:00Z', windows: 1,
    tokenUsage: { uncachedInputTokens: 1200, outputTokens: 300, cacheReadTokens: 9000, cacheWriteTokens: 0 },
    contextPressure: { pressureTokens: 10200, projectedTokens: 12800, contextWindow: 128000 },
    contextBreakdown: { systemTokens: 2000, toolsTokens: 3000, messageTokens: 5000 },
  }
  const usage = slash.usagePanel(words, ctx)
  assert.equal(usage.rows.length, 4)
  assert.equal(usage.rows[1].value, (9000).toLocaleString())
  const context = slash.contextPanel(words, ctx)
  assert.match(context.rows[0].value, /\(10%\)$/, 'occupancy uses the provider-anchored projection over the window')
  assert.equal(context.rows.at(-1).value, 'whale-head-1')
  const blank = { ...ctx, tokenUsage: null, contextPressure: null, contextBreakdown: null }
  assert.equal(slash.usagePanel(words, blank).rows.length, 0)
  assert.equal(slash.contextPanel(words, blank).rows.length, 0)
})

test('whale://chat anchors resolve to the last loaded message at or before that seq in the same session', () => {
  const m = (id, sessionId, seq) => ({ id, role: 'user', text: id, at: '', ref: { sessionId, seq } })
  const messages = [m('u1', 's1', 10), m('a1', 's1', 14), m('u2', 's2', 3), { id: 'live', role: 'assistant', text: '', at: '' }]
  assert.equal(model.findAnchoredMessage(messages, 's1', 14).id, 'a1')
  assert.equal(model.findAnchoredMessage(messages, 's1', 13).id, 'u1', 'a tool event between messages lands on the message before it')
  assert.equal(model.findAnchoredMessage(messages, 's1', 9), null)
  assert.equal(model.findAnchoredMessage(messages, 's9', 99), null)
})

test('whale://schedule lands on the owning goal, or the schedules overview when that goal is not listed', () => {
  const schedules = [{ id: 's1', goal_id: 'g1' }, { id: 's2', goal_id: 'g2' }]
  assert.deepEqual(goalsView.resolveScheduleFocus('s2', schedules), { kind: 'goal', id: 'g2' })
  assert.deepEqual(goalsView.resolveScheduleFocus('gone', schedules), { kind: 'schedules' })
})

test('local paths open where they can actually be read: deliverables preview, memory in the Library, the rest in the system app', () => {
  const opts = { artifactPaths: ['/w/artifacts/r.md', '/w/artifacts/chart.png'], memoryRoot: '/Users/x/Library/Application Support/whale-girl/dsh/memory' }
  assert.deepEqual(openTarget.resolveLocalOpen('/w/artifacts/r.md', opts), { kind: 'preview' })
  assert.deepEqual(openTarget.resolveLocalOpen('/w/artifacts/chart.png', opts), { kind: 'external' })
  assert.deepEqual(openTarget.resolveLocalOpen(`${opts.memoryRoot}/MEMORY.md`, opts), { kind: 'library', path: 'MEMORY.md' })
  assert.deepEqual(openTarget.resolveLocalOpen(`${opts.memoryRoot}/notes/2026-12-04.md`, opts), { kind: 'library', path: 'notes/2026-12-04.md' })
  assert.deepEqual(openTarget.resolveLocalOpen('/Users/x/.dsh/skills/im/SKILL.md', opts), { kind: 'external' }, 'unknown skill files are not deliverables')
  const withSkills = { ...opts, skills: [{ name: 'im', path: '/private/tmp/p/skills/im/SKILL.md' }, { name: 'virtual' }] }
  assert.deepEqual(openTarget.resolveLocalOpen('/tmp/p/skills/im/SKILL.md', withSkills), { kind: 'skill', name: 'im' }, 'loaded skills open read-only by name')
  assert.deepEqual(openTarget.resolveLocalOpen('/private/tmp/m/MEMORY.md', { artifactPaths: [], memoryRoot: '/tmp/m' }), { kind: 'library', path: 'MEMORY.md' })
  assert.deepEqual(openTarget.resolveLocalOpen('https://example.com/a.md', opts), { kind: 'external' })
})

test('attachments travel as file references by absolute path after the typed words', () => {
  const files = [{ name: '报告 v2.pdf', pathOrUrl: '/Users/me/Desktop/报告 v2.pdf' }, { name: 'a.png', pathOrUrl: '/tmp/a.png' }]
  assert.equal(composer.appendAttachments('看看这个', files), '看看这个\n@[报告 v2.pdf](</Users/me/Desktop/报告 v2.pdf>) @[a.png](/tmp/a.png)')
  assert.equal(composer.appendAttachments('', files.slice(1)), '@[a.png](/tmp/a.png)', 'a file alone is still a message')
  assert.equal(composer.appendAttachments('只有文字', [{ name: 'x', pathOrUrl: 'x' }]), '只有文字', 'a bare name is never sent as if it were a path')
})
