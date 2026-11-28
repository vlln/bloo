import { createHash, randomUUID } from 'node:crypto'
function normalizeFacts(items) {
  return [...new Set((Array.isArray(items) ? items : []).map((v) => String(v ?? '').trim()).filter(Boolean))]
}

const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 24)
const current = (item) => item.versions.at(-1)
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode })
const label = (text) => text.replace(/\s+/g, ' ').slice(0, 72)
const applies = (entry, work) => ['global', 'user'].includes(entry.scopeId) || entry.scopeId === work.taskId || entry.scopeId === work.id || entry.scopeId === `project:${work.project}`

const levels = ['low', 'medium', 'high']
const sourceKind = (source) => ({ user: 'user_said', agent: 'agent_inferred', legacy: 'agent_inferred' }[source?.kind] || (['user_said', 'agent_inferred', 'web', 'worker'].includes(source?.kind) ? source.kind : 'agent_inferred'))
const sourceIdentity = ({ claim: _claim, ...source }) => JSON.stringify(source)
const sourceRefs = (previous, source) => [...new Map([...(previous?.sources ?? []), source].filter(Boolean).map((ref) => [sourceIdentity(ref), ref])).values()]
export const isConfirmationRule = (name) => typeof name === 'string' && name.trim().startsWith('confirmation:')
export const confirmationRuleSource = Object.freeze({ kind: 'user_said', ref: 'web:confirmation-settings' })
export const isConfirmationRuleSource = (source) => source?.kind === confirmationRuleSource.kind && source?.ref === confirmationRuleSource.ref

export function rejectSensitiveMemory(text) {
  if (/(?:sk-[\w-]{16,}|-----BEGIN .*PRIVATE KEY|\b(?:api[_ -]?key|password|secret|token|密码|密钥|验证码|OTP)\s*[:：=]?\s*[\w/+\-=]{4,}|\b\d{17}[\dXx]\b|\b\d{6}\b)/i.test(text)) {
    throw failure(400, 'Likely secret, verification code or identity number cannot be remembered')
  }
}

export function migrateLedger(state) {
  const copy = structuredClone(state)
  for (const item of copy.entries) {
    for (const entry of item.versions) {
      entry.text ??= entry.description
      entry.scope ??= ['user', 'global'].includes(item.scopeId) || item.scopeId.startsWith('project:') ? item.scopeId : `project:${item.scopeId}`
      entry.kind ??= 'fact'
      entry.confidence ??= sourceKind(entry.source) === 'user_said' ? 'high' : 'medium'
      entry.added ??= item.versions[0].updatedAt
      entry.last_used ??= entry.updatedAt
      entry.sources ??= [entry.source].filter(Boolean)
      entry.source = { ...entry.source, kind: sourceKind(entry.source) }
      entry.sources = entry.sources.map((source) => ({ ...source, kind: sourceKind(source) }))
    }
  }
  return copy
}

export function factRecordsByScope(state) {
  const scopes = new Map()
  for (const item of state.entries) {
    const entry = current(item)
    if (entry.status !== 'active') continue
    const values = scopes.get(item.scopeId) ?? []
    values.push(entry.description)
    scopes.set(item.scopeId, values)
  }
  return Object.fromEntries(Array.from(scopes, ([scope, values]) => [scope, normalizeFacts(values)]))
}

export function importLegacyFacts(scopes, updatedAt = new Date(0).toISOString()) {
  const state = { schema: 2, seq: 0, entries: [] }
  for (const [scopeId, descriptions] of Object.entries(scopes ?? {})) {
    for (const description of normalizeFacts(descriptions)) {
      state.entries.push({ id: `fact-${hash(JSON.stringify([scopeId, description]))}`, scopeId, versions: [{
        revision: 1, seq: ++state.seq, name: label(description), description, status: 'active', updatedAt,
        source: { kind: 'legacy', ref: '.facts.json' },
      }] })
    }
  }
  return migrateLedger(state)
}

