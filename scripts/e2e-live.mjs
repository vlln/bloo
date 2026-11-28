#!/usr/bin/env node
// Full-stack live E2E regression gate against the real Whale Girl.app + real dsh + real Gateway.
// Runs in a completely isolated temporary WHALE_ROOT (never touches real user data) and enforces:
//   1. Zero host.log errors & zero "did not activate" Cordis warnings
//   2. Real preset-whale instantiation via POST /gateway/inbound (catches dsh-tools schema & Cordis inject errors)
//   3. Live pet body_interaction wakes Agent (eventOnly=true) without polluting /gateway/history with [BodyInteraction]
//   4. All 13 host + gateway HTTP/SSE endpoints healthy (including /gateway/channels, /gateway/goals, /gateway/memory/cqrs)
//   5. Pure CQRS memory root (<DSH_HOME>/memory/{MEMORY.md, notes/, topics/}) initialized automatically
//   6. Clean isolated PID & temp directory teardown
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const appBin = resolve('app/src-tauri/target/release/bundle/macos/Whale Girl.app/Contents/MacOS/whale-girl-client')
if (!existsSync(appBin)) {
  console.error('Missing built Whale Girl.app binary:', appBin)
  process.exit(1)
}

const root = mkdtempSync(join(tmpdir(), 'whale-e2e-gate-'))
const child = spawn(appBin, [], {
  env: { ...process.env, WHALE_ROOT: root },
  detached: true,
  stdio: 'ignore',
})

function cleanup() {
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }, 1200)
}

