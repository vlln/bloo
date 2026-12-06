import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { confirmationRuleSource, isConfirmationRuleSource } from './memory.mjs'

export const approvalCategories = ['work_stop', 'send_message', 'promise.withdraw', 'remember.revoke']
const ruleName = (category) => `confirmation:${category}`
const allowed = (category) => `${category}：以后不用确认`
const ruleFor = (memory, category) => memory?.facts.records('global').find((entry) =>
  entry.status === 'active' && entry.name === ruleName(category) && entry.confidence === 'high'
  && entry.kind === 'rule' && isConfirmationRuleSource(entry.source))

export function confirmationSettings(memory) {
  return Object.fromEntries(approvalCategories.map((category) => [category, ruleFor(memory, category)?.description === allowed(category)]))
}

export async function setConfirmationSetting(memory, { category, skip } = {}) {
  if (!approvalCategories.includes(category) || typeof skip !== 'boolean') {
    throw Object.assign(new Error('Invalid confirmation setting'), { statusCode: 400 })
  }
  const prior = ruleFor(memory, category)
  if ((prior?.description === allowed(category)) !== skip) {
    await memory.facts.change({ op: prior ? 'correct' : 'create', scopeId: 'global',
      id: prior?.id, revision: prior?.revision, name: ruleName(category), kind: 'rule',
      description: skip ? allowed(category) : `${category}：每次都确认`,
    }, confirmationRuleSource)
  }
  return confirmationSettings(memory)
}

const fingerprint = (serialized) => createHash('sha256').update(serialized).digest('hex')
const grantReceipts = new WeakMap()
export function consumeCapabilityReceipt(receipt, version) {
  const record = receipt && grantReceipts.get(receipt)
  if (!record || record.version !== version) throw new Error('Invalid capability confirmation receipt')
  grantReceipts.delete(receipt)
  return record
}
export function confirmationSummary(name, args, target) {
  if (name === 'capability_register') return { key: 'confirmation.capability.grant', text: target?.name || args.name || args.id || '' }
  if (name === 'remember') return { key: `confirmation.memory.${args.action}`, text: target?.description || target?.name || args.text || '' }
  if (name === 'work_stop') return { key: 'confirmation.work.stop', text: target?.goal || '' }
  if (name === 'send_message') return { key: 'confirmation.message.send', text: `${args.to}: ${args.text}` }
  if (name === 'promise') return { key: 'confirmation.promise.withdraw', text: args.reason || '' }
  return { key: 'confirmation.execute', text: name }
}
const approve = '确认'
const reject = '拒绝'
const pending = new Map()
const accepted = ({ answers }, id) => answers?.length === 1 && answers[0].id === id
  && answers[0].selected?.length === 1 && answers[0].selected[0] === approve && !answers[0].custom

const HISTORY_KEPT = 200
const HISTORY_LISTED = 50
const histories = new WeakMap()

/**
 * Journal of raised and decided cards for one host, so a decided card keeps its final state across page
 * reloads and host restarts. Until the host binds a file it lives in memory only.
 */
class ConfirmationHistory {
  path = null
  lines = 0
  open = new Map()
  decided = []

  bind(path) {
    if (this.path === path) return
    const [open, decided] = [this.open, this.decided]
    Object.assign(this, { path, lines: 0, open: new Map(), decided: [] })
    let raw = ''
    try { raw = readFileSync(path, 'utf8') } catch (error) { if (error.code !== 'ENOENT') this.path = null }
    for (const line of raw.split('\n')) {
      let record
      try { record = JSON.parse(line) } catch { continue }
      this.lines += 1
      if (record?.event === 'raised' && record.card?.cardId) this.open.set(record.card.cardId, { card: record.card, raisedAt: record.at })
      else if (record?.event === 'decided') this.#settle(record.cardId, record.status, record.at)
    }
    // Cards the previous host process never saw answered can no longer be decided.
    const at = new Date().toISOString()
    for (const cardId of [...this.open.keys()]) this.decide(cardId, 'gone', at)
    for (const entry of decided) { this.raise(entry.card, entry.raisedAt); this.decide(entry.card.cardId, entry.status, entry.decidedAt) }
    for (const entry of open.values()) this.raise(entry.card, entry.raisedAt)
    if (this.lines > 2 * HISTORY_KEPT) this.#compact()
  }

  raise(card, at) {
    this.open.set(card.cardId, { card, raisedAt: at })
    this.#append({ event: 'raised', at, card })
  }

  decide(cardId, status, at = new Date().toISOString()) {
    if (!this.#settle(cardId, status, at)) return
    this.#append({ event: 'decided', at, cardId, status })
    if (this.lines > 4 * HISTORY_KEPT) this.#compact()
  }

  list() {
    return this.decided.slice(-HISTORY_LISTED)
  }

  #settle(cardId, status, at) {
    const entry = this.open.get(cardId)
    if (!entry || !['approved', 'rejected', 'gone'].includes(status)) return false
    this.open.delete(cardId)
    this.decided.push({ card: entry.card, status, raisedAt: entry.raisedAt, decidedAt: at })
    if (this.decided.length > HISTORY_KEPT) this.decided.splice(0, this.decided.length - HISTORY_KEPT)
    return true
  }

