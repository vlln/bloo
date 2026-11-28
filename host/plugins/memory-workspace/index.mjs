// Cordis host plugin: workspace markdown/JSON memory provider for ctx.memory.
import { mkdir, readFile, appendFile, writeFile, rename } from 'node:fs/promises'
import { readFileSync, existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
function normalizeFacts(items) {
  return [...new Set((Array.isArray(items) ? items : []).map((v) => String(v ?? '').trim()).filter(Boolean))]
}
import { MemoryLedger, factRecordsByScope, importLegacyFacts, migrateLedger } from '../../protocol/memory.mjs'
import { resolvePack, syncPack, DEFAULT_PACK } from './pack.mjs'
import { PersonaChangeStore } from '../../protocol/persona-changes.mjs'
import { CREDENTIAL } from '../../protocol/notes.mjs'
import { personaNoticeText } from './persona-notice.mjs'

function canonicalPath(path) {
  try {
    return realpathSync(path)
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path))
    } catch {
      return path
    }
  }
}

function defaultDataHome(config = {}) {
  if (config?.dataDir) return canonicalPath(config.dataDir)
  if (process.env.WHALE_HOME) return canonicalPath(process.env.WHALE_HOME)
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const legacy = join(dshHome, 'whale-girl')
  return canonicalPath(existsSync(legacy) ? legacy : join(homedir(), '.whale-girl'))
}

export { resolvePack, syncPack, DEFAULT_PACK }

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SEED_FILES = ['DREAMS.md']
// Who she is and how she talks; read into her prompt on every turn.
const PERSONA_FILES = ['IDENTITY.md', 'SOUL.md']
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode })

export const FILE_BUDGET = {
  'IDENTITY.md': 20000,
  'SOUL.md': 20000,
  'USER.md': 4000,
  'MEMORY.md': 20000,
}
export const TOTAL_BUDGET = 60000
export const USER_LINES = 40
export const MEMORY_LINES = 60
export const LINE_CHARS = 300
export const DAY_LINES = 200
export const RECENT_DAYS = 3
export const RECENT_LINES = 20
export const RECENT_CHARS = 3000

export const DREAM_SYSTEM = [
  '你在替「鲸鱼娘」合并「昨天」的记忆。只输出一个 JSON 对象，不要解释、不要代码块标记。',
  '{"user":[{"op":"add|raise|lower|merge","id":"fact-…","otherId":"fact-…","text":"…","why":"…"}],"memory":[…],"note":"一句话说明"}',
  '规则：',
  '- 只写材料里能确认的事：这个人在意/决定/发生过的事，不写新闻标题。',
  '- USER 只放关于用户的稳定偏好与事实。新增记忆均为 agent_inferred / low，不能创建 high。',
  '- MEMORY 放长期事实与决定；每条不超过 300 字。',
  '- 已有条目仍然成立就保留；确认用 raise、反驳用 lower；merge 保留双方来源。使用材料里的账本 ID，不能改写用户纠正。',
  '- USER 最多 40 条、MEMORY 最多 60 条；超了删最久没被提到的。',
].join('\n')

export function dayKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function timeKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** `- text [observed: 2026-10-30; source: user]` */
export function parseEntry(line) {
  const match = /^-\s+(.*?)\s+\[observed: (\d{4}-\d{2}-\d{2}); source: (user|agent|web)\]$/.exec(String(line ?? '').trim())
  if (!match) return undefined
  return { text: match[1], observed: match[2], source: match[3] }
}

export function formatEntry(text, observed, source = 'agent') {
  return `- ${String(text).slice(0, LINE_CHARS)} [observed: ${observed}; source: ${source}]`
}

export function entryLines(raw) {
  return String(raw ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => parseEntry(line) !== undefined)
}

export function headerLines(raw) {
  return String(raw ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '' && parseEntry(line) === undefined)
}

