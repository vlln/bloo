// Zero-dependency skill ("用法") store: one versioned SKILL.md per usage the main agent grows from
// conversation. The host owns the file layout, the lifecycle and the version pointer; the model
// only supplies the fixed fields. Layout under <home>/skills:
//   index.json                 lifecycle records
//   <id>/SKILL.md              the version currently in effect (what the loader reads)
//   <id>/versions/v<n>.md      every version ever written
//   <id>/cases.json            example cases of the version in effect (optional; used by scripts/skill-gate.mjs)
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CREDENTIAL } from './notes.mjs'

export const SKILL_STATUSES = Object.freeze(['draft', 'trial', 'active', 'disabled'])
export const SKILL_LIMITS = Object.freeze({ fieldChars: 4000, minCases: 0, maxCases: 10, promptBytes: 12 * 1024, trialMs: 7 * 24 * 60 * 60_000 })
export const SKILL_SOURCES = Object.freeze(['self', 'built-in'])
/** Statuses in which a version is in effect: loaded into her prompt, and run by its trigger. */
export const SKILL_IN_EFFECT = Object.freeze(['trial', 'active'])
const LOADED = new Set(SKILL_IN_EFFECT)
const fail = (message) => Object.assign(new Error(message), { statusCode: 400 })
const clean = (value) => String(value ?? '').trim()

/** Validate the fixed fields of a usage; anything outside this structure is rejected with a reason. */
export function validateSkillDraft(raw = {}) {
  const id = clean(raw.id)
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(id)) throw fail('Skill id must be lowercase letters, digits and hyphens (2-48 chars)')
  const field = (key, label, required = true) => {
    const value = clean(raw[key])
    if (required && !value) throw fail(`Skill requires ${key} (${label})`)
    if (value.length > SKILL_LIMITS.fieldChars) throw fail(`Skill ${key} is too long`)
    return value
  }
  const cases = (Array.isArray(raw.cases) ? raw.cases : []).map((item) => ({ input: clean(item?.input), expect: clean(item?.expect) }))
  if (cases.length < SKILL_LIMITS.minCases || cases.length > SKILL_LIMITS.maxCases || cases.some(({ input, expect }) => !input || !expect)) {
    throw fail(`Skill takes at most ${SKILL_LIMITS.maxCases} example cases, each with input and expect`)
  }
  // The usage text sits in her prompt and in a plain file on disk.
  if (CREDENTIAL.test([raw.when, raw.how, raw.writes, ...cases.flatMap(({ input, expect }) => [input, expect])].join('\n'))) {
    throw fail('Likely credential; a usage cannot hold secrets')
  }
  const trigger = clean(raw.trigger)
  if (trigger && !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(trigger)) throw fail('Skill trigger must be a trigger id')
  // `trigger`: the text is handed over with each trigger wake instead of sitting in every system prompt.
  const load = clean(raw.load)
  if (load && !['always', 'trigger'].includes(load)) throw fail('Skill load must be always or trigger')
  if (load === 'trigger' && !trigger) throw fail('A skill loaded on trigger needs a trigger id')
  return { id, name: field('name', '短名字', false) || id, domain: field('domain', '所属领域', false) || 'general',
    when: field('when', '何时用'), how: field('how', '怎么做'), writes: field('writes', '写到哪'), cases,
    ...(trigger && { trigger }), ...(load === 'trigger' && { load }), reason: field('reason', '这一版为什么改', false) }
}

const oneLine = (text, max = 300) => [...String(text).replace(/\s+/g, ' ').trim()].slice(0, max).join('')

/**
 * The file is a standard skill bundle (`<id>/SKILL.md` with name/description front matter), so the
 * same directory can be mounted as a skill root for other harnesses; the body is the fixed template.
 */
