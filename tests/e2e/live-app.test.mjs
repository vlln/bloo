// L3 Live Full-Stack E2E Test: launches an isolated real Whale Girl.app (Tauri + dsh + Gateway)
// and verifies real end-to-end runtime behavior with ZERO static config grep anti-patterns.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { offersTool, pendingUserText, startScriptedModel } from './scripted-model.mjs'

const REPO = resolve(new URL('../..', import.meta.url).pathname)
const BUILT_APP = join(REPO, 'app/src-tauri/target/release/bundle/macos/Bloo.app')
// The app under test is a copy outside the repository: launched from `target/`, Node would
// resolve missing runtime packages from the repo's dev links and hide a broken bundle.
// The copy lives under the tmp dir's real path: Tauri refuses to resolve its resource dir
// for an executable reached through a symlink (macOS /var → /private/var).
const OUTSIDE = mkdtempSync(join(realpathSync(tmpdir()), 'whale-e2e-app-'))
const APP_COPY = join(OUTSIDE, 'Bloo.app')
const APP_BIN = join(APP_COPY, 'Contents/MacOS/whale-girl-client')
const APP_TGZ = join(APP_COPY, 'Contents/Resources/plugins/whale-girl-bot.tgz')
// Short idle window so the heartbeat routine fires within the test (production default: 30 min).
const E2E_ENV = { WHALE_HEARTBEAT_IDLE_MS: '15000' }

async function waitForFile(path, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      try {
        const raw = readFileSync(path, 'utf8').trim()
        if (raw) return JSON.parse(raw)
      } catch {
        // File still being written.
      }
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error(`Timed out waiting for ${path}`)
}

async function expect200(label, url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8_000) })
  const text = await res.text()
  assert.equal(res.status, 200, `${label} expected 200, got ${res.status}: ${text.slice(0, 300)}`)
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