export function clipLine(text) {
  return String(text ?? '')
    .replace(/^\s*-\s+/, '')
    .replace(/\s*\[observed:.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LINE_CHARS)
}

export function evict(lines, cap) {
  const parsed = lines.map((line) => ({ line, entry: parseEntry(line) }))
  while (parsed.length > cap) {
    let oldest = 0
    for (let i = 1; i < parsed.length; i += 1) {
      if ((parsed[i].entry?.observed ?? '9999-99-99') < (parsed[oldest].entry?.observed ?? '9999-99-99')) oldest = i
    }
    parsed.splice(oldest, 1)
  }
  return parsed.map((item) => item.line)
}

export async function writeAtomic(path, text, options) {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}-${randomUUID()}`
  await writeFile(temp, text, options)
  await rename(temp, path)
}

export function recentFlow(workspace, now = new Date(), days = RECENT_DAYS) {
  const blocks = []
  let total = 0
  const dateRef = now instanceof Date ? now : new Date(now)
  const count = Math.max(1, Number(days) || RECENT_DAYS)
  for (let back = 0; back < count; back += 1) {
    const day = dayKey(new Date(dateRef.getTime() - back * 86_400_000))
    let raw = ''
    try {
      raw = readFileSync(join(workspace, 'memory', `${day}.md`), 'utf8')
    } catch {
      continue
    }
    const body = raw
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line.trim() && !/^-\s*(?:\d{2}:\d{2}\s*)?(收件箱空|通知窗口外|删掉 \d+ 个空白对话)/.test(line.trim()))
      .slice(-RECENT_LINES)
      .join('\n')
    if (!body) continue
    const block = `### ${day}\n${body}`
    const room = RECENT_CHARS - total
    if (room <= 120) break
    if (block.length > room) {
      blocks.push(`${block.slice(0, room)}\n（已截断）`)
      break
    }
    blocks.push(block)
    total += block.length
  }
  return blocks.join('\n\n')
}

export function readFactsSync(workspace) {
  try { return factRecordsByScope(readFactLedger(workspace)) } catch { return {} }
}

function readFactLedger(workspace) {
  const path = join(workspace, '.facts.json')
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed?.schema === 2) {
      if (!Number.isSafeInteger(parsed.seq) || !Array.isArray(parsed.entries)) throw new Error('Invalid fact ledger')
      return migrateWorkspaceLedger(workspace, migrateLedger(parsed))
    }
    return migrateWorkspaceLedger(workspace, importLegacyFacts(parsed, statSync(path).mtime.toISOString()))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return migrateWorkspaceLedger(workspace, importLegacyFacts({}))
  }
}

