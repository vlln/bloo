import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply as applyFeed, createFeedService, handleFeedHttp } from 'whale-girl-bot/plugins/feed'
import { markInboundMessages } from 'whale-girl-bot/protocol/context-injection'
import { parseWhaleUri } from 'whale-girl-bot/protocol/whale-uri'

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'whale-feed-test-'))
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

test('feed contract: append, reverse paging, kind filter, unread cursor monotonicity, and cold reload', () => {
  const dir = makeTmpDir()
  try {
    let t = Date.parse('2026-12-08T01:00:00.000Z')
    const feed = createFeedService({ rootDir: dir, now: () => (t += 1000) })

    const e1 = feed.post({ kind: 'thought', author: 'whale', body: 'first thought' })
    const e2 = feed.post({ kind: 'dream', author: 'dream', title: 'pattern', body: 'dream insight', refs: ['notes/2026-12-08.md'] })
    const e3 = feed.post({
      kind: 'proposal',
      author: 'learning',
      title: 'Weekly digest skill',
      body: 'Draft ready',
      proposal: { draftId: 'drf_1', targetKind: 'skill', targetName: 'weekly-digest' },
    })

    // Reverse chronological paging
    const p1 = feed.list({ limit: 2 })
    assert.deepEqual(p1.entries.map((e) => e.id), [e3.id, e2.id])
    assert.equal(p1.unreadCount, 3)
    assert.equal(p1.nextCursor, e2.id)

    const p2 = feed.list({ limit: 2, before: p1.nextCursor })
    assert.deepEqual(p2.entries.map((e) => e.id), [e1.id])
    assert.equal(p2.nextCursor, null)

    // Kind filter
    const dreams = feed.list({ kind: 'dream' })
    assert.deepEqual(dreams.entries.map((e) => e.id), [e2.id])

    // Read cursor advances monotonically and is idempotent
    assert.equal(feed.markRead(e2.id).unreadCount, 1)
    assert.equal(feed.markRead(e1.id).unreadCount, 1) // never moves backwards
    assert.equal(feed.markRead().unreadCount, 0)

    // Cold reload restores entries and readCursor from disk
    const reloaded = createFeedService({ rootDir: dir })
    assert.equal(reloaded.list().entries.length, 3)
    assert.equal(reloaded.unreadCount(), 0)

    // Proposal status update persists across reload
    reloaded.updateProposalStatus(e3.id, { status: 'accepted', appliedPath: '/tmp/skills/weekly-digest/SKILL.md' })
    const reloaded2 = createFeedService({ rootDir: dir })
    const restored = reloaded2.get(e3.id)
    assert.equal(restored.proposal.status, 'accepted')
    assert.equal(restored.proposal.appliedPath, '/tmp/skills/weekly-digest/SKILL.md')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('feed HTTP contract: GET list, POST read, POST proposal delegates to learning and rejects invalid input', async () => {
  const dir = makeTmpDir()
  try {
    const feed = createFeedService({ rootDir: dir })
    const entry = feed.post({
      kind: 'proposal',
      author: 'whale',
      body: 'Propose skill',
      proposal: { draftId: 'drf_abc', targetKind: 'skill', targetName: 'demo-skill' },
    })

    // GET /whale/feed
    const rGet = makeRes()
    const handledGet = await handleFeedHttp(
      { method: 'GET' },
      rGet,
      new URL('http://127.0.0.1/whale/feed?limit=10'),
      { feed, learning: null, readBody: async () => ({}) },
    )
    assert.equal(handledGet, true)
    assert.equal(rGet.status, 200)
    assert.equal(rGet.json().entries.length, 1)
    assert.equal(rGet.json().unreadCount, 1)

    // POST /whale/feed/proposal without learning -> 503
    const r503 = makeRes()
    await handleFeedHttp(
      { method: 'POST' },
      r503,
      new URL('http://127.0.0.1/whale/feed/proposal'),
      { feed, learning: null, readBody: async () => ({ entryId: entry.id, decision: 'accept' }) },
    )
    assert.equal(r503.status, 503)

    // Invalid decision -> 400
    const r400 = makeRes()
    await handleFeedHttp(
      { method: 'POST' },
      r400,
      new URL('http://127.0.0.1/whale/feed/proposal'),
      { feed, learning: { accept: async () => ({}) }, readBody: async () => ({ entryId: entry.id, decision: 'maybe' }) },
    )
    assert.equal(r400.status, 400)

    // Accept via learning -> 200 and updates entry status
    const accepted = []
    const rOk = makeRes()
    await handleFeedHttp(
      { method: 'POST' },
      rOk,
      new URL('http://127.0.0.1/whale/feed/proposal'),
      {
        feed,
        learning: {
          accept: async (draftId) => {
            accepted.push(draftId)
            return { draftId, status: 'accepted', resolvedAt: '2026-12-08T02:00:00.000Z', appliedPath: '/skills/demo-skill/SKILL.md' }
          },
        },
        readBody: async () => ({ entryId: entry.id, decision: 'accept' }),
      },
    )
    assert.equal(rOk.status, 200)
    assert.deepEqual(accepted, ['drf_abc'])
    assert.equal(rOk.json().entry.proposal.status, 'accepted')
    assert.equal(feed.get(entry.id).proposal.status, 'accepted')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('whale://feed URI parses view and entry addresses', () => {
  assert.deepEqual(parseWhaleUri('whale://feed'), {
    kind: 'feed',
    id: null,
    path: [],
    anchor: null,
    uri: 'whale://feed',
  })
  assert.deepEqual(parseWhaleUri('whale://feed/fd_abc_123'), {
    kind: 'feed',
    id: 'fd_abc_123',
    path: [],
    anchor: null,
    uri: 'whale://feed/fd_abc_123',
  })
})

test('feed like, image, and preferences.md persist across reload and HTTP routes', async () => {
  const dir = makeTmpDir()
  try {
    const feed = createFeedService({ rootDir: dir })
    const entry = feed.post({
      kind: 'thought',
      author: 'whale',
      title: 'Visual post',
      body: 'Short commentary.',
      image: 'https://example.com/cover.png',
    })
    assert.equal(entry.liked, false)
    assert.equal(entry.image, 'https://example.com/cover.png')

    // Toggle like via HTTP
    const rLike = makeRes()
    await handleFeedHttp(
      { method: 'POST' },
      rLike,
      new URL('http://127.0.0.1/whale/feed/like'),
      { feed, learning: null, readBody: async () => ({ entryId: entry.id }) },
    )
    assert.equal(rLike.status, 200)
    assert.equal(rLike.json().entry.liked, true)

    // Save preferences via HTTP
    const rPrefs = makeRes()
    await handleFeedHttp(
      { method: 'POST' },
      rPrefs,
      new URL('http://127.0.0.1/whale/feed/preferences'),
      { feed, learning: null, readBody: async () => ({ content: 'Keep posts concise and skip fluff.' }) },
    )
    assert.equal(rPrefs.status, 200)

    // Reload from disk and verify both persisted
    const reloaded = createFeedService({ rootDir: dir })
    assert.equal(reloaded.get(entry.id).liked, true)
    assert.equal(reloaded.getPreferences().content.trim(), 'Keep posts concise and skip fluff.')

    // Owner comment via HTTP persists and emits unified surfaceEvent
    const emitted = []
    const feedWithEvents = createFeedService({ rootDir: dir, onUpdate: (d) => emitted.push(d) })
    const rCmt = makeRes()
    await handleFeedHttp(
      { method: 'POST' },
      rCmt,
      new URL('http://127.0.0.1/whale/feed/comment'),
      { feed: feedWithEvents, learning: null, readBody: async () => ({ entryId: entry.id, body: '帮我记一下这个思路' }) },
    )
    assert.equal(rCmt.status, 200)
    assert.equal(rCmt.json().comment.author, 'owner')
    assert.equal(emitted.some((e) => e.surfaceEvent?.surface === 'feed' && e.surfaceEvent?.kind === 'comment'), true)
    assert.equal(createFeedService({ rootDir: dir }).get(entry.id).comments.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('feed comments enter HEAD via unified whale:inbound + pure user words; likes stay passive', async () => {
  const dir = makeTmpDir()
  try {
    const listeners = new Map()
    const inbound = new Map()
    const resumed = []
    const prompted = []
    const ctx = {
      head: {
        get currentSessionId() { return 'whale-head-live' },
        noteInbound(requestId, channel, replyTo) {
          inbound.set(String(requestId), { channel, ...(replyTo ? { replyTo } : {}) })
        },
        takeInbound(requestId) {
          const hit = inbound.get(String(requestId))
          inbound.delete(String(requestId))
          return hit ?? null
        },
      },
      sessionController: {
        resume: async (args, signal) => {
          assert.ok(signal instanceof AbortSignal, 'resume must pass AbortSignal')
          resumed.push(args)
        },
        prompt: async (args, signal) => {
          assert.ok(signal instanceof AbortSignal, 'prompt must pass AbortSignal')
          prompted.push(args)
          return { accepted: true }
        },
      },
      on(event, fn) {
        const list = listeners.get(event) || []
        list.push(fn)
        listeners.set(event, list)
      },
      emit(event, payload) {
        for (const fn of listeners.get(event) || []) fn(payload)
      },
    }

    const feed = applyFeed(ctx, { rootDir: dir })
    const entry = feed.post({ kind: 'dream', author: 'dream', title: '关于记忆边界的联想', body: '正文' })

    // 1. Like stays passive (context injection only; never wakes HEAD).
    feed.toggleLike(entry.id, true)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(resumed.length, 0)
    assert.equal(prompted.length, 0)

    // 2. Owner comment calls head.noteInbound + prompts pure user words.
    feed.addComment(entry.id, { author: 'owner', body: '这个切入点很准，展开说说' })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(resumed.length, 1)
    assert.equal(prompted.length, 1)
    assert.equal(prompted[0].sessionId, 'whale-head-live')
    assert.match(prompted[0].requestId, /^gw-feed:cmt_/)
    assert.equal(prompted[0].content[0].text, '这个切入点很准，展开说说')

    // 3. markInboundMessages stamps a separate whale:inbound marker and leaves user words untouched.
    const batch = markInboundMessages(
      [{ source: { kind: 'user', rpcId: prompted[0].requestId }, content: prompted[0].content }],
      (id) => ctx.head.takeInbound(id),
    )
    assert.equal(batch.length, 2)
    assert.equal(batch[0].source.kind, 'whale:inbound')
    assert.equal(batch[0].source.channel, 'feed')
    assert.match(batch[0].content[0].text, /The next user message arrived via feed \(whale:\/\/feed\/fd_.* 「关于记忆边界的联想」\)\./)
    assert.equal(batch[1].content[0].text, '这个切入点很准，展开说说')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