function append(state, item, fields, source) {
    source = { ...source, kind: sourceKind(source) }
    const previous = current(item)
    const now = new Date().toISOString()
    const version = { ...previous, ...fields, text: fields.description ?? previous?.description,
    scope: fields.scope ?? previous?.scope ?? (['global', 'user'].includes(item.scopeId) || item.scopeId.startsWith('project:') ? item.scopeId : `project:${item.scopeId}`),
    kind: fields.kind ?? previous?.kind ?? 'fact',
    confidence: fields.confidence ?? previous?.confidence ?? (sourceKind(source) === 'user_said' ? 'high' : 'low'),
    added: previous?.added ?? now, last_used: now, sources: sourceRefs(previous, source),
    revision: (previous?.revision ?? 0) + 1, seq: ++state.seq,
    updatedAt: new Date().toISOString(), source }
  item.versions.push(version)
  return version
}

const view = (item) => ({
  id: item.id, scopeId: item.scopeId, ...current(item), history: item.versions.map(({ seq: _seq, ...version }) => version),
})

/** The memory files he reads and edits: USER.md is what she knows about him, MEMORY.md everything else she holds. */
export const MEMORY_FILES = Object.freeze(['MEMORY.md', 'USER.md'])
const fileItems = (state, name) => state.entries.filter((item) => current(item).status === 'active'
  && !isConfirmationRule(current(item).name) && (current(item).scope === 'user') === (name === 'USER.md'))
const flat = (text) => String(text).trim().replace(/\s+/g, ' ')
// A line carries its confidence only while she is not yet sure of it.
const fileLine = (entry) => `- ${flat(entry.description)}${entry.confidence === 'high' ? '' : ` [${entry.confidence}]`}`

export class MemoryLedger {
  state = importLegacyFacts({})
  tail = Promise.resolve()

  records(scopeId) {
    return structuredClone(this.state.entries.filter((item) => !scopeId || item.scopeId === scopeId).map(view))
  }

  mutate(fn, save) {
    const run = this.tail.then(async () => {
      const draft = structuredClone(this.state)
      const result = fn(draft)
      if (draft.seq !== this.state.seq) await save?.(draft)
      this.state = draft
      return result
    })
    this.tail = run.catch(() => {})
    return run
  }

  legacyWrite(draft, scopeId, values, mode, source) {
    const desired = new Set(normalizeFacts(values))
    const scoped = draft.entries.filter((entry) => entry.scopeId === scopeId)
    const known = new Set(scoped.flatMap(({ versions }) => versions.map(({ description }) => description)))
    for (const item of scoped) {
      const previous = current(item)
      if (mode === 'merge' || previous.status !== 'active' || isConfirmationRule(previous.name) || desired.has(previous.description)) continue
      append(draft, item, { name: previous.name, description: previous.description, evidence: previous.evidence,
        status: 'revoked' }, source)
    }
    for (const description of desired) {
      rejectSensitiveMemory(description)
      if (known.has(description)) {
        const item = scoped.find((item) => current(item).status === 'active' && current(item).description === description)
        if (item && !isConfirmationRule(current(item).name) && source?.ref) this.change(draft, { op: 'raise', id: item.id, revision: current(item).revision }, source)
        continue
      }
      const item = { id: `fact-${randomUUID()}`, scopeId, versions: [] }
      const name = label(description)
      if (isConfirmationRule(name)) throw failure(400, 'Use confirmation settings to manage this rule')
      append(draft, item, { name, description, status: 'active' }, source)
      draft.entries.push(item)
    }
  }