function migrateWorkspaceLedger(workspace, state) {
  if (state.workspaceMigrated) return state
  const ledger = new MemoryLedger()
  for (const file of ['USER.md', 'MEMORY.md', 'NOTES.md']) {
    let raw = ''
    try { raw = readFileSync(join(workspace, file), 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error }
    for (const line of raw.split('\n')) {
      if (!line.trim() || line.startsWith('#') || /^\s*-\s*\[[xX]\]/.test(line)) continue
      const parsed = parseEntry(line)
      const text = parsed?.text ?? line.replace(/^\s*-\s*(?:\[ \]\s*)?/, '').trim()
      if (!text || state.entries.some((item) => item.versions.some((entry) => entry.description === text))) continue
      try {
        const entry = ledger.change(state, { op: 'create', text, scope: file === 'USER.md' ? 'user' : 'global', kind: file === 'USER.md' ? 'preference' : 'fact' },
          { kind: parsed?.source === 'user' ? 'user_said' : 'agent_inferred', ref: `migration:${file}${file === 'NOTES.md' && /^\s*-\s*\[ \]/.test(line) ? ':open' : ''}` })
        const version = state.entries.find((item) => item.id === entry.id).versions.at(-1)
        state.entries.find((item) => item.id === entry.id).id = `fact-${createHash('sha256').update(`${file}:${text}`).digest('hex').slice(0, 24)}`
        if (parsed?.source !== 'user') version.confidence = file === 'NOTES.md' ? 'low' : 'medium'
      } catch (error) { if (error.statusCode !== 400) throw error }
    }
  }
  state.workspaceMigrated = true
  return state
}

async function renderViews(workspace, state) {
  const entries = state.entries.map((item) => ({ id: item.id, ...item.versions.at(-1) })).filter((entry) => entry.status === 'active')
  for (const file of ['USER.md', 'MEMORY.md']) {
    const selected = entries.filter((entry) => (entry.scope === 'user') === (file === 'USER.md'))
    await writeAtomic(join(workspace, file), `# ${file} — read-only ledger view\n\n${selected.map((entry) => `- [${entry.id} v${entry.revision}; ${entry.confidence}] ${entry.text}`).join('\n')}\n`)
  }
}

function formatFactsSection(factsByScope) {
  const lines = []
  for (const [scopeId, items] of Object.entries(factsByScope ?? {})) {
    const clean = normalizeFacts(items)
    if (!clean.length) continue
    lines.push(`### ${scopeId}`)
    for (const item of clean) lines.push(`- ${item}`)
  }
  return lines.join('\n')
}

export function estimateTokens(text) {
  return Math.ceil([...String(text)].reduce((n, char) => n + (/[^\x00-\x7f]/.test(char) ? 1 : 0.34), 0))
}

function tokenClip(text, budget) {
  let used = 0
  let out = ''
  for (const char of String(text)) {
    used += /[^\x00-\x7f]/.test(char) ? 1 : 0.34
    if (used > budget) break
    out += char
  }
  return out
}

export function renderBootstrap(workspace, { entries, taskSnapshot = '（没有未完成的事）', compactTaskSnapshot = taskSnapshot, personaDir } = {}) {
  const high = entries ?? readFactLedger(workspace).entries.map((item) => ({ id: item.id, ...item.versions.at(-1) })).filter((entry) => entry.status === 'active' && entry.confidence === 'high')
  const identity = ['IDENTITY.md', 'SOUL.md'].map((file) => {
    // The copy in effect when there is one: a change that failed a cheap check never reaches her prompt, even for one turn.
    for (const path of [personaDir && join(personaDir, 'accepted', file), join(workspace, file)]) {
      try { if (path) return tokenClip(readFileSync(path, 'utf8'), FILE_BUDGET[file]) } catch {}
    }
    return ''
  }).filter(Boolean)
  const rules = readFileSync(join(PACKAGE_ROOT, 'personas', 'RULES.md'), 'utf8')
  const base = [...identity, rules].join('\n\n')
  const memory = high.filter((entry) => entry.status !== 'revoked' && entry.confidence === 'high')
    .map((entry) => `- 记忆 ID：${entry.id}；内容：${entry.text}`).join('\n')
  const headings = '\n\n# 我记得的事\n\n\n# 现在开着的事\n'
  const available = Math.max(0, TOTAL_BUDGET - estimateTokens(base + headings))
  const tasks = estimateTokens(base + headings + memory + taskSnapshot) > TOTAL_BUDGET ? compactTaskSnapshot : taskSnapshot
  const taskText = tokenClip(tasks, available)
  const memoryText = tokenClip(memory, Math.max(0, available - estimateTokens(taskText)))
  return `${base}\n\n# 我记得的事\n${memoryText}\n\n# 现在开着的事\n${taskText}`
}


export function parseDream(text) {
  const body = String(text ?? '').replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim()
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('no json object')
  const parsed = JSON.parse(body.slice(start, end + 1))
  const list = (value) => (Array.isArray(value) ? value : [])
  return {
    user: list(parsed.user),
    memory: list(parsed.memory),
    note: typeof parsed.note === 'string' ? parsed.note.trim() : '',
  }
}

export function applyOps(lines, ops, today) {
  const counts = { add: 0, update: 0, delete: 0 }
  const out = [...lines]
  const updates = []
  const deletes = []
  for (const op of ops ?? []) {
    if (op?.op === 'add') {
      const text = clipLine(op.text)
      if (!text) continue
      const source = op.source === 'user' ? 'user' : 'agent'
      out.push(formatEntry(text, op.date || today, source))
      counts.add += 1
      continue
    }
    if (op?.op === 'upsert') {
      const match = /^[um]?(\d+)$/.exec(String(op.id ?? ''))
      const index = match ? Number(match[1]) - 1 : -1
      if (index >= 0 && index < lines.length) {
        updates.push([index, op])
      } else {
        const text = clipLine(op.text)
        if (!text) continue
        const source = op.source === 'user' ? 'user' : 'agent'
        out.push(formatEntry(text, op.date || today, source))
        counts.add += 1
      }
      continue
    }
    if (op?.op !== 'update' && op?.op !== 'delete') continue
    const match = /^[um]?(\d+)$/.exec(String(op.id ?? ''))
    if (!match) continue
    const index = Number(match[1]) - 1
    if (index < 0 || index >= lines.length) continue
    if (op.op === 'update') updates.push([index, op])
    else deletes.push(index)
  }
  for (const [index, op] of updates) {
    const text = clipLine(op.text)
    const old = parseEntry(lines[index])
    if (text && old) out[index] = formatEntry(text, op.date || old.observed, op.source || old.source)
    counts.update += 1
  }
  for (const index of [...new Set(deletes)].sort((a, b) => b - a)) {
    out.splice(index, 1)
    counts.delete += 1
  }
  return { lines: out, counts }
}

export async function seedWorkspace(workspace, seedsId, packageRoot = PACKAGE_ROOT) {
  const seeds = join(packageRoot, 'personas', 'seeds', seedsId || 'whale-girl')
  const seedDir = join(packageRoot, 'workspace')
  const seeded = []
  await mkdir(workspace, { recursive: true })
  for (const name of SEED_FILES) {
    const target = join(workspace, name)
    if (existsSync(target)) continue
    for (const from of [join(seeds, name), join(seedDir, name)]) {
      if (!existsSync(from)) continue
      try {
        await writeFile(target, readFileSync(from))
        seeded.push(name)
        break
      } catch {
        // Skip unreadable templates.
      }
    }
  }
  const agents = join(workspace, 'AGENTS.md')
  if (!existsSync(agents) && existsSync(join(seedDir, 'AGENTS.md'))) {
    await writeFile(agents, readFileSync(join(seedDir, 'AGENTS.md'))).catch(() => {})
    seeded.push('AGENTS.md')
  }
  return seeded
}

export async function stripProtocol(workspace) {
  const agentsPath = join(workspace, 'AGENTS.md')
  const raw = await readFile(agentsPath, 'utf8').catch(() => '')
  if (!raw.includes('<!-- whale-girl:protocol -->')) return
  const next = raw.replace(/<!-- whale-girl:protocol -->[\s\S]*?<!-- \/whale-girl:protocol -->\n?/, '').replace(/\s*$/, '\n')
  await writeFile(agentsPath, next).catch(() => {})
}

export async function appendMemory(workspace, day, line) {
  const memoryDir = join(workspace, 'memory')
  const path = join(memoryDir, `${day}.md`)
  try {
    await appendFile(path, `${line}\n`)
  } catch {
    await mkdir(memoryDir, { recursive: true }).catch(() => {})
    await appendFile(path, `${line}\n`).catch(() => {})
  }
  const raw = await readFile(path, 'utf8').catch(() => '')
  const lines = raw.split('\n').filter((item) => item.trim())
  if (lines.length > DAY_LINES) {
    await mkdir(join(memoryDir, 'archive'), { recursive: true })
    await appendFile(join(memoryDir, 'archive', `${day}.md`), `${lines.slice(0, -DAY_LINES).join('\n')}\n`)
    await writeFile(path, `${lines.slice(-DAY_LINES).join('\n')}\n`)
  }
}

export async function refreshRules(workspace, packageRoot = PACKAGE_ROOT) {
  const target = join(workspace, 'AGENTS.md')
  const current = await readFile(target, 'utf8').catch(() => null)
  if (current === null) return false
  let seed = ''
  try {
    seed = readFileSync(join(packageRoot, 'workspace', 'AGENTS.md'), 'utf8')
  } catch {
    return false
  }
  if (!seed.trim() || current.trim() === seed.trim()) return false
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  await writeFile(`${target}.bak-${stamp}`, current).catch(() => {})
  await writeFile(target, seed)
  await appendMemory(workspace, dayKey(new Date()), `- 换掉了过时的操作规则（旧文件存为 AGENTS.md.bak-${stamp}）`)
  return true
}

export async function migrateNotes(workspace) {
  await mkdir(join(workspace, 'memory'), { recursive: true }).catch(() => {})
}

export async function notesChange(workspace, notesSeenPath) {
  return '（NOTES 已退役；任务状态使用 Task）'
}


function tokenizeQuery(query) {
  const clean = String(query ?? '').trim().toLowerCase()
  if (!clean) return []
  const tokens = new Set()
  for (const part of clean.split(/\s+/)) {
    if (!part) continue
    tokens.add(part)
    if (/[\u4e00-\u9fff]/.test(part) && part.length >= 2) {
      for (let i = 0; i <= part.length - 2; i += 1) {
        tokens.add(part.slice(i, i + 2))
      }
    }
  }
  return [...tokens]
}

function scoreSnippet(text, query, tokens) {
  const hay = String(text ?? '').toLowerCase()
  if (!hay || !query) return 0
  let score = 0
  const qLower = query.trim().toLowerCase()
  if (hay.includes(qLower)) score += 10
  for (const token of tokens) {
    if (hay.includes(token)) score += token.length >= 3 ? 3 : 1
  }
  return score
}

/** Search across workspace files: .facts.json, USER.md, MEMORY.md, NOTES.md, and daily journals. */
export async function searchWorkspaceMemory(workspace, query, { limit = 10, scopes } = {}) {
  const cleanQuery = String(query ?? '').trim()
  if (!cleanQuery) return []
  const tokens = tokenizeQuery(cleanQuery)
  const wanted = scopes ? new Set(scopes) : null
  const hits = []

  const include = (scope) => !wanted || wanted.has(scope)

  if (include('facts') || include('user') || include('memory')) {
    for (const item of readFactLedger(workspace).entries) {
      const entry = item.versions.at(-1)
      if (entry.status !== 'active') continue
      const score = scoreSnippet(entry.text, cleanQuery, tokens)
      if (score > 0) hits.push({ source: `facts:${item.scopeId}`, id: item.id, revision: entry.revision,
        confidence: entry.confidence, title: entry.name, snippet: `[${entry.confidence}] ${entry.text}`, score })
    }
  }

  if (include('experiences')) {
    const memoryDir = join(workspace, 'memory')
    let files = []
    try {
      files = readdirSync(memoryDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse()
    } catch {
      files = []
    }
    for (const file of files) {
      const day = file.slice(0, 10)
      const raw = await readFile(join(memoryDir, file), 'utf8').catch(() => '')
      raw.split('\n').forEach((line, idx) => {
        const trimmed = line.trim()
        if (!trimmed) return
        const s = scoreSnippet(trimmed, cleanQuery, tokens)
        if (s > 0) {
          hits.push({
            source: `memory/${file}`,
            id: `${day}:${idx + 1}`,
            title: `日记 (${day})`,
            snippet: trimmed.replace(/^-\s*/, ''),
            score: s,
          })
        }
      })
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Number(limit) || 10))
}

/** Create the workspace memory provider conforming to MemoryService.registerProvider(). */
export function createWorkspaceMemoryProvider({ workspace, packageRoot = PACKAGE_ROOT, tasks, home } = {}) {
  // Her own persona changes are recorded here with the text they replaced; what he writes is recorded as in effect.
  // Beside the workspace in a content home, so the record is not one of the files she works in.
  const personaDir = home ? join(home, 'persona') : basename(workspace) === 'workspace' ? join(dirname(workspace), 'persona') : join(workspace, '.persona')
  // The only bar a change of hers has to clear; the same three his own save is held to.
  const personaCheck = (id, content) => estimateTokens(content) > FILE_BUDGET[id] ? 'too-long' : CREDENTIAL.test(content) ? 'secret' : null
  const personaChanges = new PersonaChangeStore({ dir: personaDir, workspace, check: personaCheck })
  const personaBaseline = { run: null, set: false }
  if (!workspace) throw new TypeError('workspace path is required for workspace memory provider')

  let memory
  const ledger = new MemoryLedger()
  ledger.state = readFactLedger(workspace)
  const save = async (state) => {
    await writeAtomic(join(workspace, '.facts.json'), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    await renderViews(workspace, state)
  }
  const records = () => memory ? memory.facts.records() : ledger.records()
  let personaWrites = Promise.resolve()
  const personaFile = async (id) => {
    const content = await readFile(join(workspace, id), 'utf8').catch(() => '')
    return { id, kind: 'persona', content, revision: createHash('sha256').update(content).digest('hex').slice(0, 24) }
  }
  const change = (input, source) => memory ? memory.facts.change(input, source) : ledger.mutate((draft) => ledger.change(draft, input, source), save)
  const applyPreferenceOps = async (target = 'memory', ops = [], { dream = false, ref = 'preferences' } = {}) => {
    const counts = { add: 0, update: 0, delete: 0 }
    for (const op of ops) {
      const selected = records().filter((entry) => entry.status === 'active' && (entry.scope === 'user') === (target === 'user'))
      const entry = selected.find((entry) => entry.id === op.id)
      const source = { kind: !dream && ['user', 'user_said'].includes(op.source) ? 'user_said' : 'agent_inferred', ref: op.ref || ref }
      if (entry) {
        const action = dream ? ({ update: 'lower', delete: 'lower', raise: 'raise', lower: 'lower', merge: 'merge' }[op.op]) : op.op === 'delete' ? 'revoke' : op.op === 'raise' || op.op === 'lower' ? op.op : 'correct'
        if (!action) continue
        if (dream && action === 'raise' && entry.confidence !== 'low') continue
        await change({ op: action, id: entry.id, revision: entry.revision, text: op.text, otherId: op.otherId }, source)
        counts[op.op === 'delete' ? 'delete' : 'update']++
      } else if (['add', 'upsert'].includes(op.op) && op.text) {
        if (dream && selected.some((entry) => entry.text === String(op.text).trim().replace(/\s+/g, ' '))) continue
        await change({ op: 'create', text: op.text, scope: target === 'user' ? 'user' : 'global', kind: target === 'user' ? 'preference' : 'fact' }, source)
        counts.add++
      }
    }
    return { target, counts, total: records().filter((entry) => entry.status === 'active').length }
  }
  return {
    bindMemory: (service) => { memory = service },
    initialize: async (service) => {
      if (tasks?.create) {
        for (const entry of records().filter((entry) => entry.status === 'active' && entry.source?.ref === 'migration:NOTES.md:open')) {
          const id = `note-${entry.id}`
          if (!await tasks.get(id)) await tasks.create({ id, title: entry.text, description: entry.text })
          await service.ledger.mutate((draft) => service.ledger.change(draft, { op: 'revoke', id: entry.id, revision: entry.revision }, { kind: 'agent_inferred', ref: `migration:task:${id}` }), save)
        }
      }
      await save(service.ledger.state)
    },
    loadFactsSync: () => readFactsSync(workspace),
    loadFactLedgerSync: () => readFactLedger(workspace),
    saveFactLedger: save,
    readPersonaFiles: () => Promise.all(PERSONA_FILES.map(personaFile)),
    personaChanges,
    /**
     * Before her first turn or tool call in this process, whatever is on disk is the text in effect: the seeded
     * files of a first run, a pack update, an edit made while the host was down. Nothing of hers has run yet.
     */
    personaBaseline: () => {
      personaBaseline.run ??= personaChanges.adopt().then(() => { personaBaseline.set = true }, () => { personaBaseline.run = null })
      return personaBaseline.run
    },
    notePersonaChange: async (change) => {
      const now = new Date()
      await appendMemory(workspace, dayKey(now), `- ${timeKey(now)} 我改了自己的 ${change.file}（第 ${change.id} 次改动，已生效，他可以撤回）`).catch(() => {})
    },
    /** His one-click undo of a change of hers; the files tab reloads the file afterwards. */
    revertPersonaChange: (changeId) => {
      const run = personaWrites.then(async () => {
        const change = await personaChanges.revert(changeId)
        const now = new Date()
        await appendMemory(workspace, dayKey(now), `- ${timeKey(now)} 他在网页上撤回了我对 ${change.file} 的第 ${change.id} 次改动`).catch(() => {})
        return { change, file: await personaFile(change.file) }
      })
      personaWrites = run.catch(() => {})
      return run
    },
    writePersonaFile: (id, content, revision) => {
      const run = personaWrites.then(async () => {
        if (!PERSONA_FILES.includes(id)) throw failure(404, 'Unknown file')
        if (typeof content !== 'string' || !content.trim()) throw failure(400, 'Persona file cannot be empty')
        // Past its budget the prompt would silently cut the file short.
        if (estimateTokens(content) > FILE_BUDGET[id]) throw failure(413, 'Persona file is too long')
        if (CREDENTIAL.test(content)) throw failure(400, 'Likely credential; a persona file cannot hold secrets')
        if ((await personaFile(id)).revision !== revision) throw failure(409, 'File changed; reload first')
        // His edit is his: in effect at once and not listed among her changes.
        await personaChanges.accept(id, { by: 'user', content: content.endsWith('\n') ? content : `${content}\n` })
        const now = new Date()
        await appendMemory(workspace, dayKey(now), `- ${timeKey(now)} 他在网页上改了我的 ${id}`).catch(() => {})
        return personaFile(id)
      })
      personaWrites = run.catch(() => {})
      return run
    },
    readPreferences: async (target = 'user') => {
      return records().filter((entry) => entry.status === 'active' && (entry.scope === 'user') === (target === 'user'))
    },
    applyPreferenceOps,
    appendDaily: async (text, now = new Date()) => {
      const d = now instanceof Date ? now : new Date(now)
      const clean = String(text ?? '').trim()
      if (!clean) return false
      const formatted = clean.startsWith('-') ? clean : `- ${timeKey(d)} ${clean}`
      await appendMemory(workspace, dayKey(d), formatted)
      return true
    },
    readRecentFlow: async (days = RECENT_DAYS, now = new Date()) => recentFlow(workspace, now, days),
    readNotes: async () => '',
    search: async (query, options = {}) => searchWorkspaceMemory(workspace, query, { ...options, scopes: ['experiences'] }),
    renderBootstrap: (options) => renderBootstrap(workspace, { ...options, personaDir: personaBaseline.set ? personaDir : undefined }),
    dream: async (day, askModel, options = {}) => {
      const raw = await readFile(join(workspace, 'memory', `${day}.md`), 'utf8').catch(() => '')
      if (!raw.trim() && !options.conversation) return { skipped: true, reason: 'empty' }
      if (options.requireSaid && !raw.includes('她说')) return { skipped: true, reason: 'no-said-marker' }
      const ops = parseDream(await askModel(`${raw}\n${options.conversation || ''}\n${JSON.stringify(records())}`, `${DREAM_SYSTEM}\n只能 add(low)、raise/lower 或 merge(保留双方来源)。不能创建 high。使用账本 ID。`, 3000))
      const user = await applyPreferenceOps('user', ops.user, { dream: true, ref: `dream:${day}` })
      const result = await applyPreferenceOps('memory', ops.memory, { dream: true, ref: `dream:${day}` })
      await appendFile(join(workspace, 'DREAMS.md'), `\n## ${day}\n${ops.note}\n`)
      return { skipped: false, day, note: ops.note, userCounts: user.counts, memoryCounts: result.counts }
    },
    init: async () => {
      await mkdir(join(workspace, 'memory'), { recursive: true })
      await migrateNotes(workspace)
      const pack = await syncPack({ packageRoot, workspace })
      const seeded = await seedWorkspace(workspace, pack.pack.seeds, packageRoot)
      await refreshRules(workspace, packageRoot)
      await stripProtocol(workspace)
      await save(memory?.ledger.state ?? ledger.state)
      // What is on disk at start is the baseline: the first run, a factory update, or an edit made while the host was down.
      await personaChanges.adopt()
      return { pack, seeded }
    },
  }
}

export async function dreamWorkspace({ workspace, day, askModel, memory, ...options } = {}) {
  const provider = memory?.provider ?? createWorkspaceMemoryProvider({ workspace })
  return provider.dream(day, askModel, options)
}

const REFUSED = { empty: '改完文件是空的', 'too-long': '改完超出了这份文件能放进提示词的长度', secret: '里面有像密钥或密码的内容' }

export const name = 'whale-memory-workspace'
export const inject = ['memory', 'tasks']

export function apply(ctx, config = {}) {
  const workspace = config?.workspace || join(defaultDataHome(config), 'workspace')
  if (!workspace || !ctx?.memory?.registerProvider) return null
  const provider = createWorkspaceMemoryProvider({ workspace, packageRoot: config?.packageRoot || PACKAGE_ROOT, tasks: ctx.tasks, home: config?.workspace ? undefined : defaultDataHome(config) })
  const unregister = ctx.memory.registerProvider(provider)
  // Every change of hers is reported to him: the host wakes her in the main room and she says what she changed.
  let controller = null
  let agent = null
  let announcing = null
  const deliver = config?.personaNotice ?? (async (requestId, text) => {
    if (!controller?.prompt) throw new Error('Session controller unavailable')
    const sessionId = agent?.ensureSession ? await agent.ensureSession() : config?.roomSession || 'whale-room'
    await controller.prompt({ sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }] }, AbortSignal.timeout(30_000))
  })
  const announce = () => {
    announcing ??= (async () => {
      for (const change of await provider.personaChanges.due()) {
        // A notice that could not be handed over stays due and goes out with the next check.
        await deliver(`persona-change:${change.id}:${Date.now()}`, personaNoticeText(change), change)
        await provider.personaChanges.noticed(change.id)
        if (change.state === 'accepted') await provider.notePersonaChange(change)
      }
    })().catch((error) => ctx?.logger?.warn?.(`[whale-girl] persona change notice not delivered: ${error?.message ?? error}`)).finally(() => { announcing = null })
    return announcing
  }
  // She often edits a file in several steps; the notice waits a moment so they reach him as one change.
  const settle = config?.personaNoticeDelayMs ?? 4000
  let timer = null
  const soon = () => {
    if (!settle) return void announce()
    clearTimeout(timer)
    timer = setTimeout(() => { timer = null; void announce() }, settle)
    timer.unref?.()
  }
  // The baseline is taken at her first activity, not when the plugin mounts: the workspace is seeded after that.
  // A change an earlier release left waiting is settled with it, so he is told about those then.
  let baselined = false
  const baseline = async () => {
    await provider.personaBaseline()
    if (!baselined) { baselined = true; soon() }
  }
  ctx.on?.('tools/execute', async (execution, next) => {
    const args = execution.arguments ?? {}
    const path = args.file_path ?? args.path
    const protectedNames = ['USER.md', 'MEMORY.md', 'NOTES.md', '.facts.json']
    const file = typeof path === 'string' && protectedNames.find((name) => resolve(workspace, name) === resolve(execution.agent?.session?.header?.cwd || workspace, path))
    const patching = execution.name === 'apply_patch' && protectedNames.some((name) => String(args.patch ?? args.input ?? '').includes(name))
    await baseline()
    if ((!file || !['write', 'edit', 'write_file', 'edit_file'].includes(execution.name)) && !patching) {
      const cwd = execution.agent?.session?.header?.cwd || workspace
      const own = typeof path === 'string' && PERSONA_FILES.some((name) => resolve(workspace, name) === resolve(cwd, path))
      const result = await next()
      // Her persona files are hers to change, by any tool: what changed is checked, recorded and reported to him.
      const moved = await provider.personaChanges.verify({ ref: execution.callId, origin: own ? 'tool' : 'direct' }).catch(() => [])
      if (moved.length) soon()
      const refused = moved.filter((change) => change.state === 'rejected')
      if (!refused.length) return result
      // The tool's own result is frozen; what it printed is kept and the undone write is reported after it.
      const text = `宿主提示：${refused.map((change) => `${change.file} 的改动没有生效（${REFUSED[change.report?.reason] ?? '没有通过检查'}）`).join('；')}，文件已放回原来的内容，这不是故障。不要换别的办法再写一遍；照实告诉他没改成和原因。`
      return { isError: true, error: { message: text, info: { name: 'PersonaChange', code: 'PERSONA_REFUSED' } }, content: [...(Array.isArray(result?.content) ? result.content : []), { type: 'text', text }] }
    }
    if (file && ['USER.md', 'MEMORY.md'].includes(file) && ['write', 'write_file'].includes(execution.name)) {
      const ops = String(args.content ?? '').split('\n').filter((line) => line.trim() && !line.startsWith('#'))
        .map((line) => ({ op: 'add', text: parseEntry(line)?.text ?? clipLine(line), source: 'agent', ref: execution.callId }))
      const value = await provider.applyPreferenceOps(file === 'USER.md' ? 'user' : 'memory', ops)
      return { isError: false, value, content: [{ type: 'text', text: JSON.stringify(value) }] }
    }
    return { isError: true, error: { name: 'ReadOnlyMemoryView', code: 'READ_ONLY', reason: 'Use revision-aware memory ledger operations; NOTES is retired' },
      content: [{ type: 'text', text: 'Memory views are read-only. Use memory ledger operations with the entry ID and revision; tasks belong in Task.' }] }
  })
  // A Worker or anything else outside her tool calls may have touched the files since the last check.
  ctx.on?.('system-prompt/assemble', async (_assembly, _context, next) => {
    await baseline()
    const moved = await provider.personaChanges.verify({ ref: 'prompt' }).catch(() => [])
    if (moved.length) soon()
    return next()
  })
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['sessionController'], (scoped) => { controller = scoped.sessionController; void announce(); return () => { controller = null } })
    ctx.inject(['persistentAgent'], (scoped) => { agent = scoped.persistentAgent; return () => { agent = null } })
  }
  if (typeof ctx?.effect === 'function') ctx.effect(() => () => { clearTimeout(timer); unregister() }, 'whale-memory-workspace: provider')
  // His undo reaches her at once: she must know the line is gone and is not to come back.
  const revert = provider.revertPersonaChange
  provider.revertPersonaChange = async (changeId) => { const result = await revert(changeId); void announce(); return result }
  provider.personaNotices = { flush: () => { clearTimeout(timer); timer = null; return announce() }, idle: () => announcing ?? Promise.resolve() }
  return provider
}
