import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFeedService } from 'whale-girl-bot/plugins/feed'
import { createDreamService, handleDreamHttp, validateSelfRelativePath } from 'whale-girl-bot/plugins/dream'

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'whale-dream-test-'))
}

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

test('self memory path boundary table: allows SELF.md and dreams/YYYY-MM-DD.md only', () => {
  const cases = [
    { input: 'SELF.md', ok: true },
    { input: 'dreams/2026-12-08.md', ok: true },
    { input: '../memory/MEMORY.md', ok: false },
    { input: 'MEMORY.md', ok: false },
    { input: 'dreams/bad-name.md', ok: false },
    { input: 'dreams/../../etc/passwd', ok: false },
    { input: '', ok: false },
  ]
  for (const tc of cases) {
    if (tc.ok) assert.equal(validateSelfRelativePath(tc.input), tc.input)
    else assert.throws(() => validateSelfRelativePath(tc.input), /Disallowed/)
  }
})

test('dream 2-stage contract: drops ungrounded candidates, falsifies in stage 2, isolates fact memory, and publishes at most 1 feed entry', async () => {
  const dir = makeTmpDir()
  try {
    // Seed fact memory to prove it is never touched by Dreaming
    const memoryDir = join(dir, 'memory')
    mkdirSync(memoryDir, { recursive: true })
    const factFile = join(memoryDir, 'MEMORY.md')
    writeFileSync(factFile, '# Facts\n- Owner works on whale-girl-bot\n', 'utf8')

    const feed = createFeedService({ rootDir: join(dir, 'feed') })
    const fixedNow = Date.parse('2026-12-08T03:00:00.000Z')
    const dream = createDreamService({ whaleHome: dir, feed, now: () => fixedNow })

    const result = await dream.runTwoStageDream({
      facts: { memory: readFileSync(factFile, 'utf8') },
      diverge: async ({ perspectives }) => {
        assert.deepEqual(perspectives, ['hidden-intent', 'cross-link', 'blind-spot'])
        return [
          // Ungrounded hallucination (no refs) -> dropped before Stage 2
          { perspective: 'hidden-intent', title: 'Guess', body: 'Pure guess', refs: [] },
          // Grounded candidate 1 -> kept and marked publishToFeed
          {
            perspective: 'cross-link',
            title: 'Environment engineering connects blog and repo',
            body: 'Your article on dual-loop engineering maps directly to M5.',
            refs: ['notes/2026-12-08.md'],
          },
          // Grounded candidate 2 -> also marked publishToFeed to verify cap of 1
          {
            perspective: 'blind-spot',
            title: 'Second candidate',
            body: 'Another grounded insight.',
            refs: ['whale://goal/g1'],
          },
          // Grounded candidate 3 -> rejected by Stage 2 critique
          {
            perspective: 'hidden-intent',
            title: 'Platitude',
            body: 'Obvious statement.',
            refs: ['notes/2026-12-08.md'],
          },
        ]
      },
      critique: async ({ candidates }) => {
        // Stage 2 should never receive ungrounded candidates
        assert.equal(candidates.length, 3)
        return [
          { ...candidates[0], verdict: 'keep', publishToFeed: true, critiqueNote: 'Directly supported by 2026-12-08 notes' },
          { ...candidates[1], verdict: 'keep', publishToFeed: true, critiqueNote: 'Useful secondary note' },
          { ...candidates[2], verdict: 'drop', publishToFeed: false },
        ]
      },
    })

    assert.equal(result.written, true)
    assert.equal(result.dreamPath, 'dreams/2026-12-08.md')
    assert.equal(result.keptCount, 2)
    assert.ok(result.publishedEntry)
    assert.equal(feed.list().entries.length, 1, 'must publish at most 1 dream entry per run')
    assert.equal(feed.list().entries[0].author, 'whale')
    assert.equal(feed.list().entries[0].refs, undefined, 'feed post must not expose internal audit refs')

    // Written dream markdown lives strictly under <dshHome>/self/dreams/
    const dreamDoc = dream.readFile('dreams/2026-12-08.md')
    assert.match(dreamDoc.content, /Environment engineering connects blog and repo/)
    assert.match(dreamDoc.content, /`notes\/2026-12-08\.md`/)

    // Fact layer remains 100% untouched
    assert.equal(readFileSync(factFile, 'utf8'), '# Facts\n- Owner works on whale-girl-bot\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dream silence contract: when Stage 2 drops all candidates, writes nothing and posts 0 feed entries', async () => {
  const dir = makeTmpDir()
  try {
    const feed = createFeedService({ rootDir: join(dir, 'feed') })
    const dream = createDreamService({ whaleHome: dir, feed })

    const res = await dream.runTwoStageDream({
      facts: {},
      diverge: async () => [{ perspective: 'blind-spot', title: 'Noise', body: 'Meh', refs: ['notes/2026-12-08.md'] }],
      critique: async ({ candidates }) => candidates.map((c) => ({ ...c, verdict: 'drop' })),
    })
    assert.equal(res.written, false)
    assert.equal(res.keptCount, 0)
    assert.equal(res.publishedEntry, null)
    assert.equal(feed.list().entries.length, 0)
    assert.equal(existsSync(join(dir, 'self', 'dreams')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('self HTTP contract: index, read/write SELF.md, and 409 conflict detection', async () => {
  const dir = makeTmpDir()
  try {
    const dream = createDreamService({ whaleHome: dir })

    // Initial write
    const rWrite = makeRes()
    await handleDreamHttp(
      { method: 'POST' },
      rWrite,
      new URL('http://127.0.0.1/whale/self/file'),
      { dream, readBody: async () => ({ path: 'SELF.md', content: '# About Me\n- Growing steadily\n' }) },
    )
    assert.equal(rWrite.status, 200)
    const hash1 = rWrite.json().hash

    // Index returns SELF.md
    const rIdx = makeRes()
    await handleDreamHttp(
      { method: 'GET' },
      rIdx,
      new URL('http://127.0.0.1/whale/self/index'),
      { dream, readBody: async () => ({}) },
    )
    assert.equal(rIdx.status, 200)
    assert.equal(rIdx.json().selfHash, hash1)

    // Stale hash -> 409 conflict
    const rConflict = makeRes()
    await handleDreamHttp(
      { method: 'POST' },
      rConflict,
      new URL('http://127.0.0.1/whale/self/file'),
      { dream, readBody: async () => ({ path: 'SELF.md', content: 'stale edit', expectedHash: 'wrong-hash' }) },
    )
    assert.equal(rConflict.status, 409)
    assert.equal(rConflict.json().conflict, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
