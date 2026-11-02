// Remote channel: talk to another running `dsh web` host over its RPC endpoint.
//
// Pairing is address → cookie. The user pastes the startup address once; the
// cookie it hands back is signed with that host's persistent key and good for
// weeks, so restarts and token rotation need no re-pairing. Cookies are stored
// 0600 and never printed or logged.

import { readFile, writeFile, chmod, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const PROBE_TTL_MS = 60_000
const COOKIE_DAYS = 30
const instances = new Map()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const baseOf = (url) => String(url || '').replace(/\/+$/, '')

function homeDir() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** One pairing store per harness home. */
export function targetsPath(home = homeDir()) {
  return join(home, 'whale-girl', 'targets.json')
}

export async function loadTargets(home = homeDir()) {
  for (const path of [targetsPath(home), join(home, 'targets.json')]) {
    let raw
    try {
      raw = await readFile(path, 'utf8')
    } catch {
      continue
    }
    try {
      const parsed = JSON.parse(raw)
      const targets = Array.isArray(parsed?.targets) ? parsed.targets : []
      return targets
        .filter((item) => item && typeof item.origin === 'string' && item.origin.trim() && typeof item.cookie === 'string' && item.cookie)
        .map((item) => ({
          label: String(item.label || baseOf(item.origin).replace(/^https?:\/\//, '')),
          origin: baseOf(item.origin),
          cookie: item.cookie,
          pairedAt: String(item.pairedAt || ''),
          expiresAt: String(item.expiresAt || ''),
          shapes: item.shapes && typeof item.shapes === 'object' ? { ...item.shapes } : {},
        }))
    } catch {
      return []
    }
  }
  return []
}

export async function saveTargets(targets, home = homeDir()) {
  const path = targetsPath(home)
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify({ targets }, null, 2)}\n`, { mode: 0o600 })
    await chmod(path, 0o600)
  } catch {
    // a lost store only means the next call asks for a fresh address
  }
}

export async function upsertTarget(target, home = homeDir()) {
  const targets = await loadTargets(home)
  const rest = targets.filter((item) => item.origin !== target.origin)
  const next = [...rest, target]
  await saveTargets(next, home)
  return next
}

function dshCookies(response) {
  const raw = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  const picked = []
  for (const line of raw) {
    const [pair] = String(line).split(';')
    if (!pair) continue
    const [name] = pair.split('=')
    if (!name.startsWith('dsh-auth')) continue
    picked.push({ pair: pair.trim(), expiresAt: expiryOf(String(line)) })
  }
  return picked
}

function expiryOf(setCookieLine) {
  const maxAge = /max-age=(\d+)/i.exec(setCookieLine)
  if (maxAge) return new Date(Date.now() + Number(maxAge[1]) * 1000).toISOString()
  const expires = /expires=([^;]+)/i.exec(setCookieLine)
  if (expires) {
    const when = new Date(expires[1])
    if (!Number.isNaN(when.getTime())) return when.toISOString()
  }
  return new Date(Date.now() + COOKIE_DAYS * 86400_000).toISOString()
}

function envelope(method, args, rpcId) {
  return JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } })
}

function textOf(message) {
  const content = message?.content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join(' ')
    .trim()
}

/** Copy a cookie into a header-safe string; never printed. */
const cookieHeader = (cookie) => String(cookie || '').trim()

export class RemoteTarget {
  constructor(target) {
    this.label = target.label
    this.origin = baseOf(target.origin)
    this.cookie = cookieHeader(target.cookie)
    this.pairedAt = String(target.pairedAt || '')
    this.expiresAt = String(target.expiresAt || '')
    this.shapes = { ...(target.shapes || {}) }
    this.status = { connected: false, auth: 'unknown', error: '', ops: {} }
    this.lastProbe = 0
    this.serial = 0
  }

  toJSON() {
    return {
      label: this.label,
      origin: this.origin,
      cookie: this.cookie,
      pairedAt: this.pairedAt,
      expiresAt: this.expiresAt,
      shapes: this.shapes,
    }
  }

  async post(method, args, signal) {
    this.serial += 1
    const rpcId = `whale-${Date.now()}-${this.serial}`
    let response
    try {
      response = await fetch(`${this.origin}/api/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: this.cookie },
        body: envelope(method, args, rpcId),
        signal,
      })
    } catch (err) {
      const failure = new Error(`连不上 ${this.origin}（端口可能变了，或者那个宿主没在跑）`)
      failure.kind = 'unreachable'
      failure.cause = err
      throw failure
    }
    if (response.status === 401 || response.status === 403) {
      const failure = new Error('这个目标需要重新配对')
      failure.kind = 'unauthorized'
      throw failure
    }
    let body
    try {
      body = await response.json()
    } catch {
      const failure = new Error(`返回不是 JSON（HTTP ${response.status}）`)
      failure.kind = 'bad-response'
      throw failure
    }
    const result = body?.result
    if (!result) throw new Error(`返回格式不对（HTTP ${response.status}）`)
    if (result.ok) return result.value
    const error = result.error ?? {}
    const failure = new Error(String(error.message ?? error.code ?? 'RPC 调用失败'))
    failure.code = error.code
    throw failure
  }

  async tryArgs(method, candidates, signal) {
    let last
    for (const args of candidates) {
      try {
        const value = await this.post(method, args, signal)
        return { ok: true, shape: Object.keys(args)[0] ?? '(none)', value }
      } catch (err) {
        last = err
        if (err?.kind === 'unauthorized' || err?.kind === 'unreachable') return { ok: false, error: err.message, kind: err.kind }
        if (err?.code === 'gateway/arguments-invalid' || err?.code === 'gateway/input-invalid') continue
        return { ok: false, error: String(err?.message ?? err), code: err?.code }
      }
    }
    return { ok: false, error: String(last?.message ?? last), code: last?.code }
  }

  async shapeProbe(method, keys, signal) {
    let last
    for (const key of keys) {
      try {
        await this.post(method, { [key]: {} }, signal)
        return { ok: true, shape: key, note: '空请求被接受' }
      } catch (err) {
        last = err
        if (err?.kind === 'unauthorized') return { ok: false, error: err.message, kind: err.kind }
        if (err?.code === 'gateway/arguments-invalid' || err?.code === 'gateway/input-invalid') {
          return { ok: true, shape: key, note: '参数不全（预期）' }
        }
        return { ok: false, error: String(err?.message ?? err), code: err?.code }
      }
    }
    return { ok: false, error: String(last?.message ?? last) }
  }

  async probe(signal, { force = false } = {}) {
    const now = Date.now()
    if (!force && this.lastProbe && now - this.lastProbe < PROBE_TTL_MS) return this.status
    const status = {
      label: this.label,
      origin: this.origin,
      pairedAt: this.pairedAt,
      expiresAt: this.expiresAt,
      auth: 'unknown',
      connected: false,
      ops: {},
      error: '',
    }
    const listed = await this.tryArgs('session/list', [{ [this.shapes.list || '_request']: {} }, { _request: {} }, { request: {} }, {}], signal)
    if (!listed.ok) {
      status.auth = listed.kind === 'unauthorized' ? 'expired' : listed.kind === 'unreachable' ? 'unreachable' : 'error'
      status.error = listed.error || '接不上'
      this.status = status
      this.lastProbe = now
      return status
    }
    status.connected = true
    status.auth = 'ok'
    this.shapes.list = listed.shape
    const items = listed.value?.items ?? []
    status.ops.list = { ok: true, shape: listed.shape, count: items.length }
    const sample = items.find((item) => item && typeof item.sessionId === 'string')
    if (sample) {
      const throughSeq = Number(sample?.projections?.asOfSeq) || 0
      const paged = await this.tryArgs(
        'session/page',
        [
          { request: { address: { kind: 'session', sessionId: sample.sessionId }, throughSeq } },
          { request: { address: { sessionId: sample.sessionId }, throughSeq } },
          { _request: { address: { kind: 'session', sessionId: sample.sessionId }, throughSeq } },
        ],
        signal,
      )
      status.ops.page = { ok: paged.ok, shape: paged.shape, ...(paged.ok ? {} : { error: paged.error }) }
      if (paged.ok) this.shapes.page = paged.shape
    } else {
      status.ops.page = { ok: false, error: '没有会话可探测' }
    }
    for (const [name, method] of [['prompt', 'session/prompt'], ['cancel', 'session/cancel']]) {
      const shaped = await this.shapeProbe(method, ['request', '_request'], signal)
      status.ops[name] = shaped
      if (shaped.ok) this.shapes[name] = shaped.shape
    }
    this.status = status
    this.lastProbe = now
    return status
  }

  get connected() {
    return this.status.connected === true
  }

  async list(signal) {
    await this.probe(signal)
    if (!this.connected) throw Object.assign(new Error(this.status.error || '接不上这个目标'), { kind: this.status.auth })
    const value = await this.post('session/list', { [this.shapes.list || '_request']: {} }, signal)
    return (value?.items ?? []).map((item) => ({
      sessionId: item.sessionId,
      title: item?.projections?.values?.title ?? '',
      running: item.running === true,
      blank: item.blank === true,
      agentPreset: item?.projections?.values?.agentPreset ?? '',
      updatedAt: item.updatedAt,
      // A subagent child is only readable through its parent's address; the
      // list carries the two header fields that prove which one it is.
      parentSessionId: item.parentSessionId ?? '',
      origin: item.origin ?? '',
      asOfSeq: item?.projections?.asOfSeq ?? 0,
      cwd: item.cwd ?? '',
    }))
  }

  async read(sessionId, { limit = 8, signal } = {}) {
    const sessions = await this.list(signal)
    const target = sessions.find((item) => item.sessionId === sessionId)
    if (!target) throw new Error(`没有这个会话：${sessionId}`)
    const throughSeq = Number(target.asOfSeq) || 0
    const key = this.shapes.page || 'request'
    const ask = (address) => this.post('session/page', { [key]: { address, throughSeq } }, signal)
    // A session started by another agent is a subagent child: the host refuses
    // the plain session address and wants the durable parent one. Its own
    // messages are what was asked for, so read the child, not the parent.
    const derived = target.origin === 'subagent' || !!target.parentSessionId
    const address = derived
      ? { kind: 'subagent', parentSessionId: target.parentSessionId, childSessionId: sessionId, mode: 'unknown' }
      : { kind: 'session', sessionId }
    let page
    try {
      page = await ask(address)
    } catch (err) {
      if (err?.code !== 'gateway/arguments-invalid' && err?.code !== 'gateway/input-invalid') throw err
      page = await ask({ sessionId })
    }
    const messages = []
    for (const record of page?.records ?? []) {
      const event = record?.event
      if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
      const text = textOf(event?.data?.message) || textOf(event?.data)
      if (!text) continue
      if (/^(Current runtime context|Time sampled|<system-reminder|An automatically generated checkpoint)/.test(text)) continue
      messages.push({ role: event.type === 'user/message' ? 'user' : 'assistant', text, seq: event.seq })
    }
    return { title: target.title, running: target.running, messages: messages.slice(-limit) }
  }

  async say(sessionId, text, { signal, waitMs = 45_000 } = {}) {
    const sessions = await this.list(signal)
    const target = sessions.find((item) => item.sessionId === sessionId)
    if (!target) throw new Error(`没有这个会话：${sessionId}`)
    if (target.origin === 'subagent' || target.parentSessionId) throw new Error('那是派生会话，我只能读它，不能直接对它说话。')
    const before = (await this.read(sessionId, { limit: 1, signal })).messages.at(-1)?.seq ?? 0
    await this.post(
      'session/prompt',
      { [this.shapes.prompt || 'request']: { requestId: `whale-remote-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text }] } },
      signal,
    )
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
      await sleep(1500)
      try {
        const page = await this.read(sessionId, { limit: 4, signal })
        const reply = page.messages.filter((message) => message.seq > before && message.role === 'assistant').at(-1)
        if (reply) return { sent: true, reply: reply.text, waited: true }
      } catch {
        // keep waiting until the deadline
      }
    }
    return { sent: true, reply: '', waited: false }
  }

  async stop(sessionId, signal) {
    await this.post('session/cancel', { [this.shapes.cancel || 'request']: { sessionId } }, signal)
    return { stopped: true }
  }
}

/** GET the address, keep the auth cookie, verify it, learn the shapes, store. */
export async function pairUrl(url, { home } = {}) {
  let parsed
  try {
    parsed = new URL(String(url || '').trim())
  } catch {
    throw Object.assign(new Error('这个地址我看不懂，把它现在打印出来的启动地址给我'), { kind: 'unreachable' })
  }
  const origin = baseOf(parsed.origin)
  let response
  try {
    response = await fetch(parsed.href, { redirect: 'manual' })
  } catch {
    throw Object.assign(new Error('这个地址连不上（那个宿主可能没在跑，或者端口不对）'), { kind: 'unreachable' })
  }
  const cookies = dshCookies(response)
  if (!cookies.length) {
    throw Object.assign(new Error('这个地址没有给出登录状态（地址可能过期了）'), { kind: 'unauthorized' })
  }
  const cookie = cookies.map((item) => item.pair).join('; ')
  const pairedAt = new Date().toISOString()
  const expiresAt = cookies[0].expiresAt
  const remote = new RemoteTarget({ label: origin.replace(/^https?:\/\//, ''), origin, cookie, pairedAt, expiresAt })
  const status = await remote.probe(undefined, { force: true })
  if (!status.connected) {
    throw Object.assign(new Error(status.error || '这个地址没有验证通过'), { kind: status.auth })
  }
  const sessions = await remote.list()
  const target = remote.toJSON()
  await upsertTarget(target, home)
  instances.set(target.origin, remote)
  return { target, sessions }
}

/** One instance per origin so the probe result and shape are reused. */
export async function connectTarget(target, signal, { force = false } = {}) {
  let instance = instances.get(target.origin)
  if (!instance) {
    instance = new RemoteTarget(target)
    instances.set(target.origin, instance)
  }
  await instance.probe(signal, { force })
  return instance
}
