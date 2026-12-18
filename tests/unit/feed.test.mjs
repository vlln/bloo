import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

test('feed contract: append, reverse paging, media/card, legacy proposal filter, unread cursor monotonicity, and cold reload', () => {
  const dir = makeTmpDir()
  try {
    let t = Date.parse('2026-12-08T01:00:00.000Z')
    const feed = createFeedService({ rootDir: dir, now: () => (t += 1000) })

    const e1 = feed.post({ author: 'whale', body: 'first thought' })
    const e2 = feed.post({
      author: 'whale',
      body: 'photo moment',
      media: [{ kind: 'image', url: 'https://example.com/a.png', alt: 'sunset' }],
    })
    const e3 = feed.post({
      author: 'whale',
      body: 'card moment',
      card: { card_id: 'crd_demo_1', mode: 'structured', title: '今日快讯', summary: '3 条热点' },
    })

    // Reverse chronological paging
    const p1 = feed.list({ limit: 2 })
    assert.deepEqual(p1.entries.map((e) => e.id), [e3.id, e2.id])
    assert.equal(p1.unreadCount, 3)
    assert.equal(p1.nextCursor, e2.id)

    const p2 = feed.list({ limit: 2, before: p1.nextCursor })
    assert.deepEqual(p2.entries.map((e) => e.id), [e1.id])
    assert.equal(p2.nextCursor, null)

    // Read cursor advances monotonically and is idempotent
    assert.equal(feed.markRead(e2.id).unreadCount, 1)
    assert.equal(feed.markRead(e1.id).unreadCount, 1) // never moves backwards
    assert.equal(feed.markRead().unreadCount, 0)

    // Cold reload restores entries, media, card, and readCursor from disk
    const reloaded = createFeedService({ rootDir: dir })
    assert.equal(reloaded.list().entries.length, 3)
    assert.equal(reloaded.unreadCount(), 0)
    assert.deepEqual(reloaded.get(e2.id).media, [{ kind: 'image', url: 'https://example.com/a.png', alt: 'sunset' }])
    assert.equal(reloaded.get(e3.id).card.title, '今日快讯')

    // Legacy proposal rows in entries.jsonl are filtered out of visible list and unreadCount
    const legacyProposal = JSON.stringify({
      id: 'fd_legacy_prop',
      ts: '2026-12-08T02:00:00.000Z',
      author: 'learning',
      kind: 'proposal',
      body: 'Old proposal',
      proposal: { draftId: 'drf_old', targetKind: 'skill', targetName: 'old', status: 'pending' },
    })
    writeFileSync(join(dir, 'entries.jsonl'), `${legacyProposal}\n`, { flag: 'a' })
    const reloadedWithLegacy = createFeedService({ rootDir: dir })
    assert.equal(reloadedWithLegacy.list().entries.length, 3)
    assert.equal(reloadedWithLegacy.unreadCount(), 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('feed HTTP contract: GET list and POST read', async () => {
  const dir = makeTmpDir()
  try {
    const feed = createFeedService({ rootDir: dir })
    const entry = feed.post({ author: 'whale', body: 'Hello Moments' })

    // GET /whale/feed
    const rGet = makeRes()
    const handledGet = await handleFeedHttp(
      { method: 'GET' },
      rGet,
      new URL('http://127.0.0.1/whale/feed?limit=10'),
      { feed, readBody: async () => ({}) },
    )
    assert.equal(handledGet, true)
    assert.equal(rGet.status, 200)
    assert.equal(rGet.json().entries.length, 1)
    assert.equal(rGet.json().unreadCount, 1)

    // POST /whale/feed/read
    const rRead = makeRes()
    const handledRead = await handleFeedHttp(
      { method: 'POST' },
      rRead,
      new URL('http://127.0.0.1/whale/feed/read'),
      { feed, readBody: async () => ({ entryId: entry.id }) },
    )
    assert.equal(handledRead, true)
    assert.equal(rRead.status, 200)
    assert.equal(rRead.json().unreadCount, 0)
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

test('feed like and image persist across reload and HTTP routes', async () => {
  const dir = makeTmpDir()
  try {
    const feed = createFeedService({ rootDir: dir })
    const entry = feed.post({
      author: 'whale',
      body: 'Short commentary.',
      image: 'https://example.com/cover.png',
    })
    assert.equal(entry.liked, false)
    assert.deepEqual(entry.media, [{ kind: 'image', url: 'https://example.com/cover.png' }])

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

    // Reload from disk and verify persisted
    const reloaded = createFeedService({ rootDir: dir })
    assert.equal(reloaded.get(entry.id).liked, true)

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
    const entry = feed.post({ author: 'whale', body: '关于记忆边界的联想' })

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
    assert.match(batch[0].content[0].text, /^<system-reminder from="channel\/feed" type="inbound" reply_to="whale:\/\/feed\/fd_[^"]+" title="关于记忆边界的联想" \/>$/)
    assert.equal(batch[1].content[0].text, '这个切入点很准，展开说说')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('M7.4 rich feed: archives local & dataUrl media to /gateway/feed-media/, owner posts skip unread dot, and card actions settle + update in place', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wgb-feed-m74-'))
  try {
    const events = []
    const feed = createFeedService({
      rootDir: join(dir, 'feed'),
      onUpdate: (ev) => events.push(ev),
    })

    // 1. Archive a local PNG file and a base64 dataUrl image
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    )
    const srcImg = join(dir, 'sample.png')
    writeFileSync(srcImg, tinyPng)

    const ownerPost = feed.post({
      author: 'owner',
      body: '今天的桌面截图',
      media: [
        { path: srcImg, alt: 'local' },
        { dataUrl: `data:image/png;base64,${tinyPng.toString('base64')}`, alt: 'pasted' },
      ],
    })
    assert.equal(ownerPost.author, 'owner')
    assert.equal(ownerPost.media.length, 2)
    assert.match(ownerPost.media[0].url, /^\/gateway\/feed-media\/fm_[a-z0-9_]+\.png$/)
    assert.match(ownerPost.media[1].url, /^\/gateway\/feed-media\/fm_[a-z0-9_]+\.png$/)
    // Owner's own post advances readCursor so unread stays 0
    assert.equal(feed.unreadCount(), 0)
    assert.equal(events.at(-1)?.surfaceEvent?.kind, 'post')

    // 2. Card entry: user action resolves card + emits surfaceEvent; card_update mutates in place
    const cardPost = feed.post({
      author: 'whale',
      body: '选一下今晚吃什么',
      card: {
        card_id: 'crd_feed_dinner',
        mode: 'form',
        title: '晚餐投票',
        status: 'open',
        actions: [{ id: 'ramen', label: '拉面' }],
      },
    })
    const acted = feed.applyCardAction(cardPost.id, { action: 'ramen', values: { spicy: 'medium' } })
    assert.equal(acted.card.status, 'resolved')
    assert.equal(acted.card.resolved_summary, '拉面')
    assert.deepEqual(acted.card.resolved_payload, { action: 'ramen', spicy: 'medium' })
    assert.equal(events.at(-1)?.surfaceEvent?.kind, 'card_action')

    const updated = feed.updateCard('crd_feed_dinner', { title: '晚餐已定：拉面' })
    assert.equal(updated.card.title, '晚餐已定：拉面')

    // Reload from disk verifies persistence
    const reloaded = createFeedService({ rootDir: join(dir, 'feed') })
    const fetched = reloaded.get(cardPost.id)
    assert.equal(fetched.card.title, '晚餐已定：拉面')
    assert.equal(fetched.card.status, 'resolved')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