  #records() {
    return [
      ...this.decided.flatMap(({ card, status, raisedAt, decidedAt }) => [
        { event: 'raised', at: raisedAt, card }, { event: 'decided', at: decidedAt, cardId: card.cardId, status }]),
      ...[...this.open.values()].map(({ card, raisedAt }) => ({ event: 'raised', at: raisedAt, card })),
    ]
  }

  // The journal is a convenience for the user's view; a write failure must never block or alter a decision.
  #append(record) {
    if (!this.path) return
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      appendFileSync(this.path, `${JSON.stringify(record)}\n`, { mode: 0o600 })
      this.lines += 1
    } catch (err) {
      console.warn(`[whale-girl] confirmation journal append failed: ${err?.message ?? err}`)
    }
  }

  #compact() {
    const records = this.#records()
    try {
      const next = `${this.path}.${process.pid}.tmp`
      writeFileSync(next, records.map((record) => `${JSON.stringify(record)}\n`).join(''), { mode: 0o600 })
      chmodSync(next, 0o600)
      renameSync(next, this.path)
      this.lines = records.length
    } catch (err) {
      console.warn(`[whale-girl] confirmation journal compact failed: ${err?.message ?? err}`)
    }
  }
}

function historyFor(memory) {
  if (!memory || typeof memory !== 'object') return new ConfirmationHistory()
  let history = histories.get(memory)
  if (!history) histories.set(memory, history = new ConfirmationHistory())
  return history
}

/** Host wiring: keep this host's confirmation history in `path` (JSON lines, owner-only). */
export function bindConfirmationHistory(memory, path) {
  historyFor(memory).bind(path)
}

export function pendingConfirmations(memory) {
  return [...pending.values()].filter((entry) => entry.memory === memory).map(({ card }) => card)
}

/** Decided cards, oldest first: `{ card, status: 'approved' | 'rejected' | 'gone', raisedAt, decidedAt }`. */
export function decidedConfirmations(memory) {
  return historyFor(memory).list()
}

export function decideConfirmation(memory, { cardId, approve: allow } = {}) {
  const entry = pending.get(cardId)
  if (typeof allow !== 'boolean' || !entry || entry.memory !== memory || !pending.delete(cardId)) {
    throw Object.assign(new Error('Confirmation is no longer pending'), { statusCode: 409 })
  }
  entry.resolve(allow)
}

export function createConfirmationGate(ctx) {
  const lifetime = new AbortController()

  async function ask({ kind, text, choices = [], cardId = randomUUID(), detail, signal }, execution) {
    if (!text?.trim()) throw new Error('A question is required')
    if (!ctx.userQuestions || !execution?.agent) throw new Error('No user confirmation channel')
    const question = { id: cardId, question: text,
      ...(kind === 'approval' ? detail
        ? { detail, intent: { kind, approve, reject }, options: [approve, reject].map((label) => ({ label })) }
        : { options: [{ label: approve }] }
        : choices.length ? { options: choices.map((label) => ({ label })) } : {}),
    }
    const answer = await ctx.userQuestions.ask({ agent: execution.agent, questions: [question], signal })
    return kind === 'approval' ? { cardId, approved: accepted(answer, cardId) } : { cardId, ...answer }
  }

  return {
    ask: (input, execution) => ask({ ...input, signal: execution?.signal }, execution),
    dispose: () => lifetime.abort(),
    async run({ name, effect, args, execution, invoke }) {
      const serialized = JSON.stringify(args)
      const hash = fingerprint(serialized)
      const target = await effect.prepare?.(JSON.parse(serialized))
      const grant = effect.category === 'capability-grant'
      if (!grant && confirmationSettings(ctx.memory)[effect.category]) return invoke(JSON.parse(serialized), target)
      if (!execution?.agent?.followup || lifetime.signal.aborted || execution.signal?.aborted) {
        throw new Error('No user confirmation channel')
      }
      if (pending.size >= 100) throw new Error('Too many pending confirmations')
      const cardId = randomUUID()
      const native = new AbortController()
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10 * 60_000)])
      const event = (result) => {
        if (lifetime.signal.aborted) return
        try {
          execution.agent.followup(createUserMessage({ source: { kind: 'whale-confirmation' }, content: [{
            type: 'text', text: `[宿主确认结果，不是用户消息] ${JSON.stringify({ cardId, tool: name, ...result })}`,
          }] }))
        } catch {
          // Session closed after the answer.
        }
      }
      const card = { cardId, tool: name, detail: serialized, summary: confirmationSummary(name, JSON.parse(serialized), target),
        raisedAt: new Date().toISOString() }
      const history = historyFor(ctx.memory)
      const outcome = new Promise((resolve) => {
        const finish = (approved, status = approved ? 'approved' : 'rejected') => {
          pending.delete(cardId)
          signal.removeEventListener('abort', expired)
          history.decide(cardId, status)
          resolve(approved)
        }
        const expired = () => finish(false, 'gone')
        pending.set(cardId, { card, memory: ctx.memory, resolve: finish })
        history.raise(card, card.raisedAt)
        signal.addEventListener('abort', expired, { once: true })
        if (ctx.userQuestions) {
          void ask({ kind: 'approval', text: `确认执行 ${name}？`, detail: serialized, cardId,
            signal: AbortSignal.any([signal, native.signal]) }, execution)
            .then(({ approved }) => {
              if (pending.has(cardId)) finish(approved)
            })
            .catch(() => {})
        }
      })
      void outcome
        .then(async (approved) => {
          native.abort()
          if (!approved || signal.aborted) {
            if (grant) await effect.reject?.(target, { cardId })
            return event({ status: 'rejected' })
          }
          const input = JSON.parse(serialized)
          if (fingerprint(JSON.stringify(input)) !== hash) throw new Error('Approved parameters changed')
          const receipt = Object.freeze({ cardId })
          if (grant) grantReceipts.set(receipt, { cardId, actor: 'user', version: effect.version(target), argsHash: hash })
          const result = await invoke(input, target, receipt)
          event({ status: result?.ok === false ? 'failed' : 'executed', result })
        })
        .catch(() => event({ status: 'failed', error: 'Confirmation unavailable or action failed' }))
      return { status: 'needs_confirmation', cardId }
    },
  }
}