test('live isolated Whale Girl.app boots cleanly with whale HEAD pinned, dsh_head history, pure pet events, and zero host errors', async (t) => {
  assert.ok(existsSync(BUILT_APP), `Built app missing: ${BUILT_APP}`)
  execFileSync('ditto', [BUILT_APP, APP_COPY])
  t.after(() => rmSync(OUTSIDE, { recursive: true, force: true }))
  assert.ok(!APP_BIN.startsWith(REPO), 'the app under test runs outside the repository')

  const root = mkdtempSync(join(tmpdir(), 'whale-e2e-live-'))
  const child = spawn(APP_BIN, [], {
    env: { ...process.env, ...E2E_ENV, WHALE_ROOT: root },
    stdio: 'ignore',
    detached: true,
  })
  t.after(async () => {
    try { process.kill(-child.pid, 'SIGTERM') } catch {}
    await new Promise((r) => setTimeout(r, 1500))
    rmSync(root, { recursive: true, force: true })
  })

  async function waitForEndpoints(file, timeoutMs = 45_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (existsSync(file)) {
        try {
          const parsed = JSON.parse(readFileSync(file, 'utf8'))
          if (parsed?.host?.secret && parsed?.gateway?.secret) return parsed
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error(`Timed out waiting for host+gateway in ${file}`)
  }

  const endpoints = await waitForEndpoints(join(root, 'runtime', 'endpoints.json'))
  const ui = endpoints.host
  const gw = endpoints.gateway
  const hHeaders = { 'x-whale-secret': ui.secret }
  const gHeaders = { authorization: `Bearer ${gw.secret}` }

  // 1. Core host & gateway endpoints respond 200.
  await expect200('host /whale/presence', `${ui.origin}/whale/presence`, hHeaders)
  await expect200('host /whale/matters', `${ui.origin}/whale/matters`, hHeaders)
  await expect200('host /whale/memory/cqrs', `${ui.origin}/whale/memory/cqrs`, hHeaders)
  await expect200('gw /gateway/health', `${gw.origin}/gateway/health`)
  await expect200('gw /gateway/channels', `${gw.origin}/gateway/channels`, gHeaders)
  await expect200('gw /gateway/host/matters', `${gw.origin}/gateway/host/matters`, gHeaders)
  await expect200('gw /gateway/memory/cqrs', `${gw.origin}/gateway/memory/cqrs`, gHeaders)

  // 2. SSE streams for desktop & pet both connect cleanly.
  for (const ch of ['web', 'desktop:pet']) {
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 3000)
    const res = await fetch(`${gw.origin}/gateway/stream?channelId=${encodeURIComponent(ch)}`, { signal: ac.signal, headers: gHeaders })
    assert.equal(res.status, 200)
    const { value } = await res.body.getReader().read()
    ac.abort()
    assert.match(new TextDecoder().decode(value || new Uint8Array()), /event: ready/)
  }

  // 3. Real preset-whale HEAD session created, attached, pinned, and header confirms agentPreset === 'whale'.
  const inboundRes = await fetch(`${ui.origin}/whale/hyperagent/inbound`, {
    method: 'POST',
    headers: { ...hHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'e2e-ping-1', channelId: 'web', text: 'ping' }),
  })
  const inboundBody = await inboundRes.text()
  assert.notEqual(inboundRes.status, 500, `Unexpected HTTP 500: ${inboundBody}`)
  assert.doesNotMatch(
    inboundBody,
    /must declare output|without inject|cannot get property|service .* has been registered|order must be|prompt context|head-agent|persona-whale/i,
    `Preset runtime error: ${inboundBody}`,
  )

  const headJson = await waitForFile(join(root, 'dsh', 'head.json'), 10_000)
  assert.match(String(headJson.currentSessionId || ''), /^whale-(?:head-)?\d{8}-\d{6}/, `Expected whale-<stamp> session, got ${headJson.currentSessionId}`)
  const wsJson = JSON.parse(readFileSync(join(root, 'dsh', 'storages', 'workspace.json'), 'utf8'))
  assert.ok(wsJson.global.pinnedSessionIds.includes(headJson.currentSessionId), 'HEAD session must be pinned in workspace.json')

  // Verify the actual persisted dsh session header recorded agentPreset: "whale" (not "standard").
  const wsDir = Object.values(wsJson.tables.workspaces)[0].path
  const encodedWs = wsDir.replace(/[^A-Za-z0-9]/g, '-')
  const sessionZst = join(root, 'dsh', 'sessions', `-${encodedWs}--`, headJson.currentSessionId, 'session.v4.jsonl.zstd')
  if (existsSync(sessionZst)) {
    const firstLine = zstdDecompressSync(readFileSync(sessionZst)).toString('utf8').split('\n')[0]
    const header = JSON.parse(firstLine)
    assert.equal(header.agentPreset, 'whale', 'HEAD session must persist agentPreset === "whale"')
  }

  // 4. Single-source-of-truth history (source === 'dsh_head', no .gateway-timeline.jsonl on disk) + pure pet events.
  const petRes = await fetch(`${gw.origin}/gateway/body/interaction`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...gHeaders },
    body: JSON.stringify({ kind: 'pet', tier: 'agent', surfaceId: 'desktop:pet', zone: 'head', durationMs: 1400 }),
  })
  assert.equal(petRes.status, 200)
  const petJson = await petRes.json()
  assert.equal(petJson.handled, 'agent_inbound')
  assert.equal(petJson.inbound?.reply?.eventOnly, true)

  const hist = await expect200('gw /gateway/history', `${gw.origin}/gateway/history`, gHeaders)
  assert.equal(hist.source, 'dsh_head', '/gateway/history must project from dsh_head')
  assert.equal(existsSync(join(root, 'home', '.gateway-timeline.jsonl')), false, 'Gateway must not write .gateway-timeline.jsonl')
  assert.equal(
    (hist.items || []).some((i) => typeof i.text === 'string' && (i.text.includes('[BodyInteraction]') || i.text.includes('[Event:'))),
    false,
    'history must never contain synthetic event messages',
  )

  // 5. /gateway/status, pet cue action & /gateway/approval/:id.
  const statusJson = await expect200('gw /gateway/status', `${gw.origin}/gateway/status`, gHeaders)
  const petCh = statusJson.channels.find((c) => c.id === 'pet')
  assert.ok(petCh?.capabilities?.includes('cue'), 'pet channel must declare cue capability')
  assert.ok(petCh.capabilities.includes('cue_status'), 'pet channel must expose cue receipts')
  const actRes = await fetch(`${gw.origin}/gateway/action`, {
    method: 'POST',
    headers: { ...gHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ channelId: 'pet', action: 'cue', params: { mood: 'happy' } }),
  })
  assert.equal(actRes.status, 200)
  assert.equal((await actRes.json()).ok, true)
  const apprRes = await fetch(`${gw.origin}/gateway/approval/e2e-1`, {
    method: 'POST',
    headers: { ...gHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'allowed-once' }),
  })
  assert.equal(apprRes.status, 200)

  // 5.5 Verify single-exit zero-echo SSE routing & approval_request SSE broadcast.
  const webAc = new AbortController()
  const petAc = new AbortController()
  const webFrames = []
  const petFrames = []
  const pump = async (url, ac, out) => {
    try {
      const r = await fetch(url, { signal: ac.signal, headers: gHeaders })
      const reader = r.body.getReader()
      const dec = new TextDecoder()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        out.push(dec.decode(value))
      }
    } catch {}
  }
  const pWeb = pump(`${gw.origin}/gateway/stream?channelId=web`, webAc, webFrames)
  const pPet = pump(`${gw.origin}/gateway/stream?channelId=desktop%3Apet`, petAc, petFrames)
  await new Promise((r) => setTimeout(r, 250))

  // Publish an outbound message targeted exclusively to 'web' (desktop) -> pet SSE must NEVER receive it.
  await fetch(`${gw.origin}/gateway/outbound`, {
    method: 'POST',
    headers: { ...gHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ targetChannelId: 'web', text: 'SINGLE-EXIT-DESKTOP-ONLY' }),
  })
  // Broadcast an approval_request -> desktop SSE must receive it.
  await fetch(`${gw.origin}/gateway/approval/present`, {
    method: 'POST',
    headers: { ...gHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'e2e-appr-99', tool: 'bash', summary: 'Run rm check' }),
  })
  await new Promise((r) => setTimeout(r, 300))
  webAc.abort()
  petAc.abort()
  await Promise.all([pWeb, pPet])

  const webText = webFrames.join('')
  const petText = petFrames.join('')
  assert.match(webText, /SINGLE-EXIT-DESKTOP-ONLY/, 'desktop SSE must receive web-targeted outbound')
  assert.doesNotMatch(petText, /SINGLE-EXIT-DESKTOP-ONLY/, 'pet SSE must NOT echo web-targeted outbound')
  assert.match(webText, /event: approval_request[\s\S]*e2e-appr-99/, 'desktop SSE must receive approval_request card')

  // 5.8 Verify native DSH webserver /whale-debug/* full user workflows (not just HTTP 200 probes):
  //     CSRF guard + memory.appendNote + routine.run ledger + goal.create/done sandbox grant +
  //     approval.test/resolve with real cross-process source='gateway' events in /whale-debug/events.
  const dshOrigin = new URL(ui.url).origin
  const dbgHeaders = { 'x-whale-debug': '1', 'content-type': 'application/json' }
  const dbgAction = async (action, params = {}) => {
    const res = await fetch(`${dshOrigin}/whale-debug/action`, {
      method: 'POST',
      headers: dbgHeaders,
      body: JSON.stringify({ action, params }),
    })
    const body = await res.json()
    assert.equal(res.status, 200, `/whale-debug/action ${action} failed: ${JSON.stringify(body)}`)
    assert.equal(body.ok, true, `/whale-debug/action ${action} returned ok=false: ${JSON.stringify(body)}`)
    return body
  }

  const dbgDenied = await fetch(`${dshOrigin}/whale-debug/events/clear`, { method: 'POST' })
  assert.equal(dbgDenied.status, 403, '/whale-debug POST without x-whale-debug header must be rejected')

  // Workflow A: save MEMORY.md + append a daily note & trigger memory:capture -> verify real persistence + routine ledger entry.
  await dbgAction('memory.saveHot', { content: '# MEMORY\n\n- [fact] E2E-HOT-SAVE-88\n' })
  await dbgAction('memory.appendNote', { kind: 'fact', text: 'E2E-NOTE-CHECK-77' })
  await dbgAction('routine.run', { key: 'memory:capture' })

  // Workflow B: create a Matter via real gateway->host route -> verify persistence -> mark done.
  const createMatterRes = await fetch(`${gw.origin}/gateway/host/matters/create`, {
    method: 'POST',
    headers: { ...gHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'E2E Live Matter' }),
  })
  const createdMatterBody = await createMatterRes.json()
  assert.equal(createMatterRes.status, 200, `matters/create failed: ${JSON.stringify(createdMatterBody)}`)
  const createdMatterId = createdMatterBody.item?.id
  assert.ok(createdMatterId, 'matters/create must return item.id')

  // Workflow C: trigger test approval card -> verify pending state -> resolve -> verify cross-process gateway events.
  const dbgApprRes = await dbgAction('approval.test', { tool: 'bash', summary: 'E2E bidirectional approval check' })
  const testApprId = dbgApprRes.result?.id
  assert.ok(testApprId, 'approval.test must return approval id')
  await new Promise((r) => setTimeout(r, 250))

  const dbgMid = await expect200('dsh /whale-debug/state (mid)', `${dshOrigin}/whale-debug/state`)
  assert.match(String(dbgMid.memory.hot?.content || ''), /E2E-HOT-SAVE-88/, 'memory.saveHot must persist to MEMORY.md')
  assert.ok(dbgMid.memory.notes.some((n) => String(n.content || '').includes('E2E-NOTE-CHECK-77')), 'memory.appendNote must persist to daily notes')
  assert.ok(dbgMid.memory.runs.some((r) => r.key === 'memory:capture' && typeof r.durationMs === 'number'), 'routine.run must appear in memory.runs ledger')
  const mattersMid = await expect200('gw /gateway/host/matters (mid)', `${gw.origin}/gateway/host/matters`, gHeaders)
  assert.ok((mattersMid.matters || []).some((m) => m.id === createdMatterId && m.status !== 'done'), 'matters/create must persist active matter')
  assert.ok(dbgMid.gateway.pendingApprovals.some((a) => a.id === testApprId), 'approval.test must appear in pendingApprovals')

  await dbgAction('approval.resolve', { id: testApprId, decision: 'allowed-once' })
  const doneMatterRes = await fetch(`${gw.origin}/gateway/host/matters/update`, {
    method: 'POST',
    headers: { ...gHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ id: createdMatterId, status: 'done' }),
  })
  assert.equal(doneMatterRes.status, 200, 'matters/update done must succeed')
  await new Promise((r) => setTimeout(r, 250))

  const dbgAfter = await expect200('dsh /whale-debug/state (after)', `${dshOrigin}/whale-debug/state`)
  assert.equal(dbgAfter.gateway.pendingApprovals.length, 0, 'approval.resolve must clear pendingApprovals')
  const mattersAfter = await expect200('gw /gateway/host/matters (after)', `${gw.origin}/gateway/host/matters`, gHeaders)
  assert.ok((mattersAfter.matters || []).some((m) => m.id === createdMatterId && m.status === 'done'), 'matters/update must mark matter done')

  // Verify /whale-debug/events SSE snapshot contains real cross-process events (host + gateway).
  const dbgSseAc = new AbortController()
  setTimeout(() => dbgSseAc.abort(), 3000)
  const dbgSseRes = await fetch(`${dshOrigin}/whale-debug/events`, { signal: dbgSseAc.signal })
  assert.equal(dbgSseRes.status, 200)
  const { value: dbgChunk } = await dbgSseRes.body.getReader().read()
  dbgSseAc.abort()
  const dbgSseText = new TextDecoder().decode(dbgChunk || new Uint8Array())
  assert.match(dbgSseText, /event: snapshot/)
  assert.match(dbgSseText, /"source":"gateway"[\s\S]*gateway:approval_request/, 'Gateway POST bridge must forward real gateway:approval_request events into /whale-debug/events')
  assert.match(dbgSseText, /"source":"gateway"[\s\S]*gateway:approval_resolved/, 'Gateway POST bridge must forward real gateway:approval_resolved events into /whale-debug/events')

  // Workflow D: pet.cue + pet.interact + head.rotate -> verify pinning swap (new pinned, old unpinned).
  await dbgAction('pet.cue', { mood: 'happy', text: 'E2E cue test' })
  await dbgAction('pet.interact', { kind: 'pet', zone: 'head' })
  const prevHeadId = headJson.currentSessionId
  const rotRes = await dbgAction('head.rotate', { reason: 'e2e_test' })
  const rotatedHeadId = rotRes.result?.nextSessionId
  assert.match(String(rotatedHeadId || ''), /^whale-\d{8}-\d{6}-[0-9a-f]{4}$/, 'head.rotate must create a new whale-<stamp>-<suffix> session')
  assert.notEqual(rotatedHeadId, prevHeadId, 'head.rotate must advance to a new sessionId')
  await new Promise((r) => setTimeout(r, 400))
  const wsAfterRotate = JSON.parse(readFileSync(join(root, 'dsh', 'storages', 'workspace.json'), 'utf8'))
  assert.ok(wsAfterRotate.global.pinnedSessionIds.includes(rotatedHeadId), 'rotated HEAD must be pinned in workspace.json')
  assert.ok(!wsAfterRotate.global.pinnedSessionIds.includes(prevHeadId), 'previous HEAD must be unpinned after rotation')

  // 5.9 M3/M4 surfaces on the real stack: agent list + routine switch, HEAD context read, @ mention anchors, heartbeat.
  const gPost = (path, body) => fetch(`${gw.origin}${path}`, {
    method: 'POST', headers: { ...gHeaders, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const agents = await expect200('gw /gateway/agents', `${gw.origin}/gateway/agents`, gHeaders)
  assert.deepEqual(
    agents.agents.filter((a) => a.kind !== 'worker').map((a) => [a.id, a.kind, a.title]).sort((a, b) => a[0].localeCompare(b[0])),
    [['dream', 'system', '做梦反思'], ['head', 'head', ''], ['learning', 'system', '持续学习'], ['memory', 'system', '记忆整理']],
    'the agent list is HEAD plus the Agents that routines name',
  )
  const memAgent = await expect200('gw /gateway/agents/detail?id=memory', `${gw.origin}/gateway/agents/detail?id=memory`, gHeaders)
  assert.deepEqual(Object.fromEntries(memAgent.wakeups.map((w) => [w.key, w.title])), { 'memory:capture': '记忆即时沉淀', 'memory:semantic': '记忆每日整理' }, 'routine titles come from host registration')
  const headAgent = await expect200('gw /gateway/agents/detail?id=head', `${gw.origin}/gateway/agents/detail?id=head`, gHeaders)
  assert.deepEqual(headAgent.wakeups.map((w) => w.id), ['messages', 'routine:heartbeat', 'schedules', 'worker-reports'])
  assert.equal((await gPost('/gateway/routines/toggle', { key: 'memory:semantic', enabled: false })).status, 200)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'dsh', 'routines.json'), 'utf8')).disabled, ['memory:semantic'], 'routine switch persists under DSH_HOME')
  const memOff = await expect200('gw /gateway/agents/detail (off)', `${gw.origin}/gateway/agents/detail?id=memory`, gHeaders)
  assert.equal(memOff.wakeups.find((w) => w.key === 'memory:semantic').enabled, false)
  assert.equal((await gPost('/gateway/routines/toggle', { key: 'memory:semantic', enabled: true })).status, 200)
  assert.equal((await gPost('/gateway/routines/toggle', { key: 'nope', enabled: true })).status, 404)

  const headNow = JSON.parse(readFileSync(join(root, 'dsh', 'head.json'), 'utf8')).currentSessionId
  const ctxRead = await expect200('gw /gateway/head/context', `${gw.origin}/gateway/head/context`, gHeaders)
  assert.equal(ctxRead.sessionId, headNow, '/gateway/head/context reads the current HEAD session')
  assert.equal(typeof ctxRead.tokenUsage?.outputTokens, 'number', 'token meter projection reached through sessionController.projections')

  // 5.95 M5 surfaces on the real stack: Feed & Self-Memory routes pass through /gateway/host/* cleanly.
  const feedRes = await expect200('gw /gateway/host/feed', `${gw.origin}/gateway/host/feed`, gHeaders)
  assert.equal(feedRes.ok, true)
  assert.ok(Array.isArray(feedRes.entries), 'feed list is an array')
  const selfWrite = await gPost('/gateway/host/self/file', { path: 'SELF.md', content: '# Self\n- E2E verified\n' })
  assert.equal(selfWrite.status, 200)
  const selfIndex = await expect200('gw /gateway/host/self/index', `${gw.origin}/gateway/host/self/index`, gHeaders)
  assert.match(selfIndex.selfContent, /E2E verified/, 'SELF.md persists under WHALE_HOME/self/ without touching memory/')
  assert.equal(existsSync(join(root, 'home', 'self', 'SELF.md')), true)

  // No model credentials in this instance: the turn fails for real, and DSH's verdict must
  // reach the main-window stream as a turn_fact (the client's only error source).
  const factAbort = new AbortController()
  const streamedFacts = []
  const factReading = (async () => {
    const res = await fetch(`${gw.origin}/gateway/stream?channelId=web`, { headers: gHeaders, signal: factAbort.signal })
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''
    for (;;) {
      const { value, done } = await reader.read(); if (done) break
      buf += dec.decode(value)
      for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2)
        if (/^event: turn_fact$/m.test(block)) streamedFacts.push(JSON.parse(/^data: (.*)$/m.exec(block)[1]))
      }
    }
  })().catch(() => {})
  await new Promise((r) => setTimeout(r, 1500))
  const mention = '看下 @[E2E 目标](whale://goal/g_e2e) 和 @[核心记忆](</tmp/with space/MEMORY.md>)'
  const sent = await gPost('/gateway/inbound', { channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: mention })
  assert.equal(sent.status, 200)
  const sentBody = await sent.json()
  assert.ok(Number.isSafeInteger(sentBody.factSeq) && typeof sentBody.factEpoch === 'string', 'the accepted message carries the fact cursor it is pending on')
  let anchored = null
  for (let i = 0; i < 30 && !anchored; i += 1) {
    const h = await expect200('gw /gateway/history (mention)', `${gw.origin}/gateway/history`, gHeaders)
    anchored = (h.items || []).find((it) => it.kind === 'inbound' && it.text === mention)
    if (!anchored) await new Promise((r) => setTimeout(r, 500))
  }
  assert.ok(anchored, '@ mention reaches HEAD verbatim')
  assert.equal(anchored.ref?.sessionId, headNow, 'history anchors the message to its HEAD session')
  assert.ok(Number.isSafeInteger(anchored.ref?.seq), 'history anchors the message to its event seq')
  const failedHere = () => streamedFacts.find((f) => f.kind === 'error' && f.sessionId === headNow)
  for (let i = 0; i < 40 && !failedHere(); i += 1) await new Promise((r) => setTimeout(r, 500))
  factAbort.abort(); await factReading
  const failed = failedHere()
  assert.ok(failed, `the failed turn reaches the client stream as turn_fact (got ${JSON.stringify(streamedFacts)})`)
  assert.equal(failed.source, 'turn')
  assert.ok(failed.message && failed.message.length > 0, 'DSH\'s failure message is relayed verbatim')
  assert.ok(failed.seq > sentBody.factSeq, 'the failure settles the pending message')
  const started = streamedFacts.find((f) => f.kind === 'started' && f.sessionId === headNow && f.seq > sentBody.factSeq)
  assert.ok(started && started.seq < failed.seq, 'the HEAD turn start is a fact too, before its end')
  // An attachment by path goes into DSH's own attachment store (file uploads, staged for
  // the HEAD session) and the message cites it; the replay shows it as a served file.
  const attachPath = join(root, 'e2e attach.txt')
  writeFileSync(attachPath, 'attachment body')
  const attached = await gPost('/gateway/inbound', { channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: '', files: [{ name: 'e2e attach.txt', pathOrUrl: attachPath }] })
  assert.equal(attached.status, 200, `file-only message accepted: ${await attached.clone().text()}`)
  let attachedItem = null
  for (let i = 0; i < 30 && !attachedItem; i += 1) {
    const h = await expect200('gw /gateway/history (attachment)', `${gw.origin}/gateway/history`, gHeaders)
    attachedItem = (h.items || []).find((it) => it.kind === 'inbound' && (it.blocks || []).some((b) => b.name === 'e2e attach.txt'))
    if (!attachedItem) await new Promise((r) => setTimeout(r, 500))
  }
  assert.ok(attachedItem, 'the attachment shows on his message in the replay')
  const fileBlock = attachedItem.blocks.find((b) => b.name === 'e2e attach.txt')
  assert.ok(fileBlock.pathOrUrl.startsWith(join(root, 'dsh', 'attachments')), `served from the DSH attachment store, got ${fileBlock.pathOrUrl}`)
  assert.equal(readFileSync(fileBlock.pathOrUrl, 'utf8'), 'attachment body')
  // 「文件」: one entry per send, as in a chat file list; both sends share DSH's one copy.
  assert.equal((await gPost('/gateway/inbound', { channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: '', files: [{ name: 'e2e attach.txt', pathOrUrl: attachPath }] })).status, 200)
  let sends = []
  for (let i = 0; i < 30 && sends.length < 2; i += 1) {
    const listed = await expect200('gw /gateway/library/list (attachments)', `${gw.origin}/gateway/library/list?source=attachments&dir=`, gHeaders)
    sends = listed.entries.filter((e) => e.title === 'e2e attach.txt')
    if (sends.length < 2) await new Promise((r) => setTimeout(r, 500))
  }
  assert.equal(sends.length, 2, 'each send is its own entry in 「文件」')
  assert.deepEqual(sends.map((e) => [e.origin, e.type]), [['received', 'text'], ['received', 'text']])
  assert.equal(sends[0].absPath, sends[1].absPath, 'both point at the one read-only copy')
  const details = []
  for (const send of sends) {
    details.push(await expect200('gw /gateway/library/read (attachment)', `${gw.origin}/gateway/library/read?source=attachments&path=${encodeURIComponent(send.path)}`, gHeaders))
  }
  assert.ok(details.every((d) => d.content === 'attachment body'))
  const refs = details.map((d) => d.origins[0].ref)
  assert.ok(refs.every((r) => r.sessionId === headNow && Number.isSafeInteger(r.seq)), 'each entry points at its own message')
  assert.notEqual(refs[0].seq, refs[1].seq)
  // A pasted image is stored by DSH without an extension; 「文件」 still knows it is an image
  // and serves its card picture with the verified media type.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  assert.equal((await gPost('/gateway/inbound', { channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: '', files: [{ name: 'pasted', mediaType: 'image/png', data: png }] })).status, 200)
  let pasted = null
  for (let i = 0; i < 30 && !pasted; i += 1) {
    const listed = await expect200('gw /gateway/library/list (pasted)', `${gw.origin}/gateway/library/list?source=attachments&dir=`, gHeaders)
    pasted = listed.entries.find((e) => e.title === 'pasted')
    if (!pasted) await new Promise((r) => setTimeout(r, 500))
  }
  assert.ok(pasted, 'the pasted image is listed')
  assert.equal(pasted.type, 'image', `an extensionless stored copy is still an image (${pasted.absPath})`)
  const thumbRes = await gPost('/gateway/library/thumb', { source: 'attachments', path: pasted.path })
  assert.equal(thumbRes.status, 200, `thumbnail served: ${await thumbRes.clone().text()}`)
  const pic = await fetch(`${gw.origin}${(await thumbRes.json()).url}`, { headers: gHeaders })
  assert.equal(pic.status, 200)
  assert.match(pic.headers.get('content-type') || '', /^image\//, 'served as an image, not octet-stream')
  assert.ok((await pic.arrayBuffer()).byteLength > 0)
  const notImage = await gPost('/gateway/library/thumb', { source: 'attachments', path: sends[0].path })
  assert.equal(notImage.status, 400, 'a non-image is not served as a picture')
  const fileSources = (await expect200('gw /gateway/library/sources (files)', `${gw.origin}/gateway/library/sources`, gHeaders)).sources
  assert.deepEqual(fileSources.filter((x) => x.section === 'files').map((x) => x.id).sort(), ['artifacts', 'attachments'])
  // The persisted HEAD log carries a separate whale:inbound source marker right before the user's own words.
  const headLog = join(root, 'dsh', 'sessions', `-${encodedWs}--`, headNow, 'session.v4.jsonl.zstd')
  const userEvents = execFileSync('zstd', ['-dcq', headLog]).toString('utf8').split('\n').filter(Boolean)
    .map((line) => { try { return JSON.parse(line) } catch { return null } })
    .filter((ev) => ev?.type === 'user/message')
  const at = userEvents.findIndex((ev) => ev.data?.content?.some?.((c) => c.text === mention))
  assert.ok(at > 0, 'the mention is persisted as a user message')
  assert.equal(userEvents[at].data.source.kind, 'user')
  assert.equal(userEvents[at - 1].data.source.kind, 'whale:inbound', 'a source marker precedes the message')
  assert.equal(userEvents[at - 1].data.source.channel, 'desktop')
  assert.match(userEvents[at - 1].data.content[0].text, /<system-reminder from="channel\/desktop" type="inbound" \/>/)

  let beat = null
  for (let i = 0; i < 90 && !beat; i += 1) {
    const a = await expect200('gw /gateway/agents/detail (heartbeat)', `${gw.origin}/gateway/agents/detail?id=head`, gHeaders)
    beat = a.wakeups.find((x) => x.key === 'heartbeat' && x.status === 'done' && x.lastRunAt)
    if (!beat) await new Promise((r) => setTimeout(r, 1000))
  }
  assert.ok(beat, 'heartbeat fires after HEAD stays idle for the configured window and is delivered to HEAD')
  const histBeat = await expect200('gw /gateway/history (heartbeat)', `${gw.origin}/gateway/history`, gHeaders)
  assert.equal((histBeat.items || []).some((it) => String(it.text).includes('[Event:heartbeat]')), false, 'heartbeat events never show in history')

  // 5.10 「后台」 Workers come from their DSH sessions: HEAD (on a scripted model endpoint)
  // really calls worker_spawn, the Worker runs in its own DSH session, and after the cold
  // restart below the same Worker is still listed with its outcome and process.
  const WORKER_TASK = 'E2E worker task: report done'
  const VAULT_MARK = 'E2E_VAULT_WRITE'
  const DELIVER_MARK = 'E2E_DELIVER'
  const deliverFile = join(root, 'e2e-deliverable.md')
  const vaultRoot = join(root, 'e2e vault')
  const insideNote = join(vaultRoot, 'whale', 'from-her.md')
  const model = await startScriptedModel((body) => {
    const messages = body.messages ?? []
    // 5.12 below: after the owner's marker, inspect pet manifest and deliver a file via channel_send.
    const deliverAt = messages.findLastIndex((m) => m.role === 'user' && JSON.stringify(m.content ?? '').includes(DELIVER_MARK))
    if (deliverAt >= 0 && offersTool(body, 'channel_send')) {
      const doneTools = messages.slice(deliverAt).filter((m) => m.role === 'tool').length
      if (doneTools === 0 && offersTool(body, 'self_inspect')) {
        return { toolCall: { name: 'self_inspect', arguments: { topic: 'pet' } } }
      }
      if (doneTools <= 1 && (!offersTool(body, 'self_inspect') || doneTools === 1)) {
        return { toolCall: { name: 'channel_send', arguments: { channel: 'desktop', text: 'E2E 成果已交付', attachments: [deliverFile] } } }
      }
      return { text: 'delivered' }
    }
    // 5.11 below: after the owner's marker, write in the allowed folder.
    const markAt = messages.findLastIndex((m) => m.role === 'user' && JSON.stringify(m.content ?? '').includes(VAULT_MARK))
    if (markAt >= 0 && offersTool(body, 'write')) {
      const results = messages.slice(markAt).filter((m) => m.role === 'tool').length
      if (results === 0) return { toolCall: { name: 'write', arguments: { file_path: insideNote, content: 'inside' } } }
      return { text: 'vault done' }
    }
    const said = pendingUserText(body)
    if (offersTool(body, 'worker_spawn') && said.includes('E2E_SPAWN')) {
      return { toolCall: { name: 'worker_spawn', arguments: { prompt: WORKER_TASK, type: 'general' } } }
    }
    if (!offersTool(body, 'worker_spawn') && said.includes(WORKER_TASK)) return { text: 'worker done' }
    return { text: 'ok' }
  })
  t.after(() => model.close())
  const configured = await gPost('/gateway/model-auth', { action: 'set_api_key', apiKey: 'e2e-key', protocol: 'openai-completions', baseUrl: `${model.origin}/v1`, model: 'e2e-model' })
  assert.equal(configured.status, 200, `scripted model configured: ${await configured.clone().text()}`)
  assert.equal((await gPost('/gateway/inbound', { channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: 'E2E_SPAWN 派一个执行器' })).status, 200)
  let workerDone = null
  for (let i = 0; i < 90 && !workerDone; i += 1) {
    const list = await expect200('gw /gateway/agents (worker)', `${gw.origin}/gateway/agents`, gHeaders)
    workerDone = list.agents.find((a) => a.kind === 'worker' && a.title.includes('E2E worker task') && a.status === 'done')
    if (!workerDone) await new Promise((r) => setTimeout(r, 1000))
  }
  assert.ok(workerDone, `HEAD's worker_spawn runs a Worker to completion; the model saw: ${JSON.stringify(model.requests.map((b) => pendingUserText(b).slice(0, 80)))}`)
  assert.equal(workerDone.summary, 'worker done')
  assert.deepEqual([workerDone.type, workerDone.typeName], ['worker-general', '通用'], 'single built-in worker preset runs the task')
  const headRequest = model.requests.find((b) => offersTool(b, 'worker_spawn'))
  const typeText = headRequest.tools.find((t) => t.function?.name === 'worker_spawn').function.parameters.properties.type.description
  assert.match(typeText, /worker-general — 通用/, `HEAD is told the installed Worker types (got ${typeText})`)
  const workerRequest = model.requests.find((b) => !offersTool(b, 'worker_spawn') && pendingUserText(b).includes(WORKER_TASK))
  assert.ok(offersTool(workerRequest, 'apply_patch'), 'the single built-in worker includes apply_patch')
  for (const name of ['ask_user_question', 'schedule_create', 'create_goal', 'worker_spawn']) {
    assert.equal(offersTool(workerRequest, name), false, `a Worker has no ${name}: nobody is at the screen, and it may not reach past its task`)
  }

  // 5.11 The owner's note library: mounted from Settings (plugin config), listed and read
  // through the library source routes, announced to HEAD with the folder she may write in.
  // That folder is an agreement, not enforced: the app runs DSH in danger-full-access.
  mkdirSync(join(vaultRoot, 'daily'), { recursive: true })
  mkdirSync(join(vaultRoot, '.obsidian'), { recursive: true })
  writeFileSync(join(vaultRoot, 'Home.md'), '# Home\n[[daily/today]]')
  writeFileSync(join(vaultRoot, 'daily', 'today.md'), 'today')
  const mountRes = await gPost('/gateway/vault', { path: vaultRoot, writable: 'whale' })
  assert.equal(mountRes.status, 200, `note library mounted: ${await mountRes.clone().text()}`)
  const mount = (await mountRes.json()).vault
  assert.equal(mount.writableDir, join(realpathSync(vaultRoot), 'whale'))
  let sources = []
  for (let i = 0; i < 20 && !sources.length; i += 1) {
    sources = (await expect200('gw /gateway/library/sources', `${gw.origin}/gateway/library/sources`, gHeaders)).sources.filter((x) => x.section === 'notes')
    if (!sources.length) await new Promise((r) => setTimeout(r, 500))
  }
  assert.deepEqual(sources.map((x) => x.id), ['vault:e2e-vault'], 'the plugin reloads with the new config and registers the source')
  const listed = await expect200('gw /gateway/library/list', `${gw.origin}/gateway/library/list?source=vault:e2e-vault&dir=`, gHeaders)
  assert.deepEqual(listed.entries.map((x) => x.name), ['daily', 'whale', 'Home.md'], 'hidden folders are not listed')
  const readHome = await expect200('gw /gateway/library/read', `${gw.origin}/gateway/library/read?source=vault:e2e-vault&path=Home.md`, gHeaders)
  assert.match(readHome.content, /\[\[daily\/today\]\]/)
  const escape = await fetch(`${gw.origin}/gateway/library/read?source=vault:e2e-vault&path=${encodeURIComponent('../outside-vault/x')}`, { headers: gHeaders })
  assert.equal(escape.status, 400, 'reading outside the library is refused')

  assert.equal((await gPost('/gateway/inbound', { channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: `${VAULT_MARK} 往笔记库里写一下` })).status, 200)
  const vaultTurnDone = () => model.requests.some((b) => {
    const m = b.messages ?? []
    const at = m.findLastIndex((x) => x.role === 'user' && JSON.stringify(x.content ?? '').includes(VAULT_MARK))
    return at >= 0 && m.slice(at).filter((x) => x.role === 'tool').length >= 1
  })
  for (let i = 0; i < 90 && !vaultTurnDone(); i += 1) await new Promise((r) => setTimeout(r, 1000))
  assert.ok(vaultTurnDone(), 'HEAD wrote to the library')
  const vaultRequest = model.requests.find((b) => JSON.stringify(b.messages ?? []).includes(VAULT_MARK))
  assert.match(JSON.stringify(vaultRequest.messages), /from=\\"store\/vault\\"/, 'HEAD is told where the library is')
  assert.match(JSON.stringify(vaultRequest.messages), /You may write only in/, 'and where she may write')
  assert.equal(readFileSync(insideNote, 'utf8'), 'inside', 'a write in the allowed folder lands')

  // 5.12 System Manifest live self_inspect + desktop delivery via channel_send.
  writeFileSync(deliverFile, '# E2E deliverable')
  assert.equal((await gPost('/gateway/inbound', { channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: `${DELIVER_MARK} 交付一下` })).status, 200)
  let deliveredItem = null
  let lastHistItems = []
  for (let i = 0; i < 30 && !deliveredItem; i += 1) {
    const histDeliver = await expect200('gw /gateway/history (delivery)', `${gw.origin}/gateway/history`, gHeaders)
    lastHistItems = histDeliver.items || []
    deliveredItem = lastHistItems.find((it) =>
      it.kind === 'outbound' && String(it.text || '').includes('E2E 成果已交付'),
    )
    if (!deliveredItem) await new Promise((r) => setTimeout(r, 1000))
  }
  assert.ok(
    deliveredItem,
    `channel_send desktop delivery appears in conversation history; lastItems=${JSON.stringify(lastHistItems.slice(-6))}`,
  )
  const headNowDeliver = JSON.parse(readFileSync(join(root, 'dsh', 'head.json'), 'utf8')).currentSessionId
  assert.equal(deliveredItem.ref?.sessionId, headNowDeliver, 'the delivery message ref points to the current HEAD session')
  assert.ok(
    model.requests.some((b) => JSON.stringify(b.messages ?? []).includes('point_at') && JSON.stringify(b.messages ?? []).includes('petFootPx')),
    'self_inspect(pet) returned pet capabilities and live screen geometry for point_at to the model',
  )

  // Live /whale-manifest endpoint reflects all 16 topics + bundled skills + pet geometry without error.
  const manifestAll = await expect200('host /whale-manifest?topic=all', `${ui.origin}/whale-manifest?topic=all`)
  assert.equal(manifestAll.ok, true)
  assert.ok(manifestAll.count >= 16, `expected >=16 manifest topics, got ${manifestAll.count}`)
  const skillsTopic = manifestAll.topics.find((x) => x.id === 'skills')
  assert.ok(skillsTopic?.state?.count >= 1, 'live /whale-manifest skills topic must discover installed skills')
  const petTopic = manifestAll.topics.find((x) => x.id === 'pet')
  assert.ok(Array.isArray(petTopic?.tools) && petTopic.tools.includes('channel_action'), 'pet topic must expose channel_action tool')
  assert.ok(petTopic?.state?.geometry?.displayPx?.width > 0 && petTopic?.state?.geometry?.petFootPx?.x > 0, 'pet topic must expose live screen geometry for point_at')

  // A successful dispatch only queues the cue. Check the live Pet webview's
  // reflex receipt through the same channel action available to the Agent.
  async function postGateway(path, body) {
    const res = await fetch(`${gw.origin}/gateway/${path}`, {
      method: 'POST',
      headers: { ...gHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(res.status, 200)
    const result = await res.json()
    assert.equal(result.ok, true, result.reason)
    return result
  }
  async function checkCue(name, params, expected) {
    const { cue } = await postGateway('action', {
      channelId: 'pet', action: 'cue', params: { cue: name, ...params },
    })
    assert.equal(cue.resolvedCue, name)
    const until = Date.now() + 5000
    let status = 'pending'
    const waiting = () => status === 'pending' ||
      (expected === 'pointed' && ['started', 'approaching'].includes(status)) ||
      (expected === 'ready' && status === 'started')
    while (waiting() && Date.now() < until) {
      const receipt = await postGateway('action', { channelId: 'pet', action: 'cue_status', params: { id: cue.id } })
      assert.equal(receipt.id, cue.id)
      status = receipt.status
      if (waiting()) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(status, expected)
  }
  assert.ok(petTopic.state.supportedCues.includes('tail_sway'))
  await checkCue('tail_sway', { mood: 'smile' }, 'started')
  await checkCue('point_at', { x: 60, y: 80 }, 'pointed')
  await checkCue('point_at', { x: 60, y: 80, ttl_ms: 0 }, 'expired')
  assert.ok(petTopic.state.supportedCues.includes('listen_prone'))
  await checkCue('listen_prone', { text: '在听。', mood: 'smile', durationMs: 1200 }, 'started')
  await checkCue('listen_prone', { durationMs: 4000 }, 'ready')
  const reply = await gPost('/gateway/send', { channelId: 'pet', text: '接着说吧。' })
  assert.equal(reply.status, 200)
  assert.equal((await reply.json()).delivered, true)
  assert.equal((await postGateway('presence', { dnd: true })).presence.dnd, true)
  await checkCue('listen_prone', {}, 'cancelled')
  await checkCue('point_at', { x: 60, y: 80 }, 'cancelled')
  await checkCue('tail_sway', {}, 'cancelled')
  assert.equal((await postGateway('presence', { dnd: false })).presence.dnd, false)

  // Plugin provenance: the installed plugin is marked with the bundled tarball's SHA-256.
  const profileDir = join(root, 'dsh', 'profiles', 'whale-day')
  const bundledHash = createHash('sha256').update(readFileSync(APP_TGZ)).digest('hex')
  assert.equal(readFileSync(join(profileDir, '.whale-girl-bot.tgz.sha256'), 'utf8').trim(), bundledHash)
  // Simulate an older same-version install (no marker, missing new file): the next boot must reinstall.
  const heartbeatFile = join(profileDir, 'node_modules', 'whale-girl-bot', 'lib', 'heartbeat.mjs')
  rmSync(join(profileDir, '.whale-girl-bot.tgz.sha256'))
  rmSync(heartbeatFile)

  // 6. Cold-restart recovery: stop and relaunch Whale Girl.app on the SAME WHALE_ROOT.
  // Must reuse the exact latest rotated whale-* head session, keep it pinned, keep dsh_head history, and emit zero errors.
  const firstHeadId = rotatedHeadId
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  await new Promise((r) => setTimeout(r, 1500))
  rmSync(join(root, 'runtime', 'endpoints.json'), { force: true })

  const child2 = spawn(APP_BIN, [], {
    env: { ...process.env, ...E2E_ENV, WHALE_ROOT: root },
    stdio: 'ignore',
    detached: true,
  })
  t.after(async () => {
    try { process.kill(-child2.pid, 'SIGTERM') } catch {}
    await new Promise((r) => setTimeout(r, 1000))
  })

  const endpoints2 = await waitForEndpoints(join(root, 'runtime', 'endpoints.json'))
  const ui2 = endpoints2.host
  const gw2 = endpoints2.gateway
  const gHeaders2 = { authorization: `Bearer ${gw2.secret}` }
  await expect200('restarted gw /gateway/status', `${gw2.origin}/gateway/status`, gHeaders2)

  const headJson2 = await waitForFile(join(root, 'dsh', 'head.json'), 10_000)
  assert.equal(headJson2.currentSessionId, firstHeadId, 'cold restart must reuse existing whale-* head session without duplicating')
  const wsJson2 = JSON.parse(readFileSync(join(root, 'dsh', 'storages', 'workspace.json'), 'utf8'))
  assert.ok(wsJson2.global.pinnedSessionIds.includes(firstHeadId), 'restarted HEAD session must remain pinned')
  const hist2 = await expect200('restarted gw /gateway/history', `${gw2.origin}/gateway/history`, gHeaders2)
  assert.equal(hist2.source, 'dsh_head', 'restarted /gateway/history must still project from dsh_head')
  assert.ok(ui2.origin, 'restarted host origin must be ready')
  assert.ok(existsSync(heartbeatFile), 'same-version boot with a missing/different tarball hash must reinstall the plugin')
  assert.equal(readFileSync(join(profileDir, '.whale-girl-bot.tgz.sha256'), 'utf8').trim(), bundledHash)

  // The Worker outlived the host: rebuilt from its DSH session, same id, same outcome.
  const workersAfter = await expect200('restarted gw /gateway/agents', `${gw2.origin}/gateway/agents`, gHeaders2)
  const survivor = workersAfter.agents.find((a) => a.id === workerDone.id)
  assert.ok(survivor, `the Worker is still listed after a cold restart (got ${JSON.stringify(workersAfter.agents.map((a) => a.id))})`)
  assert.deepEqual(
    [survivor.status, survivor.summary, survivor.type, survivor.typeName],
    ['done', 'worker done', workerDone.type, workerDone.typeName],
  )
  const survivorDetail = await expect200('restarted gw /gateway/agents/detail (worker)', `${gw2.origin}/gateway/agents/detail?id=${encodeURIComponent(workerDone.id)}`, gHeaders2)
  assert.equal(survivorDetail.worker.prompt, WORKER_TASK)
  assert.deepEqual(survivorDetail.worker.transcript.map((e) => e.kind), ['task', 'assistant', 'end'], 'its process is read back from the session log')

  // The mount is profile config: it survives the restart.
  const sources2 = await expect200('restarted gw /gateway/library/sources', `${gw2.origin}/gateway/library/sources`, gHeaders2)
  assert.deepEqual(sources2.sources.filter((x) => x.section === 'notes').map((x) => x.id), ['vault:e2e-vault'])

  // 7. Both host.log and gateway.log have zero errors and zero pending/inactive plugin warnings.
  for (const logName of ['host.log', 'gateway.log']) {
    const logPath = join(root, logName)
    const logText = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
    const badLines = logText.split('\n').filter((l) => /error|exception|did not activate|cannot access|must declare output|has been registered/i.test(l))
    assert.equal(badLines.length, 0, `${logName} has errors/warnings:\n${badLines.join('\n')}`)
  }
})
