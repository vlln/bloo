import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryCqrsService, registerMemoryRoutines } from 'whale-girl-bot/plugins/memory/cqrs'
import { createRoutinesService } from 'whale-girl-bot/plugins/routines'

test('plugins/memory/cqrs manages MEMORY.md hot cache, daily notes, topics, and KV-cache hash diffing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-mem-cqrs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const mem = createMemoryCqrsService({
    rootDir: join(dir, 'memory'),
    now: () => Date.parse('2026-11-27T14:20:00Z'),
  })

  // First injection returns MEMORY.md + rootDir; same hash returns null to preserve KV cache.
  const first = mem.buildContextInjection()
  assert.ok(first)
  assert.match(first.text, /read-only via fs tools/)
  assert.equal(mem.buildContextInjection({ lastHash: first.hash }), null)

  // Updating MEMORY.md produces a new hash and warns when >= 300 lines.
  const updated = mem.writeHotCache('# MEMORY\n\n- [pref] 回复保持简洁 (src: notes/2026-11-27.md)\n')
  assert.equal(updated.overLimit, false)
  const second = mem.buildContextInjection({ lastHash: first.hash })
  assert.ok(second)
  assert.match(second.text, /回复保持简洁/)

  const big = mem.writeHotCache(Array.from({ length: 305 }, (_, i) => `- item ${i}`).join('\n'))
  assert.equal(big.overLimit, true)

  // Daily structured notes and topics.
  const note = mem.appendDailyNote({ kind: 'decision', src: 'session:ses_1 / channel:desktop', text: '采用 CQRS 读写分离' })
  assert.equal(note.date, '2026-11-27')
  assert.match(readFileSync(note.path, 'utf8'), /\[14:20\] \[decision\] \[src: session:ses_1 \/ channel:desktop\] 采用 CQRS 读写分离/)
  assert.equal(mem.listNotes().length, 1)

  const topic = mem.writeTopic('whale-girl-bot', '# Whale Girl Bot\n- 插件架构定稿')
  assert.equal(topic.slug, 'whale-girl-bot')
  assert.equal(mem.listTopics().length, 1)
})

test('memory:capture and memory:semantic mount cleanly on ctx.routines without cursors', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-mem-routines-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const mem = createMemoryCqrsService({ rootDir: join(dir, 'memory') })
  const routines = createRoutinesService({ maxConcurrency: 1 })
  const seen = []

  registerMemoryRoutines(routines, mem, {
    async runCapture({ memory, payload }) {
      seen.push(`capture:${payload.sessionId}`)
      memory.appendDailyNote({ date: '2026-11-27', time: '10:00', kind: 'fact', src: `session:${payload.sessionId}`, text: '记录一条事实' })
      return { ok: true }
    },
    async runSemantic({ memory }) {
      seen.push(`semantic:${memory.listNotes().length}`)
      return { ok: true }
    },
  })

  const r1 = await routines.trigger('memory:capture', { sessionId: 'ses_9' }, 'head/rotated')
  const r2 = await routines.trigger('memory:semantic', {}, 'cron:daily')
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, true)
  assert.deepEqual(seen, ['capture:ses_9', 'semantic:1'])
})
