// Remote channel: talk to another running `dsh web` host over its RPC endpoint.
//
// Pairing is address → cookie. The user pastes the startup address once; the
// cookie it hands back is signed with that host's persistent key and good for
// weeks, so restarts and token rotation need no re-pairing. Cookies are stored
// 0600 and never printed or logged.

import { readFile, writeFile, chmod, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { durationBetween, mergeUsage, tokenSample } from '../../protocol/run-safety.mjs'

const PROBE_TTL_MS = 60_000
const COOKIE_DAYS = 30
const instances = new Map()

export const DEFAULT_TIMEOUT_MS = 15_000
const requestSignal = (signal, timeoutMs = DEFAULT_TIMEOUT_MS) => signal
  ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
const failure = (message, kind, code) => Object.assign(new Error(message), { kind, ...(code ? { code } : {}) })
const originOf = (value) => {
  try {
    const url = new URL(String(value))
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error()
    return url.origin
  } catch { throw failure('宿主地址无效', 'invalid-address') }
}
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
    throw failure('无法保存宿主连接', 'storage')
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
}

/** Copy a cookie into a header-safe string; never printed. */
const cookieHeader = (cookie) => String(cookie || '').trim()

export class RemoteTarget {
  constructor(target) {
    this.label = target.label
    this.origin = originOf(target.origin)
    this.timeoutMs = target.timeoutMs ?? DEFAULT_TIMEOUT_MS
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
    signal = requestSignal(signal, this.timeoutMs)
    try {
      response = await fetch(`${this.origin}/api/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: this.cookie },
        body: envelope(method, args, rpcId),
        signal,
      })
    } catch {
      if (signal.aborted) throw signal.reason
      const failure = new Error(`连不上 ${this.origin}（端口可能变了，或者那个宿主没在跑）`)
      failure.kind = 'unreachable'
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
      if (signal.aborted) throw signal.reason
      const failure = new Error(`返回不是 JSON（HTTP ${response.status}）`)
      failure.kind = 'bad-response'
      throw failure
    }
    const result = body?.result
    if (!result) throw new Error(`返回格式不对（HTTP ${response.status}）`)
    if (result.ok) return result.value
    const error = result.error ?? {}
    const code = typeof error.code === 'string' && /^[a-zA-Z0-9_/-]{1,100}$/.test(error.code) ? error.code : undefined
    throw failure('远程 RPC 调用失败' + (code ? `（${code}）` : ''), 'rpc', code)
  }

  async answerContinuedQuestion(sessionId, callId, answer, { signal } = {}) {
    return this.post('userQuestions/answer', { agentId: sessionId, callId, answer }, signal)
  }

  openSessionEvents(sessionId, onFrame, onError = () => {}) {
    let stopped = false, socket, retry, readyTimer
    const connect = () => {
      if (stopped) return
      const url = new URL('/api/remote.mux', this.origin)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const streamId = randomUUID()
      socket = new WebSocket(url, { headers: { cookie: this.cookie, origin: this.origin } })
      const current = socket
      let failed = false
      const reconnect = () => {
        if (failed || stopped) return
        failed = true
        clearTimeout(readyTimer)
        onError()
        current.close()
        retry = setTimeout(connect, 1_000)
        retry.unref?.()
      }
      readyTimer = setTimeout(reconnect, 10_000)
      readyTimer.unref?.()
      current.addEventListener('open', () => {
        if (!stopped) current.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow',
          payload: { args: { request: { address: { kind: 'session', sessionId }, assistantStream: true, maxMessages: 200 } } } }))
      })
      current.addEventListener('message', ({ data }) => {
        if (stopped || failed || typeof data !== 'string') return
        try {
          const frame = JSON.parse(data)
          if (frame.streamId !== streamId) return
          if (frame.type === 'error' || frame.type === 'end') return reconnect()
          if (frame.type !== 'item') return
          clearTimeout(readyTimer)
          onFrame(frame.value)
        } catch { reconnect() }
      })
      current.addEventListener('error', reconnect)
      current.addEventListener('close', reconnect)
    }
    connect()
    return () => { stopped = true; clearTimeout(retry); clearTimeout(readyTimer); socket?.close() }
  }

  openQuestionEvents(onQuestion) {
    const url = new URL('/api/remote.mux', this.origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url, { headers: { cookie: this.cookie, origin: this.origin } })
    const streamId = randomUUID()
    const ready = Promise.withResolvers()
    const incoming = new Map()
    let stopped = false, clientId
    const timer = setTimeout(() => stop(), 2500)
    timer.unref?.()
    function stop() {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      ready.resolve(false)
      for (const controller of incoming.values()) controller.abort()
      incoming.clear()
      socket.close()
    }
    socket.addEventListener('error', stop)
    socket.addEventListener('close', stop)
    socket.addEventListener('open', () => {
      if (!stopped) socket.send(JSON.stringify({ type: 'open', streamId, endpoint: '$events', payload: { args: {} } }))
    })
    socket.addEventListener('message', ({ data }) => {
      if (stopped || typeof data !== 'string') return
      let frame
      try { frame = JSON.parse(data) } catch { return stop() }
      if (frame?.streamId !== streamId) return
      if (frame.type === 'error' || frame.type === 'end') return stop()
      const event = frame?.value
      if (frame.type !== 'item' || !event) return
      if (event.type === 'ready' && !clientId && typeof event.clientId === 'string' && event.clientId) {
        clientId = event.clientId
        clearTimeout(timer)
        ready.resolve(true)
      }
      if (event.type === 'cancel') incoming.get(event.eventId)?.abort()
      if (event.type !== 'waterfall' || !clientId || typeof event.eventId !== 'string' || incoming.has(event.eventId)) return
      const controller = new AbortController()
      incoming.set(event.eventId, controller)
      const { signal } = controller
      const respond = async () => {
        const answer = event.event === 'user-questions/request'
          ? await onQuestion(event.agentId, event.request, signal) : undefined
        if (signal.aborted) return
        await this.post('$events/result', { clientId, eventId: event.eventId,
          outcome: answer ? { kind: 'result', value: answer } : { kind: 'next' },
        }, signal)
      }
      void respond().catch(() => { if (!signal.aborted) stop() }).finally(() => incoming.delete(event.eventId))
    })
    return { ready: ready.promise, stop, get stopped() { return stopped } }
  }

  async tryArgs(method, candidates, signal) {
    let last
    for (const args of candidates) {
      try {
        const value = await this.post(method, args, signal)
        return { ok: true, shape: Object.keys(args)[0] ?? '(none)', value }
      } catch (err) {
        last = err
        if (signal?.aborted || err?.name === 'TimeoutError') throw err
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
      asOfSeq: item?.projections?.asOfSeq ?? -1,
      projectionKind: item?.projections?.kind ?? 'unknown',
      cwd: item.cwd ?? '',
    }))
  }

  /** Create an ordinary Session; the host may reuse a blank session and return a different id. */
  async create(options = {}, { signal } = {}) {
    if (options.cwd && options.workspaceId) throw failure('cwd 与 workspaceId 不能同时指定', 'invalid-input')
    const request = Object.fromEntries(['cwd', 'workspaceId', 'sessionId', 'agentPreset']
      .filter((key) => options[key] !== undefined).map((key) => [key, options[key]]))
    const value = await this.post('session/create', { request }, signal)
    if (typeof value?.sessionId !== 'string' || !value.sessionId) throw failure('创建会话返回格式不对', 'bad-response')
    return value
  }

  /** One raw page request; the address fallback covers hosts that want the bare sessionId form. */
  async pageAt(address, request, signal, { allowFallback }) {
    try {
      return { address, page: await this.post('session/page', { [this.shapes.page || 'request']: { ...request, address } }, signal) }
    } catch (error) {
      if (!allowFallback || !['gateway/arguments-invalid', 'gateway/input-invalid'].includes(error.code)) throw error
      const fallback = { sessionId: address.sessionId }
      return { address: fallback, page: await this.post('session/page', { [this.shapes.page || 'request']: { ...request, address: fallback } }, signal) }
    }
  }

  /**
   * The durable end of a Session log. The list watermark is only a lower bound: a cold Session
   * shows the persisted projection cache, which can lag far behind after a host crash. The host
   * refuses a page cut past its cursor (`gateway/bad-request`), so probe upward from the known
   * floor and bisect. Steady state costs one probe: the remembered cursor plus one.
   */
  async durableCursor(address, floor, signal, allowFallback) {
    this.cursors ??= new Map()
    const key = JSON.stringify(address)
    const fits = async (seq) => {
      try {
        const result = await this.pageAt(address, { throughSeq: seq, maxMessages: 1 }, signal, { allowFallback })
        address = result.address
        return true
      } catch (error) {
        if (error.code === 'gateway/bad-request') return false
        throw error
      }
    }
    // A remembered cursor can be stale if the Session was replaced; fall back to the list floor.
    let good = Math.max(floor, this.cursors.get(key) ?? -1)
    if (good > floor && !(await fits(good))) good = floor
    if (good >= 0 && !(await fits(good))) throw failure('历史水位不可用', 'incomplete-history')
    let step = 1
    let bad
    while (bad === undefined) {
      const next = good + step
      if (await fits(next)) { good = next; step *= 2 } else bad = next
      if (step > 1 << 24) throw failure('历史长度异常', 'incomplete-history')
    }
    while (bad - good > 1) {
      const mid = Math.floor((good + bad) / 2)
      if (await fits(mid)) good = mid; else bad = mid
    }
    this.cursors.set(key, good)
    return { cursor: good, address }
  }

  async fetchHistory(sessionId, { signal, maxMessages = 100 } = {}) {
    const target = (await this.list(signal)).find((item) => item.sessionId === sessionId)
    if (!target) throw failure('没有这个会话', 'not-found')
    const floor = Number(target.asOfSeq)
    if (!Number.isSafeInteger(floor) || floor < -1) throw failure('历史水位不可用', 'bad-response')
    const derived = target.origin === 'subagent' || !!target.parentSessionId
    const initial = derived
      ? { kind: 'subagent', parentSessionId: target.parentSessionId, childSessionId: sessionId, mode: 'unknown' }
      : { kind: 'session', sessionId }
    const { cursor: throughSeq, address } = await this.durableCursor(initial, floor, signal, !derived)
    const events = new Map()
    let beforeSeq
    for (;;) {
      const request = { throughSeq, maxMessages, ...(beforeSeq === undefined ? {} : { beforeSeq }) }
      const { page } = await this.pageAt(address, request, signal, { allowFallback: false })
      if (!Array.isArray(page?.records) || typeof page.hasMore !== 'boolean') throw failure('历史页格式不完整', 'incomplete-history')
      const batch = page.records.map((record) => record?.event)
      if (batch.some((event) => !Number.isSafeInteger(event?.seq) || event.seq < 0 || event.seq > throughSeq
        || (beforeSeq !== undefined && event.seq >= beforeSeq))) throw failure('历史页序号无效', 'incomplete-history')
      for (const event of batch) events.set(event.seq, event)
      if (!page.hasMore) break
      if (!batch.length) throw failure('历史分页未前进', 'incomplete-history')
      const next = Math.min(...batch.map((event) => event.seq))
      if (beforeSeq !== undefined && next >= beforeSeq) throw failure('历史分页未前进', 'incomplete-history')
      beforeSeq = next
    }
    const ordered = [...events.values()].sort((a, b) => a.seq - b.seq)
    if (ordered.length !== throughSeq + 1 || ordered.some((event, index) => event.seq !== index)) {
      throw failure('历史前缀不完整，不能确认最终回复', 'incomplete-history')
    }
    return { ...target, throughSeq, events: ordered, complete: true, cutSource: 'probed-cursor' }
  }

  /** Completed turns only. offset/limit paginate turns, never raw history; omitted limit returns all new turns. */
  async readTurns(sessionId, { afterSeq = -1, offset = 0, limit, signal } = {}) {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < -1 || !Number.isSafeInteger(offset) || offset < 0
      || (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))) throw failure('结果分页参数无效', 'invalid-input')
    const history = await this.fetchHistory(sessionId, { signal })
    const turns = []
    let active
    let steps
    const usageOf = () => [...steps.values()].reduce((sum, sample) => mergeUsage(sum,
      { steps: 1, meteredSteps: sample ? 1 : 0, tokens: sample ?? {} }), undefined)
    let lastSeq = -1
    for (const event of history.events) {
      if (event.type === 'turn/start') {
        // A host crash can leave a turn without its end. The next start proves it is over:
        // surface it as interrupted instead of hiding it or blocking every later read.
        if (active) {
          if (lastSeq > afterSeq) {
            turns.push({
              ...active,
              usage: usageOf(),
              endSeq: lastSeq,
              outcome: 'interrupted-unclosed',
              reason: { kind: 'interrupted-unclosed' },
              final: false,
              at: undefined,
            })
          }
          active = undefined
        }
        active = { turn: event.data?.turn, startSeq: event.seq, startedAt: event.time, text: '', assistantSeq: null }
        steps = new Map()
      } else if (event.type === 'assistant/message' && active) {
        const text = textOf(event.data?.message ?? event.data)
        // The last assistant message owns the final text, even when it contains no text blocks.
        active.text = text
        active.assistantSeq = event.seq
        const step = event.data?.step
        if (Number.isSafeInteger(step)) {
          const sample = tokenSample(event.data?.usage)
          steps.set(step, sample ?? steps.get(step) ?? null)
        }
      } else if (active && (event.type === 'step/start' || event.type === 'step/end')) {
        const step = event.data?.step
        if (Number.isSafeInteger(step) && !steps.get(step)) steps.set(step, tokenSample(event.data?.usage))
      } else if (event.type === 'turn/end' || event.type === 'turn/error') {
        if (!active || (event.data?.turn !== undefined && event.data.turn !== active.turn)) {
          throw failure('回合边界不完整', 'incomplete-history')
        }
        const reason = event.type === 'turn/error' ? { kind: 'error' } : event.data?.reason
        if (event.seq > afterSeq) {
          turns.push({
            ...active,
            usage: usageOf(),
            durationMs: ['interrupted', 'forked'].includes(reason?.kind) ? null : durationBetween(active.startedAt, event.time),
            endSeq: event.seq,
            outcome: reason?.kind ?? 'unknown',
            reason: { kind: reason?.kind ?? 'unknown' },
            // Failed/cancelled turns may have text, but it is never advertised as a successful final.
            final: reason?.kind === 'completed',
            at: event.time,
          })
        }
        active = undefined
      }
      lastSeq = event.seq
    }
    const selected = turns.slice(offset, limit === undefined ? undefined : offset + limit)
    const nextOffset = offset + selected.length < turns.length ? offset + selected.length : null
    // The trailing turn without an end: still running, or stuck after a crash. Never a result.
    const open = active ? { turn: active.turn, startSeq: active.startSeq, lastSeq, text: active.text } : null
    return {
      sessionId,
      title: history.title,
      running: history.running,
      throughSeq: history.throughSeq,
      projectionKind: history.projectionKind,
      cutSource: history.cutSource,
      turns: selected,
      open,
      hasMore: nextOffset !== null,
      nextOffset,
      total: turns.length,
    }
  }

  /** Legacy recent-dialogue view, now backed by complete pagination. */
  async read(sessionId, { limit = 8, signal } = {}) {
    const history = await this.fetchHistory(sessionId, { signal })
    const messages = history.events.flatMap((event) => {
      if (!['user/message', 'assistant/message'].includes(event.type)) return []
      const text = textOf(event.data?.message ?? event.data)
      if (!text || /^(Current runtime context|Time sampled|<system-reminder|An automatically generated checkpoint)/.test(text)) return []
      return [{ role: event.type === 'user/message' ? 'user' : 'assistant', text, seq: event.seq }]
    })
    return { title: history.title, running: history.running, messages: messages.slice(-limit) }
  }

  /** Acceptance only: no first-reply polling. A caller can reuse requestId when retrying. */
  async send(sessionId, text, { mode = 'queue', requestId = `whale-remote-${randomUUID()}`, signal } = {}) {
    if (!['queue', 'steer'].includes(mode) || typeof text !== 'string' || !text.trim()
      || typeof requestId !== 'string' || !requestId) throw failure('消息参数无效', 'invalid-input')
    const target = (await this.list(signal)).find((item) => item.sessionId === sessionId)
    if (!target) throw failure('没有这个会话', 'not-found')
    if (target.origin === 'subagent' || target.parentSessionId) throw failure('派生会话只能读取，不能直接发送', 'invalid-input')
    const value = await this.post('session/prompt', {
      [this.shapes.prompt || 'request']: {
        requestId,
        sessionId,
        mode,
        content: [{ type: 'text', text }],
      },
    }, signal)
    if (value?.accepted !== true) throw failure('消息未确认接收', 'bad-response')
    return { accepted: true, sent: true, sessionId, requestId, mode }
  }

  async say(sessionId, text, options = {}) {
    return { ...await this.send(sessionId, text, options), reply: '', waited: false }
  }

  async stop(sessionId, signal) {
    await this.post('session/cancel', { [this.shapes.cancel || 'request']: { sessionId } }, signal)
    return { stopped: true }
  }
}

/** GET the address, keep the auth cookie, verify it, learn the shapes, store. */
export async function pairUrl(url, { home, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  let parsed
  try {
    parsed = new URL(String(url || '').trim())
    originOf(parsed.href)
  } catch {
    throw Object.assign(new Error('这个地址我看不懂，把它现在打印出来的启动地址给我'), { kind: 'unreachable' })
  }
  const origin = baseOf(parsed.origin)
  let response
  try {
    response = await fetch(parsed.href, { redirect: 'manual', signal: requestSignal(signal, timeoutMs) })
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
export function remoteForTarget(target) {
  let instance = instances.get(target.origin)
  if (!instance) {
    instance = new RemoteTarget(target)
    instances.set(target.origin, instance)
  } else if (instance.cookie !== cookieHeader(target.cookie)) {
    instance = new RemoteTarget(target)
    instances.set(target.origin, instance)
  }
  return instance
}

export async function connectTarget(target, signal, { force = false } = {}) {
  const instance = remoteForTarget(target)
  await instance.probe(signal, { force })
  return instance
}

/** Safe connection metadata for UI; never expose cookies or URLs containing bearer tokens. */
export function sanitizeTarget(target) {
  return {
    label: String(target.label || originOf(target.origin)),
    origin: originOf(target.origin),
    pairedAt: String(target.pairedAt || ''),
    expiresAt: String(target.expiresAt || ''),
  }
}

export async function unpairTarget(origin, home = homeDir()) {
  const normalized = originOf(origin)
  const targets = (await loadTargets(home)).filter((target) => target.origin !== normalized)
  await saveTargets(targets, home)
  instances.delete(normalized)
  return targets.map(sanitizeTarget)
}

export const removeTarget = unpairTarget

/** Resolve a paired DSH host by origin or label. */
export async function pairedDshTarget(wanted, home) {
  const targets = await loadTargets(home)
  if (!targets.length) throw new Error('尚未连接 DSH。请在应用的 设置→能力→连接 里完成配对。')
  const target = wanted ? targets.find((t) => t.origin === wanted || t.label === wanted) : targets.length === 1 ? targets[0] : undefined
  if (!target) throw new Error('请明确选择目标 DSH；使用 worker_hosts 查看。')
  return target
}

export async function resolveDshTarget(wanted, home, signal) {
  const target = await pairedDshTarget(wanted, home)
  const remote = await connectTarget(target, signal)
  if (!remote.connected) throw failure('目标 DSH 不可用',
    remote.status.auth === 'expired' ? 'unauthorized' : remote.status.auth)
  return { target, remote }
}
