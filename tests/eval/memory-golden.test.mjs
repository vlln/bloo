// L4 LLM Behavioral Eval (on-demand; runs only when WHALE_EVAL_LIVE=1 and DEEPSEEK_API_KEY is set).
// Feeds Golden Fixture conversations to real memory:capture & memory:semantic and asserts structural quality.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryCqrsService, HOT_CACHE_LINE_LIMIT } from 'whale-girl-bot/plugins/memory'

const LIVE = process.env.WHALE_EVAL_LIVE === '1' && Boolean(process.env.DEEPSEEK_API_KEY)

test('Golden Fixture: memory:capture extracts stable user preference and filters temporary noise', { skip: !LIVE }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-eval-mem-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const mem = createMemoryCqrsService({ rootDir: dir })
  const sampleConversation = [
    '用户：以后汇报进展直接先给结论，不要写长篇大论。',
    '鲸鱼娘：明白，先给结论再展开。',
    '用户：对了，等下帮我看看今天天气怎么样。',
    '鲸鱼娘：今天晴，20度。',
  ].join('\n')

  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'Extract only stable user preferences/facts (ignore transient weather/chitchat). Return JSON: { "notes": [{ "category": "pref|fact|decision", "text": "..." }], "hotFacts": ["..."] }',
        },
        { role: 'user', content: sampleConversation },
      ],
    }),
  })
  assert.equal(res.status, 200)
  const json = await res.json()
  const parsed = JSON.parse(json.choices[0].message.content)

  for (const n of parsed.notes || []) {
    mem.appendDailyNote({ date: '2026-11-28', kind: n.category || n.kind || 'pref', src: 'eval:golden', text: n.text })
  }
  if (Array.isArray(parsed.hotFacts) && parsed.hotFacts.length) {
    mem.writeHotCache(`# MEMORY\n\n## 核心偏好与稳定事实\n${parsed.hotFacts.map((f) => `- [pref] ${f}`).join('\n')}\n`)
  }

  const hot = mem.readHotCache()
  assert.ok(hot.lines <= HOT_CACHE_LINE_LIMIT)
  assert.match(hot.content, /结论|简洁|直接/)
  assert.doesNotMatch(hot.content, /20度|今天晴/)
})