  change(draft, input, source) {
    source = { ...source, kind: sourceKind(source) }
    const { op, id, revision } = input
    if (!['create', 'correct', 'revoke', 'raise', 'lower', 'merge', 'use'].includes(op)) throw failure(400, 'Unsupported memory operation')
    let item = draft.entries.find((entry) => entry.id === id)
    const mergeTarget = op === 'merge' && draft.entries.find((entry) => entry.id === input.otherId)
    const protectedRule = (item && isConfirmationRule(current(item).name))
      || (mergeTarget && isConfirmationRule(current(mergeTarget).name)) || isConfirmationRule(input.name)
    if (protectedRule && op !== 'use' && !isConfirmationRuleSource(source)) throw failure(400, 'Use confirmation settings to manage this rule')
    if (op !== 'create') {
      if (!item) throw failure(404, 'Memory entry not found')
      if (op === 'revoke' && current(item).status === 'revoked') return { ...structuredClone(view(item)), outcome: 'already_revoked' }
      if (current(item).revision !== revision) throw failure(409, 'Memory entry changed; reload first')
      if (current(item).status !== 'active' && !(op === 'correct' && source.kind === 'user_said')) {
        return { ...structuredClone(view(item)), outcome: 'revoked', nextAction: 'Only an explicit user request can restore this memory.' }
      }
    }
    if (op === 'revoke') {
      const previous = current(item)
      append(draft, item, { name: previous.name, description: previous.description, evidence: previous.evidence,
        status: 'revoked' }, source)
      return structuredClone(view(item))
    }
    if (['raise', 'lower', 'merge', 'use'].includes(op)) {
      const previous = current(item)
      if (op === 'use') {
        previous.last_used = new Date().toISOString()
        previous.seq = ++draft.seq
        return structuredClone(view(item))
      }
      const index = levels.indexOf(previous.confidence)
      if (op === 'raise' && previous.sources.some((ref) => sourceIdentity(ref) === sourceIdentity(source))) return structuredClone(view(item))
      const other = mergeTarget
      if (op === 'merge' && (!other || other === item || current(other).status !== 'active')) throw failure(400, 'Invalid memory merge')
      const confidence = op === 'raise' ? levels[Math.min(2, index + 1)] : op === 'lower' ? levels[Math.max(0, index - 1)] : previous.confidence
      const sources = other ? [...previous.sources, ...current(other).sources] : previous.sources
      append(draft, item, { ...previous, confidence, sources,
        status: op === 'lower' && index === 0 ? 'revoked' : 'active' }, source)
      if (other) {
        current(item).sources = sourceRefs({ sources }, source)
        append(draft, other, { ...current(other), status: 'revoked' }, source)
      }
      return structuredClone(view(item))
    }
    const description = String(input.text ?? input.description ?? '').trim().replace(/\s+/g, ' ')
    const name = typeof input.name === 'string' ? input.name.trim() : label(description)
    if (isConfirmationRule(name) && !isConfirmationRuleSource(source)) throw failure(400, 'Use confirmation settings to manage this rule')
    rejectSensitiveMemory(description)
    if (!name || name.length > 160 || !description || description.length > 4000) {
      throw failure(400, 'Memory requires a name and description')
    }
    const scopeId = item?.scopeId ?? input.scope ?? input.scopeId ?? 'global'
    if (typeof scopeId !== 'string' || !/^(?:project:)?[\p{L}\p{N}_-]{1,160}$/u.test(scopeId)) throw failure(400, 'Invalid memory scope')
    if (op === 'create') {
      const historical = draft.entries.filter((record) => record.scopeId === scopeId
        && record.versions.some((version) => version.description === description))
      const existing = historical.find((record) => current(record).status === 'active' && current(record).description === description)
      if (existing) return source?.ref
        ? this.change(draft, { op: 'raise', id: existing.id, revision: current(existing).revision }, source)
        : structuredClone(view(existing))
      if (historical.length) {
        item = historical.sort((a, b) => current(b).seq - current(a).seq)[0]
        if (source.kind !== 'user_said') return { ...structuredClone(view(item)), outcome: 'historical', nextAction: 'Only an explicit user request can restore a historical value.' }
      } else {
        item = { id: `fact-${randomUUID()}`, scopeId, versions: [] }
        draft.entries.push(item)
      }
    }
    const duplicate = draft.entries.find((record) => record !== item && record.scopeId === scopeId
      && current(record).status === 'active' && current(record).description === description)
    if (duplicate) {
      append(draft, item, { ...current(item), status: 'revoked', mergedInto: duplicate.id }, source)
      return this.change(draft, { op: 'raise', id: duplicate.id, revision: current(duplicate).revision }, source)
    }
    const evidence = input.evidence ?? (current(item)?.description === description ? current(item)?.evidence : undefined)
    const confidence = sourceKind(source) === 'user_said' ? 'high' : 'low'
    append(draft, item, { name, description, kind: ['preference', 'rule', 'fact'].includes(input.kind) ? input.kind : current(item)?.kind ?? 'fact',
      confidence, status: 'active', evidence }, source)
    return structuredClone(view(item))
  }

