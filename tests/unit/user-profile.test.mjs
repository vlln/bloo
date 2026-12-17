import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserProfileService, handleUserProfileHttp } from 'whale-girl-bot/plugins/user-profile'
import * as userProfileAgent from 'whale-girl-bot/plugins/user-profile/agent'

// Valid 1x1 transparent PNG
const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

test('user-profile: CRUD, avatar persistence/cleanup, format validation, HTTP contract, and structured agent injection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-user-profile-'))
  try {
    const svc = createUserProfileService({ whaleHome: dir })

    // 1. Empty state
    const empty = svc.get()
    assert.deepEqual(empty, { name: '', hasAvatar: false, avatarDataUrl: null, updatedAt: null })

    // 2. Save name + PNG avatar
    const saved = svc.update({ name: '  Sam  ', avatarDataUrl: TINY_PNG_DATA_URL })
    assert.equal(saved.name, 'Sam')
    assert.equal(saved.hasAvatar, true)
    assert.ok(saved.avatarDataUrl?.startsWith('data:image/png;base64,'))
    assert.equal(existsSync(join(dir, 'profile.json')), true)
    assert.equal(existsSync(join(dir, 'avatar.png')), true)

    // 3. Reject non-image format
    assert.throws(() => svc.update({ avatarDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }), /Unsupported avatar/)

    // 4. Clear avatar preserves name
    const cleared = svc.update({ clearAvatar: true })
    assert.equal(cleared.name, 'Sam')
    assert.equal(cleared.hasAvatar, false)
    assert.equal(cleared.avatarDataUrl, null)
    assert.equal(existsSync(join(dir, 'avatar.png')), false)

    // 5. HTTP GET/POST contract
    const callHttp = async (method, body) => {
      let status = 0
      let raw = ''
      const handled = await handleUserProfileHttp(
        { method },
        { writeHead(s) { status = s }, end(t) { raw = t } },
        new URL('http://127.0.0.1/whale/profile'),
        { userProfile: svc, readBody: async () => body },
      )
      assert.equal(handled, true)
      return { status, json: JSON.parse(raw) }
    }
    const g = await callHttp('GET')
    assert.equal(g.status, 200)
    assert.equal(g.json.name, 'Sam')

    const p = await callHttp('POST', { name: 'Vlln', avatarDataUrl: TINY_PNG_DATA_URL })
    assert.equal(p.status, 200)
    assert.equal(p.json.name, 'Vlln')
    assert.equal(p.json.hasAvatar, true)

    const bad = await callHttp('POST', { avatarDataUrl: 'not-a-data-url' })
    assert.equal(bad.status, 400)

    // 6. Agent pre-step structured JSON injection (zero injection when unset)
    let preStepHandler = null
    const fakeCtx = {
      userProfile: svc,
      on(event, fn) {
        if (event === 'agent/pre-step') preStepHandler = fn
        return () => {}
      },
    }
    userProfileAgent.apply(fakeCtx)
    assert.ok(typeof preStepHandler === 'function')

    const fakeAgent = { id: 'head', session: { id: 's1', snapshotEvents: () => [], surface: { nodes: [] } } }
    const d1 = await preStepHandler({ agent: fakeAgent }, async () => ({ kind: 'enter', messages: [] }))
    assert.equal(d1.messages.length, 1)
    assert.equal(d1.messages[0].source.kind, 'whale:user-profile')
    assert.match(d1.messages[0].content[0].text, /<system-reminder kind="whale:user-profile" mode="snapshot">\n\{"name":"Vlln"\}\n<\/system-reminder>/)

    // Unset name emits nothing on a fresh session
    svc.update({ name: '' })
    const freshAgent = { id: 'head', session: { id: 's2', snapshotEvents: () => [], surface: { nodes: [] } } }
    const d2 = await preStepHandler({ agent: freshAgent }, async () => ({ kind: 'enter', messages: [] }))
    assert.equal(d2.messages.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
