import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, composer, mentionText, candidates, slash, stream, chatText

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true, ws: false } })
  composer = await vite.ssrLoadModule('/src/components/chat/PromptComposer.tsx')
  mentionText = await vite.ssrLoadModule('/src/components/chat/MentionText.tsx')
  candidates = await vite.ssrLoadModule('/src/components/chat/mention-candidates.ts')
  slash = await vite.ssrLoadModule('/src/components/chat/slash-commands.ts')
  stream = await vite.ssrLoadModule('/src/components/chat/MessageStream.tsx')
  chatText = await vite.ssrLoadModule('/src/components/chat/chat-text.ts')
})
after(async () => { await vite?.close() })

test('mentions serialize inline as @[title](handle), dropping brackets that would break the link', () => {
  assert.equal(composer.formatMention('周报', 'whale://goal/g_1'), '@[周报](whale://goal/g_1)')
  assert.equal(composer.formatMention('[草稿] 方案', '/tmp/a.md'), '@[草稿 方案](/tmp/a.md)')
  assert.equal(composer.formatMention('无句柄'), '@无句柄')
})

test('sent mentions render as chips, not raw link syntax', () => {
  const html = renderToStaticMarkup(React.createElement(mentionText.MentionText, { text: '看下 @[周报](whale://goal/g_1) 和 @[方案](/tmp/a.md) 呢' }))
  assert.match(html, /看下 <button[^>]*title="whale:\/\/goal\/g_1"[^>]*>.*周报<\/button>/)
  assert.match(html, /title="\/tmp\/a.md"/)
  assert.doesNotMatch(html, /@\[/)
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
    skills: [{ id: 's1', name: 'deep-research', description: '调研' }],
  }, '核心记忆')
  const by = (label) => list.find((c) => c.label === label)
  assert.equal(list[0].id, 'g_1', 'active goals come before finished ones')
  assert.equal(by('周报').target, 'whale://goal/g_1')
  assert.equal(by('Runner').target, 'whale://worker/w_1')
  assert.equal(by('deep-research').target, 'whale://skill/deep-research')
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
  const activity = slash.activityPanel(words, status, [{ id: 's1', title: '晨报', goal_id: 'g', goal_title: '周报', active: true, nextRunAt: '2026-12-04T00:00:00Z' }])
  assert.equal(activity.rows.length, 4)
  assert.ok(activity.rows[2].value === words.slashRunning)
  assert.equal(slash.activityPanel(words, { ok: true, channels: [], workers: [] }, []).rows.length, 0)
  const memory = slash.memoryPanel(words, status, { ok: true, hot: { rootDir: '', path: '', content: '', lines: 42, overLimit: false, hash: '' }, notes: [], topics: [] })
  assert.deepEqual(memory.rows.map((r) => r.label), ['memory:capture', words.slashHotLines, words.slashNotes, words.slashTopics])
  assert.equal(slash.skillsPanel(words, status).rows.length, 0)

  const html = renderToStaticMarkup(React.createElement(stream.MessageStream, {
    messages: [{ id: 'local-1', role: 'system', text: activity.title, at: new Date().toISOString(), panel: activity }],
    personaName: '鲸鱼娘',
    connected: true,
  }))
  assert.ok(html.includes(`aria-label="${activity.title}"`))
  assert.ok(html.includes(words.slashLocalOnly.replace(/'/g, '&#x27;').replace(/;/g, ';')))
  assert.match(html, /Runner/)
})
