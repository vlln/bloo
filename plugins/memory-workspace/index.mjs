// Cordis host plugin: workspace markdown/JSON memory provider for ctx.memory.
import { mkdir, readFile, appendFile, writeFile, rename } from 'node:fs/promises'
import { readFileSync, existsSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeFacts } from '../../protocol/task.mjs'
import { resolvePack, syncPack, DEFAULT_PACK } from './pack.mjs'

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
  return canonicalPath(existsSync(legacy) ? legacy : join(homedir(), 'WhaleGirl', 'home'))
}

export { resolvePack, syncPack, DEFAULT_PACK }

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SEED_FILES = ['USER.md', 'MEMORY.md', 'NOTES.md', 'DREAMS.md']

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
  '{"user":[{"op":"add|update|delete","id":"u3","text":"…","source":"user|agent","why":"…"}],"memory":[…],"note":"一句话说明合并了什么、删了什么、为什么"}',
  '规则：',
  '- 只写材料里能确认的事：这个人在意/决定/发生过的事，不写新闻标题。',
  '- USER 只放关于用户的稳定偏好与事实；source 只能是 user（用户亲口说过）或 agent（她自己的判断）；来自网页的内容不得进入 USER。',
  '- MEMORY 放长期事实与决定；每条不超过 300 字。',
  '- 已有条目仍然成立就保留，不要重写；update / delete 用材料里给出的编号（u1、m1…）。',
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

export async function writeAtomic(path, text) {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}`
  await writeFile(temp, text)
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
  try {
    const parsed = JSON.parse(readFileSync(join(workspace, '.facts.json'), 'utf8'))
    if (!parsed || typeof parsed !== 'object') return {}
    const out = {}
    for (const [scopeId, list] of Object.entries(parsed)) {
      const normalized = normalizeFacts(list)
      if (normalized.length) out[scopeId] = normalized
    }
    return out
  } catch {
    return {}
  }
}

export async function writeFactsFile(workspace, factsByScope) {
  const clean = {}
  for (const [scopeId, list] of Object.entries(factsByScope ?? {})) {
    const normalized = normalizeFacts(list)
    if (normalized.length) clean[scopeId] = normalized
  }
  await writeAtomic(join(workspace, '.facts.json'), `${JSON.stringify(clean, null, 2)}\n`)
  return clean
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

export function renderBootstrap(workspace, { factsByScope } = {}) {
  const LABELS = {
    'IDENTITY.md': '我是谁',
    'SOUL.md': '我怎么说',
    'USER.md': '我记得的关于你',
    'MEMORY.md': '这些时候的事',
  }
  const parts = []
  let total = 0
  for (const name of Object.keys(FILE_BUDGET)) {
    const cap = FILE_BUDGET[name]
    let body = ''
    try {
      body = readFileSync(join(workspace, name), 'utf8').trim()
    } catch {
      body = ''
    }
    let text = body || '（这里还是空的）'
    if (text.length > cap) text = `${text.slice(0, cap)}\n（后面太长了，我没读完）`
    const remaining = TOTAL_BUDGET - total
    if (text.length > remaining) text = `${text.slice(0, Math.max(0, remaining))}\n（后面太长了，我没读完）`
    total += text.length
    parts.push(`## ${LABELS[name] ?? name}\n${text}`)
  }

  let notes = ''
  try {
    notes = readFileSync(join(workspace, 'NOTES.md'), 'utf8').trim()
  } catch {
    notes = ''
  }
  let recent = recentFlow(workspace)
  const left = TOTAL_BUDGET - total
  if (notes.length + recent.length > left) {
    recent = recent.slice(0, Math.max(0, left - Math.min(notes.length, left)))
    if (recent) recent = `${recent}\n（后面太长了，我没读完）`
  }
  if (notes.length > left) notes = `${notes.slice(0, Math.max(0, left))}\n（后面太长了，我没读完）`

  const sections = [
    '# 我记得的事',
    '',
    ...parts,
    `## 我手头在等的事\n${notes || '（没有）'}`,
    `## 这些天\n${recent || '（没记什么）'}`,
  ]

  const activeFacts = factsByScope ?? readFactsSync(workspace)
  const factsText = formatFactsSection(activeFacts)
  if (factsText) {
    sections.push(`## 当前有效事实\n${factsText}`)
  }

  return sections.join('\n')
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
  if (lines.length > DAY_LINES) await writeFile(path, `${lines.slice(-DAY_LINES).join('\n')}\n`).catch(() => {})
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
  const notesPath = join(workspace, 'NOTES.md')
  const notes = await readFile(notesPath, 'utf8').catch(() => '')
  if (!notes.trim()) await writeFile(notesPath, '# 备忘录\n').catch(() => {})
}