  /** One memory file as he edits it: a line per active entry. `revision` names this exact content. */
  file(name, state = this.state) {
    if (!MEMORY_FILES.includes(name)) throw failure(404, 'Unknown memory file')
    const content = fileItems(state, name).map((item) => `${fileLine(current(item))}\n`).join('')
    return { content, revision: hash(content) }
  }

  /**
   * Write his edit of a memory file back as ledger changes: a line he left alone changes nothing, a line he
   * rewrote corrects its entry, a line he removed revokes it, a new line creates one. Whatever he typed or
   * confirmed (by dropping its confidence tag) ends at high confidence. Run inside one `mutate`, so it is all or nothing.
   */
  editFile(draft, name, content, revision, source) {
    if (typeof content !== 'string' || content.length > 400_000) throw failure(400, 'Invalid memory file')
    if (this.file(name, draft).revision !== revision) throw failure(409, 'Memory changed; reload first')
    const items = fileItems(draft, name)
    const before = items.map((item) => fileLine(current(item)))
    const after = content.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
      .map((line) => `- ${flat(line.replace(/^[-*]\s+/, ''))}`).filter((line) => line.length > 2)
    if (after.length > 500) throw failure(400, 'Too many memory lines')
    // Longest common subsequence: lines outside it form gaps, where a removed line and an added one are the same entry rewritten.
    const lcs = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1))
    for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
    const gaps = [{ removed: [], added: [] }]
    for (let i = 0, j = 0; i < before.length || j < after.length;) {
      if (i < before.length && j < after.length && before[i] === after[j]) { gaps.push({ removed: [], added: [] }); i++; j++ }
      else if (j >= after.length || (i < before.length && lcs[i + 1][j] >= lcs[i][j + 1])) gaps.at(-1).removed.push(items[i++])
      else gaps.at(-1).added.push(after[j++])
    }
    const text = (line) => line.slice(2).replace(/ \[(?:low|medium|high)\]$/, '')
    const pairs = []
    // A line he only moved is the same line; one whose text is intact but whose tag he changed is that entry, confirmed.
    for (const same of [(item, line) => fileLine(current(item)) === line, (item, line) => flat(current(item).description) === text(line)]) {
      for (const gap of gaps) for (const line of [...gap.added]) {
        const from = gaps.find((other) => other.removed.some((item) => same(item, line)))
        if (!from) continue
        const [item] = from.removed.splice(from.removed.findIndex((item) => same(item, line)), 1)
        gap.added.splice(gap.added.indexOf(line), 1)
        if (fileLine(current(item)) !== line) pairs.push([item, line])
      }
    }
    for (const gap of gaps) {
      while (gap.removed.length && gap.added.length) pairs.push([gap.removed.shift(), gap.added.shift()])
      for (const item of gap.removed) pairs.push([item, null])
      for (const line of gap.added) pairs.push([null, line])
    }
    const counts = { created: 0, corrected: 0, revoked: 0 }
    for (const [item, line] of pairs) {
      const previous = item && current(item)
      try {
        if (!line) {
          this.change(draft, { op: 'revoke', id: item.id, revision: previous.revision }, source)
          counts.revoked++
          continue
        }
        const result = item
          ? this.change(draft, { op: 'correct', id: item.id, revision: previous.revision, text: text(line),
            ...(previous.name !== label(previous.description) && { name: previous.name }) }, source)
          : this.change(draft, { op: 'create', text: text(line), scope: name === 'USER.md' ? 'user' : 'global',
            kind: name === 'USER.md' ? 'preference' : 'fact' }, source)
        // Merging into an entry that already says this only raises it one level; his word makes it certain.
        const kept = draft.entries.find((entry) => entry.id === result.id)
        if (current(kept).status === 'active' && current(kept).confidence !== 'high') append(draft, kept, { ...current(kept), confidence: 'high' }, source)
        counts[item ? 'corrected' : 'created']++
      } catch (error) {
        if (!error.statusCode) throw error
        throw failure(error.statusCode, `${error.message}: ${text(line ?? fileLine(previous))}`)
      }
    }
    return counts
  }

  evict(draft, cap = 100) {
    const active = draft.entries.filter((item) => current(item).status === 'active')
    const candidates = active.filter((item) => !(current(item).confidence === 'high' && current(item).sources.some((source) => sourceKind(source) === 'user_said')))
      .sort((a, b) => current(a).last_used.localeCompare(current(b).last_used))
    for (const item of candidates.slice(0, Math.max(0, active.length - cap))) append(draft, item, { ...current(item), status: 'revoked' }, { kind: 'agent_inferred', ref: 'eviction' })
  }

  snapshot(work) {
    const entries = this.state.entries.filter((entry) => applies(entry, work) && current(entry).status === 'active' && current(entry).confidence === 'high')
    return { seq: this.state.seq, facts: entries.map((item) => {
      const entry = current(item)
      return `[${item.id} v${entry.revision}] ${entry.name}：${JSON.stringify(entry.description)}`
    }) }
  }

  updates(work, since = 0) {
    const lines = []
    for (const item of this.state.entries) {
      if (!applies(item, work)) continue
      const entry = current(item)
      if (entry.seq <= since) continue
      const previous = item.versions.findLast((version) => version.seq <= since)
      const identity = `[${item.id} v${entry.revision}]`
      if (entry.status === 'revoked' || entry.confidence !== 'high') {
        // A tombstone names the fact, not its revoked contents.
        if ((previous?.status === 'active' && previous.confidence === 'high') || (since === 0 && entry.status === 'revoked')) lines.push(`${identity} 已撤回：停止使用这个 ID 的所有旧版本。`)
        continue
      }
      lines.push(`${identity} 当前有效：${entry.name}：${JSON.stringify(entry.description)}。替代这个 ID 的所有旧版本。`)
    }
    return { seq: this.state.seq, lines }
  }
}

export async function prepareMemoryChange(input, tasks) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure(400, 'Invalid memory operation')
  if (input.op === 'create' && input.scopeId && !['global', 'user'].includes(input.scopeId) && !input.scopeId.startsWith('project:') && !await tasks?.get(input.scopeId)) {
    throw failure(400, 'Unknown memory task scope')
  }
  const { evidence } = input
  if (!evidence) return { ...input, evidence: undefined }
  const { taskId, cardId, artifactPath } = evidence
  if (typeof taskId !== 'string' || typeof cardId !== 'string') throw failure(400, 'Invalid delivery evidence')
  const task = await tasks?.get(taskId)
  const card = task?.cards?.find((candidate) => candidate.id === cardId && candidate.kind === 'delivery')
  if (!card || (artifactPath !== undefined && !card.artifactRefs?.some(({ path }) => path === artifactPath))) {
    throw failure(400, 'Delivery evidence does not exist')
  }
  return { ...input, evidence: { taskId, cardId, ...(artifactPath ? { artifactPath } : {}) } }
}