async function waitForJson(filePath, timeoutMs = 60_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (existsSync(filePath)) {
      try { return JSON.parse(readFileSync(filePath, 'utf8')) } catch {}
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  return null
}

async function main() {
  try {
    const ui = await waitForJson(join(root, 'home', 'ui.json'), 60_000)
    const gw = await waitForJson(join(root, 'home', 'gateway.json'), 30_000)
    assert.ok(ui?.origin && ui?.secret, 'ui.json must boot with origin + secret')
    assert.ok(gw?.origin && gw?.secret, 'gateway.json must boot with origin + secret')
    await new Promise((r) => setTimeout(r, 2000))

    const hHeaders = { 'x-whale-secret': ui.secret }
    const gHeaders = { authorization: `Bearer ${gw.secret}` }

    const expect200 = async (label, url, headers = {}) => {
      const res = await fetch(url, { headers })
      const text = await res.text()
      assert.equal(res.status, 200, `${label} expected 200, got ${res.status}: ${text.slice(0, 200)}`)
      console.log(`  ✔ ${label} -> 200`)
      return JSON.parse(text)
    }

    // 1. Verify all Host + Gateway endpoints.
    const presence = await expect200('host /whale/presence', `${ui.origin}/whale/presence`, hHeaders)
    assert.equal(presence.doing?.state, 'idle', 'topbar doing-now must start idle')
    await expect200('host /whale/goals', `${ui.origin}/whale/goals`, hHeaders)
    const mem = await expect200('host /whale/memory/cqrs', `${ui.origin}/whale/memory/cqrs`, hHeaders)
    assert.ok(existsSync(join(root, 'dsh', 'memory', 'MEMORY.md')), 'MEMORY.md must be initialized under DSH_HOME/memory')
    assert.equal(mem.hot.overLimit, false)
    await expect200('host /whale/work/triggers', `${ui.origin}/whale/work/triggers`, hHeaders)
    await expect200('host /whale/work/usages', `${ui.origin}/whale/work/usages`, hHeaders)
    await expect200('gw /gateway/health', `${gw.origin}/gateway/health`)
    await expect200('gw /gateway/channels', `${gw.origin}/gateway/channels`, gHeaders)
    await expect200('gw /gateway/goals', `${gw.origin}/gateway/goals`, gHeaders)
    await expect200('gw /gateway/memory/cqrs', `${gw.origin}/gateway/memory/cqrs`, gHeaders)
    await expect200('gw /gateway/work', `${gw.origin}/gateway/work?after=0`, gHeaders)

    // 2. Verify real SSE streams (web & desktop:pet).
    for (const ch of ['web', 'desktop:pet']) {
      const ac = new AbortController()
      setTimeout(() => ac.abort(), 3000)
      const res = await fetch(`${gw.origin}/gateway/stream?channelId=${encodeURIComponent(ch)}`, { signal: ac.signal, headers: gHeaders })
      assert.equal(res.status, 200, `SSE ${ch} must return 200`)
      const reader = res.body.getReader()
      const { value } = await reader.read()
      ac.abort()
      assert.match(new TextDecoder().decode(value || new Uint8Array()), /event: ready/)
      console.log(`  ✔ SSE [${ch}] -> 200 ready`)
    }

    // 3. Trigger real preset-whale instantiation (catches dsh-tools schema & Cordis inject errors).
    // In an isolated root without API key, prompt may return 503 only for missing model/auth, NEVER for tool/inject errors!
    const inboundRes = await fetch(`${ui.origin}/whale/hyperagent/inbound`, {
      method: 'POST',
      headers: { ...hHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'e2e-ping-1', channelId: 'web', text: 'ping' }),
    })
    const inboundBody = await inboundRes.text()
    assert.notEqual(inboundRes.status, 500, `Unexpected HTTP 500 on inbound: ${inboundBody}`)
    assert.doesNotMatch(
      inboundBody,
      /must declare output|without inject|cannot get property|service .* has been registered|order must be|prompt context|head-agent|persona-whale/i,
      `Preset tool/inject/context error: ${inboundBody}`,
    )
    const headPath = join(root, 'dsh', 'head.json')
    assert.ok(existsSync(headPath), 'head.json must be created on boot/inbound')
    const headJson = JSON.parse(readFileSync(headPath, 'utf8'))
    assert.ok(headJson.currentSessionId?.startsWith('whale-head-'), `HEAD sessionId must be whale-head-*, got ${headJson.currentSessionId}`)
    const wsPath = join(root, 'dsh', 'storages', 'workspace.json')
    const wsJson = existsSync(wsPath) ? JSON.parse(readFileSync(wsPath, 'utf8')) : null
    assert.ok(wsJson?.global?.pinnedSessionIds?.includes(headJson.currentSessionId), 'HEAD session must be pinned in workspace.json')
    console.log(`  ✔ preset-whale instantiation + HEAD (${headJson.currentSessionId}) attached & pinned -> HTTP ${inboundRes.status}`)

    // 4. Live pet interaction wakes Agent (eventOnly=true) without polluting /gateway/history.
    const petRes = await fetch(`${gw.origin}/gateway/body/interaction`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'pet', tier: 'agent', surfaceId: 'desktop:pet', zone: 'head', durationMs: 1400 }),
    })
    assert.equal(petRes.status, 200)
    const petJson = await petRes.json()
    assert.equal(petJson.handled, 'agent_inbound')
    assert.equal(petJson.inbound?.reply?.eventOnly, true)
    const hist = await expect200('gw /gateway/history', `${gw.origin}/gateway/history`, gHeaders)
    assert.equal(
      (hist.items || []).some((i) => typeof i.text === 'string' && (i.text.includes('[BodyInteraction]') || i.text.includes('[Event:'))),
      false,
      'history must never contain synthetic [BodyInteraction] or [Event:] messages',
    )
    console.log('  ✔ pet body_interaction -> agent woken (eventOnly) + 0 history pollution')

    // 4.5 Verify /gateway/status, channel capabilities, pet cue action, and approval endpoint.
    const statusJson = await expect200('gw /gateway/status', `${gw.origin}/gateway/status`, gHeaders)
    assert.ok(Array.isArray(statusJson.channels) && Array.isArray(statusJson.workers), '/gateway/status must return channels & workers')
    const petCh = statusJson.channels.find((c) => c.id === 'pet')
    assert.ok(petCh && Array.isArray(petCh.capabilities) && petCh.capabilities.includes('cue'), 'pet channel must declare cue capability')
    const actRes = await fetch(`${gw.origin}/gateway/action`, {
      method: 'POST',
      headers: { ...gHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ channelId: 'pet', action: 'cue', params: { mood: 'happy' } }),
    })
    assert.equal(actRes.status, 200)
    const actJson = await actRes.json()
    assert.equal(actJson.ok, true, 'pet cue action must succeed')
    const apprRes = await fetch(`${gw.origin}/gateway/approval/e2e-1`, {
      method: 'POST',
      headers: { ...gHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approved' }),
    })
    assert.equal(apprRes.status, 200)
    console.log('  ✔ /gateway/status, pet cue action & /gateway/approval/:id -> 200 OK')

    // 5. Verify installed preset-whale bundle includes persona-whale/agent, tool-web(fetch: true), skill-filesystem(includeDefaultRoots: true).
    const patchPath = join(root, 'dsh', 'profiles', 'whale-day', 'node_modules', 'whale-girl-bot', 'cordis.patch.yml')
    if (existsSync(patchPath)) {
      const patchRaw = readFileSync(patchPath, 'utf8')
      assert.match(patchRaw, /default:\s*whale/, 'agent-preset-registry default must be whale')
      assert.match(patchRaw, /whale-girl-bot\/plugins\/persona-whale\/agent/, 'preset-whale must mount persona-whale/agent')
      assert.match(patchRaw, /fetch:\s*true/, 'preset-whale tool-web must enable fetch: true')
      assert.match(patchRaw, /includeDefaultRoots:\s*true/, 'preset-whale skill-filesystem must use includeDefaultRoots: true')
      console.log('  ✔ installed cordis.patch.yml -> persona-whale/agent + tool-web(fetch) + skill-filesystem(defaultRoots)')
    }

    // 6. Inspect host.log for zero errors and zero pending/inactive plugin warnings.
    const hostLog = existsSync(join(root, 'host.log')) ? readFileSync(join(root, 'host.log'), 'utf8') : ''
    const badLines = hostLog.split('\n').filter((l) => /error|exception|did not activate|cannot access|must declare output|has been registered/i.test(l))
    assert.equal(badLines.length, 0, `host.log has errors/warnings:\n${badLines.join('\n')}`)
    console.log('  ✔ host.log -> 0 errors, 0 pending plugin warnings')

    console.log('\nALL LIVE E2E GATE CHECKS PASSED!')
  } finally {
    cleanup()
    await new Promise((r) => setTimeout(r, 1500))
    rmSync(root, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('\nLIVE E2E GATE FAILED:', err?.message || err)
  process.exit(1)
})