export function renderSkill(skill, { version, feedback = [], source = 'self' }) {
  return [
    '---', `name: ${skill.id}`, `description: ${JSON.stringify(oneLine(`${skill.name}：${skill.when}`))}`,
    `whenToUse: ${JSON.stringify(oneLine(skill.when))}`, '---', '',
    `# ${skill.name}`, '',
    `- id: ${skill.id}`, `- 版本: v${version}`, `- 领域: ${skill.domain}`, ...(skill.trigger ? [`- 触发器: ${skill.trigger}`] : []),
    ...(source === 'built-in' ? ['- 来源: 内置（随产品提供）'] : []), '',
    '## 何时用', skill.when, '',
    '## 怎么做', skill.how, '',
    '## 写到哪', skill.writes, '',
    '## 怎么算对', ...(skill.cases.length ? skill.cases.map(({ input, expect }, index) => `${index + 1}. 输入：${input}\n   期望：${expect}`) : ['- （没有写示例）']), '',
    '## 反馈记录', ...(feedback.length ? feedback.map(({ version: v, at, reason }) => `- v${v} ${at.slice(0, 10)}：${reason}`) : ['- （还没有）']), '',
  ].join('\n')
}

export class SkillStore {
  constructor(home, { now = () => new Date() } = {}) {
    this.dir = join(home, 'skills')
    this.index = join(this.dir, 'index.json')
    this.now = now
    this.tail = Promise.resolve()
    this.listeners = new Set()
  }

  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async #read() {
    try {
      const parsed = JSON.parse(await readFile(this.index, 'utf8'))
      return { version: 1, items: Array.isArray(parsed?.items) ? parsed.items : [] }
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, items: [] }
      throw error
    }
  }

  async #put(path, text) {
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.tmp-${process.pid}-${Date.now()}`
    await writeFile(temp, text, 'utf8')
    await rename(temp, path)
  }

  #change(fn) {
    const run = this.tail.then(async () => {
      const state = await this.#read()
      const promoted = this.#promote(state)
      const result = await fn(state)
      if (result !== undefined || promoted) await this.#put(this.index, `${JSON.stringify(state, null, 2)}\n`)
      if (result !== undefined) for (const listener of this.listeners) { try { listener(result) } catch { /* never break a write */ } }
      return result
    })
    this.tail = run.catch(() => {})
    return run
  }

  /** A trial version nobody rolled back for the trial period becomes active without asking. */
  #promote(state) {
    let changed = false
    for (const item of state.items) {
      if (item.status === 'trial' && this.now().getTime() - Date.parse(item.trialSince) >= SKILL_LIMITS.trialMs) {
        item.status = 'active'
        item.history.push({ version: item.version, at: this.now().toISOString(), action: 'activated', actor: 'host' })
        changed = true
      }
    }
    return changed
  }

  #public(item) {
    const { history, disabledFrom, ...record } = item
    return { ...record, source: item.source ?? 'self', versions: [...new Set(history.filter(({ action }) => action === 'written').map(({ version }) => version))] }
  }

  async list() {
    await this.tail
    const state = await this.#read()
    if (this.#promote(state)) await this.#change(() => undefined)
    return state.items.map((item) => this.#public(item))
  }

  async get(id) {
    return (await this.list()).find((item) => item.id === id) ?? null
  }

  async read(id, version) {
    const item = await this.get(clean(id))
    if (!item) throw fail('Unknown skill')
    const wanted = version === undefined ? item.version ?? item.draft ?? item.versions.at(-1) : Number(version)
    if (!item.versions.includes(wanted)) throw fail('Unknown skill version')
    return { ...item, shownVersion: wanted, text: await readFile(join(this.dir, item.id, 'versions', `v${wanted}.md`), 'utf8') }
  }

  /**
   * Write a new version. It takes effect as `trial` (or stays a `draft` when asked); older versions are kept.
   * `origin: 'built-in'` is the host-only path for usages shipped with the product: same record, same
   * files and versions, marked `source: 'built-in'`; a built-in never overwrites a usage she wrote herself.
   */
  async write(raw, { source, draft = false, gate, origin = 'self', status = 'trial' } = {}) {
    const skill = validateSkillDraft(raw)
    if (!SKILL_SOURCES.includes(origin) || !['trial', 'active'].includes(status)) throw fail('Invalid skill origin or status')
    if (origin === 'built-in' && gate !== 'skip') throw fail('Built-in skills are installed by the host')
    return this.#change(async (state) => {
      const at = this.now().toISOString()
      let item = state.items.find((entry) => entry.id === skill.id)
      if (item && (item.source ?? 'self') !== origin && origin === 'built-in') throw fail('A self-written skill already uses this id')
      if (!item) {
        item = { id: skill.id, source: origin, createdAt: at, history: [], latest: 0 }
        state.items.push(item)
      }
      const version = item.latest + 1
      const feedback = [...item.history.filter(({ action, reason }) => action === 'written' && reason).map(({ version: v, at: t, reason }) => ({ version: v, at: t, reason })),
        ...(skill.reason ? [{ version, at, reason: skill.reason }] : [])]
      const text = renderSkill(skill, { version, feedback, source: item.source ?? 'self' })
      await this.#put(join(this.dir, skill.id, 'versions', `v${version}.md`), text)
      await this.#put(join(this.dir, skill.id, 'versions', `v${version}.cases.json`), `${JSON.stringify(skill.cases, null, 2)}\n`)
      item.history.push({ version, at, action: 'written', ...(skill.reason && { reason: skill.reason }), ...(source && { source }),
        ...(origin === 'built-in' && { origin }),
        // A rewrite of a trigger-loaded usage stays trigger-loaded unless it drops the trigger.
        fields: { name: skill.name, domain: skill.domain, when: skill.when, trigger: skill.trigger ?? null,
          load: skill.load ?? (skill.trigger && item.load === 'trigger' ? 'trigger' : 'always'), cases: skill.cases.length } })
      item.latest = version
      item.updatedAt = at
      if (!item.version) Object.assign(item, item.history.at(-1).fields)
      // What she writes takes effect at once: the fixed fields and the secret check above are the only bar.
      // A replay is a developer's regression tool (scripts/skill-gate.mjs), not a condition. He can roll it back.
      if (draft && item.version) item.draft = version
      // A new version never switches a disabled usage back on; that stays the user's call.
      else await this.#effect(item, version, draft ? 'draft' : item.status === 'disabled' ? 'disabled' : status, at)
      delete item.gate
      return this.#public(item)
    })
  }

  async #effect(item, version, status, at) {
    const base = join(this.dir, item.id)
    await this.#put(join(base, 'SKILL.md'), await readFile(join(base, 'versions', `v${version}.md`), 'utf8'))
    await this.#put(join(base, 'cases.json'), await readFile(join(base, 'versions', `v${version}.cases.json`), 'utf8'))
    Object.assign(item, item.history.find((entry) => entry.action === 'written' && entry.version === version)?.fields)
    item.version = version
    item.status = status
    // Versions that have been in effect; rollback may only return to one of these.
    if (status !== 'draft') item.effective = [...new Set([...(item.effective ?? []), version])]
    if (status === 'trial') item.trialSince = at
    if (status !== 'disabled') delete item.disabledFrom
    delete item.draft
  }

  #transition(id, action, apply, { source, reason } = {}) {
    return this.#change(async (state) => {
      const item = state.items.find((entry) => entry.id === clean(id))
      if (!item) throw fail('Unknown skill')
      const at = this.now().toISOString()
      await apply(item, at)
      item.updatedAt = at
      item.history.push({ version: item.version, at, action, ...(reason && { reason: clean(reason) }), ...(source && { source }) })
      return this.#public(item)
    })
  }

  /** Point the skill back at an earlier version (default: the one written before the current one). */
  rollback(id, { version, source, reason } = {}) {
    return this.#transition(id, 'rolled-back', async (item, at) => {
      const allowed = (item.effective ?? []).filter((v) => v !== item.version)
      const target = version === undefined ? allowed.filter((v) => v < item.version).at(-1) : Number(version)
      if (!allowed.includes(target)) throw fail('No earlier version that was in effect to roll back to')
      await this.#effect(item, target, 'trial', at)
    }, { source, reason })
  }

  /** Put a draft into effect, or re-enable a disabled skill. */
  activate(id, { source } = {}) {
    return this.#transition(id, 'activated', async (item, at) => {
      delete item.gate
      if (item.draft) return this.#effect(item, item.draft, item.status === 'disabled' ? 'disabled' : 'trial', at)
      if (item.status === 'draft' && item.version) return this.#effect(item, item.version, 'trial', at)
      if (item.status !== 'disabled' || !item.version) throw fail('Skill is already in effect')
      const before = item.disabledFrom
      if ((item.source ?? 'self') !== 'built-in') return this.#effect(item, item.version, 'trial', at)
      // A built-in ships with the release and has no trial of its own to restart: it comes back as it was switched off.
      const status = LOADED.has(before?.status) ? before.status : 'active'
      await this.#effect(item, item.version, status, at)
      if (status === 'trial' && before.trialSince) item.trialSince = before.trialSince
    }, { source })
  }

  /**
   * Versions an earlier release left waiting for a replay (it used to be a condition for taking effect)
   * go into effect now; one that could not be replayed is treated the same way.
   */
  async releaseHeld() {
    const held = (await this.list()).filter((item) => ['pending', 'blocked'].includes(item.gate?.state))
    const released = []
    for (const { id, gate } of held) {
      released.push(await this.#transition(id, 'released', async (item, at) => {
        delete item.gate
        if (item.draft === gate.version || (item.status === 'draft' && item.version === gate.version)) {
          await this.#effect(item, gate.version, item.status === 'disabled' ? 'disabled' : 'trial', at)
        }
      }))
    }
    return released
  }

  disable(id, { source, reason } = {}) {
    return this.#transition(id, 'disabled', (item) => {
      // Kept so switching it back on can return a built-in to the state it was in.
      if (LOADED.has(item.status)) item.disabledFrom = { status: item.status, ...(item.status === 'trial' && { trialSince: item.trialSince }) }
      item.status = 'disabled'
    }, { source, reason })
  }

  /** Record the result of replaying this skill's cases; kept on the record as `lastEval`. */
  recordEval(id, { passRate, baseline, at } = {}) {
    return this.#transition(id, 'evaluated', (item, now) => {
      if (!(passRate >= 0 && passRate <= 1)) throw fail('passRate must be between 0 and 1')
      item.lastEval = { at: at ?? now, passRate, ...(baseline !== undefined && { baseline }) }
    })
  }

  /** The usage text handed over with a trigger wake, or null when the usage is not in effect. */
  async effectiveText(id) {
    const item = await this.get(clean(id))
    if (!item || !LOADED.has(item.status)) return null
    const text = await readFile(join(this.dir, item.id, 'SKILL.md'), 'utf8').catch(() => null)
    return text === null ? null : { ...item, text: text.replace(/^---\n[\s\S]*?\n---\n/, '').trim() }
  }

  /** Text of every skill in effect, for the system prompt; oversized sets fall back to an index. */
  async loaded() {
    const items = (await this.list()).filter((item) => LOADED.has(item.status) && item.load !== 'trigger')
    const skills = []
    let bytes = 0
    for (const item of items) {
      const text = await readFile(join(this.dir, item.id, 'SKILL.md'), 'utf8').catch(() => null)
      if (text === null) continue
      bytes += Buffer.byteLength(text)
      skills.push({ ...item, text: bytes <= SKILL_LIMITS.promptBytes ? text : null })
    }
    return skills
  }
}

const HEADER = `# 用法
用法是你自己长出来的固定办事流程，由宿主保管、带版本。
- 他交代“以后遇到某类事情按什么流程做”时，用 skill write 落成一份用法（何时用、怎么做、写到哪、怎么算对），做法只用已有工具：笔记用 note，到点或外部事件才启动的再加 trigger_register。语气风格、称呼、表达习惯等偏好属于人设或记忆，不要用 skill write。
- 新写的一版写完就生效，不用等验证；是否生效以 skill 返回的 status 为准（trial 和 active 才会被加载），照实转述，并在当次回复里告诉他你写了什么，他可以在「设置 → 能力 → 用法」里撤回或停用。他纠正做法就再 write 一版并写 reason，改坏了用 rollback。
- 输入符合某份用法的“何时用”时直接照做，不再问他，也不重写用法；其余情况照常按你的规则处理。`

export function renderSkillsSection(skills) {
  if (!skills.length) return ''
  const body = skills.map((skill) => skill.text
    ? `<skill id="${skill.id}" status="${skill.status}" version="${skill.version}">\n${skill.text.replace(/^---\n[\s\S]*?\n---\n/, '').trim()}\n</skill>`
    : `<skill id="${skill.id}" status="${skill.status}" version="${skill.version}">何时用：${skill.when}（全文用 skill read 查看）</skill>`).join('\n\n')
  return `${HEADER}\n\n## 现在生效的用法\n${body}`
}