export async function notesChange(workspace, notesSeenPath) {
  const notesPath = join(workspace, 'NOTES.md')
  const raw = await readFile(notesPath, 'utf8').catch(() => '')
  const prev = await readFile(notesSeenPath, 'utf8').catch(() => null)
  if (prev === null) {
    await mkdir(dirname(notesSeenPath), { recursive: true }).catch(() => {})
    await writeFile(notesSeenPath, raw).catch(() => {})
    return raw.trim() || '（还没有内容）'
  }
  if (prev === raw) return '（没变）'
  const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean)
  const before = lines(prev)
  const after = lines(raw)
  const beforeSet = new Set(before)
  const afterSet = new Set(after)
  const added = after.filter((line) => !beforeSet.has(line)).slice(0, 20)
  const removed = before.filter((line) => !afterSet.has(line)).slice(0, 20)
  await writeFile(notesSeenPath, raw).catch(() => {})
  const diff = [...added.map((line) => `+ ${line}`), ...removed.map((line) => `- ${line}`)]
  return diff.length ? diff.join('\n') : '（没变）'
}

export async function dreamWorkspace({
  workspace,
  day,
  conversation = '',
  askModel,
  requireSaid = false,
} = {}) {
  const memoryPath = join(workspace, 'memory', `${day}.md`)
  const userPath = join(workspace, 'USER.md')
  const longMemoryPath = join(workspace, 'MEMORY.md')
  const dreamsPath = join(workspace, 'DREAMS.md')

  const raw = await readFile(memoryPath, 'utf8').catch(() => '')
  if (!raw.trim() && !conversation.trim()) return { skipped: true, reason: 'empty' }
  if (requireSaid && !raw.includes('她说')) return { skipped: true, reason: 'no-said-marker' }
  if (typeof askModel !== 'function') throw new Error('askModel is required for dreaming')

  const userRaw = await readFile(userPath, 'utf8').catch(() => '')
  const memoryRaw = await readFile(longMemoryPath, 'utf8').catch(() => '')
  const users = entryLines(userRaw)
  const memories = entryLines(memoryRaw)

  const text = await askModel(
    [
      `昨天（${day}）她自己的记录：`,
      raw.trim() || '（没有）',
      '',
      `房间对话（${day}）：`,
      conversation || '（没有）',
      '',
      '现有的 USER 条目：',
      users.length ? users.map((line, index) => `u${index + 1}. ${line}`).join('\n') : '（还没有）',
      '',
      '现有的 MEMORY 条目：',
      memories.length ? memories.map((line, index) => `m${index + 1}. ${line}`).join('\n') : '（还没有）',
      '',
      '现在按规则输出 JSON。',
    ].join('\n'),
    DREAM_SYSTEM,
    3000,
  )

  const ops = parseDream(text)
  const userResult = applyOps(users, ops.user, day)
  const memoryResult = applyOps(memories, ops.memory, day)
  const nextUser = [...headerLines(userRaw), ...evict(userResult.lines, USER_LINES)].join('\n')
  const nextMemory = [...headerLines(memoryRaw), ...evict(memoryResult.lines, MEMORY_LINES)].join('\n')
  await writeAtomic(userPath, nextUser ? `${nextUser}\n` : '')
  await writeAtomic(longMemoryPath, nextMemory ? `${nextMemory}\n` : '')
  await appendFile(
    dreamsPath,
    [
      '',
      `## ${day}`,
      ops.note || '（记忆合并没有留下说明）',
      `- USER +${userResult.counts.add} ~${userResult.counts.update} -${userResult.counts.delete}；MEMORY +${memoryResult.counts.add} ~${memoryResult.counts.update} -${memoryResult.counts.delete}`,
    ].join('\n') + '\n',
  )

  return {
    skipped: false,
    day,
    note: ops.note,
    userCounts: userResult.counts,
    memoryCounts: memoryResult.counts,
  }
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

  if (include('facts')) {
    const facts = readFactsSync(workspace)
    for (const [scopeId, items] of Object.entries(facts)) {
      for (let i = 0; i < items.length; i += 1) {
        const s = scoreSnippet(items[i], cleanQuery, tokens)
        if (s > 0) {
          hits.push({
            source: `facts:${scopeId}`,
            id: `fact-${scopeId}-${i + 1}`,
            title: `工作事实 (${scopeId})`,
            snippet: items[i],
            score: s + 2,
          })
        }
      }
    }
  }

  for (const [scope, file, prefix, label] of [
    ['user', 'USER.md', 'u', '偏好 (USER.md)'],
    ['memory', 'MEMORY.md', 'm', '长期记忆 (MEMORY.md)'],
  ]) {
    if (!include(scope)) continue
    const raw = await readFile(join(workspace, file), 'utf8').catch(() => '')
    const lines = entryLines(raw)
    lines.forEach((line, idx) => {
      const parsed = parseEntry(line)
      const text = parsed?.text || line
      const s = scoreSnippet(text, cleanQuery, tokens)
      if (s > 0) {
        hits.push({
          source: scope,
          id: `${prefix}${idx + 1}`,
          title: label,
          snippet: text,
          observed: parsed?.observed,
          score: s,
        })
      }
    })
  }

  if (include('notes')) {
    const raw = await readFile(join(workspace, 'NOTES.md'), 'utf8').catch(() => '')
    raw.split('\n').forEach((line, idx) => {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) return
      const s = scoreSnippet(trimmed, cleanQuery, tokens)
      if (s > 0) {
        hits.push({
          source: 'notes',
          id: `note-${idx + 1}`,
          title: '备忘录 (NOTES.md)',
          snippet: trimmed,
          score: s,
        })
      }
    })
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
export function createWorkspaceMemoryProvider({ workspace, packageRoot = PACKAGE_ROOT } = {}) {
  if (!workspace) throw new TypeError('workspace path is required for workspace memory provider')

  return {
    loadFactsSync: () => readFactsSync(workspace),
    setFacts: async (scopeId, facts) => {
      const current = readFactsSync(workspace)
      const clean = normalizeFacts(facts)
      if (clean.length) current[scopeId] = clean
      else delete current[scopeId]
      await writeFactsFile(workspace, current)
      return clean
    },
    readPreferences: async (target = 'user') => {
      const file = target === 'user' ? 'USER.md' : 'MEMORY.md'
      const prefix = target === 'user' ? 'u' : 'm'
      const raw = await readFile(join(workspace, file), 'utf8').catch(() => '')
      return entryLines(raw).map((line, index) => ({
        id: `${prefix}${index + 1}`,
        raw: line,
        ...(parseEntry(line) ?? { text: line, observed: '', source: 'agent' }),
      }))
    },
    applyPreferenceOps: async (target = 'memory', ops = []) => {
      const isUser = target === 'user'
      const file = isUser ? 'USER.md' : 'MEMORY.md'
      const cap = isUser ? USER_LINES : MEMORY_LINES
      const filePath = join(workspace, file)
      const raw = await readFile(filePath, 'utf8').catch(() => '')
      const existing = entryLines(raw)
      const today = dayKey(new Date())
      const result = applyOps(existing, ops, today)
      const next = [...headerLines(raw), ...evict(result.lines, cap)].join('\n')
      await writeAtomic(filePath, next ? `${next}\n` : '')
      return { target, counts: result.counts, total: result.lines.length }
    },
    appendDaily: async (text, now = new Date()) => {
      const d = now instanceof Date ? now : new Date(now)
      const clean = String(text ?? '').trim()
      if (!clean) return false
      const formatted = clean.startsWith('-') ? clean : `- ${timeKey(d)} ${clean}`
      await appendMemory(workspace, dayKey(d), formatted)
      return true
    },
    readRecentFlow: async (days = RECENT_DAYS, now = new Date()) => recentFlow(workspace, now, days),
    readNotes: async () => readFile(join(workspace, 'NOTES.md'), 'utf8').catch(() => ''),
    search: async (query, options = {}) => searchWorkspaceMemory(workspace, query, options),
    renderBootstrap: ({ factsByScope } = {}) => renderBootstrap(workspace, { factsByScope }),
    dream: async (day, askModel, options = {}) =>
      dreamWorkspace({
        workspace,
        day: day || dayKey(new Date(Date.now() - 86_400_000)),
        askModel,
        conversation: options.conversation || '',
        requireSaid: options.requireSaid ?? false,
      }),
    init: async () => {
      await mkdir(join(workspace, 'memory'), { recursive: true })
      await migrateNotes(workspace)
      const pack = await syncPack({ packageRoot, workspace })
      const seeded = await seedWorkspace(workspace, pack.pack.seeds, packageRoot)
      await refreshRules(workspace, packageRoot)
      await stripProtocol(workspace)
      return { pack, seeded }
    },
  }
}

export const name = 'whale-memory-workspace'
export const inject = ['memory']

export function apply(ctx, config = {}) {
  const workspace = config?.workspace || join(defaultDataHome(config), 'workspace')
  if (!workspace || !ctx?.memory?.registerProvider) return null
  const provider = createWorkspaceMemoryProvider({ workspace, packageRoot: config?.packageRoot || PACKAGE_ROOT })
  const unregister = ctx.memory.registerProvider(provider)
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => unregister, 'whale-memory-workspace: provider')
  }
  return provider
}
