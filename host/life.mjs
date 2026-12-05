// Whale Girl — waking, dreaming, and the outbox.
//
// Three pieces live here and nowhere else:
//   · the waking clock (a heartbeat in her room, not a task queue);
//   · the dreaming pass (one merge a day into USER.md / MEMORY.md);
//   · the outbox (every line she says leaves through one append-only stream).
//
// Identity and memory are files in <DSH_HOME>/whale-girl/workspace/. The
// bootstrap is owned by persistent-agent.

import { mkdir, readFile, appendFile, writeFile, rename, rm } from 'node:fs/promises'
import { appendFileSync, existsSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash } from 'node:crypto'
import { zstdDecompressSync } from 'node:zlib'
import z from '@deepseek-ai/schemastery'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { memoryPageHtml } from './lib/memory-page.mjs'
import { createLocalDshWorkerRuntime } from './plugins/worker/local-runtime.mjs'
import { createDebugEventBus } from './lib/debug-bus.mjs'
import { createWhaleDebugHandler } from './lib/debug-http.mjs'
import { handleWorkHttp } from './lib/work-http.mjs'
import { createDoingNow } from './lib/doing-now.mjs'
import { normalizeChannelId } from './gateway/channel-tools.mjs'
import { buildArtifactCard, createCardStore } from './protocol/cards.mjs'
import { formatMarkdownQuote } from './protocol/quote-reply.mjs'
import { isConfirmationRule } from './protocol/memory.mjs'
import { bindConfirmationHistory } from './protocol/confirmation.mjs'
import { startPromiseWakes } from './lib/promise-wake.mjs'
import { appendJournal, compactJournal, appendRotatingLog, writeRecoveryState } from './protocol/durable-log.mjs'
import { runReplies } from './protocol/run-replies.mjs'
import { HER_NAME, isQuiet, mutedToday as mutedTodayInDir } from './plugins/persona-whale/index.mjs'
import { createHeartbeat, DEFAULT_HEARTBEAT_IDLE_MS, HEARTBEAT_SOURCE_KIND } from './lib/heartbeat.mjs'
import { formatInternalEvent, wrapSystemReminder } from './protocol/context-injection.mjs'
import { composeReactionInjection, reduceReactionEvents, reactionPresent } from './protocol/reactions.mjs'

const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url))

function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function timeKey(date = new Date()) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * 宿主认 realpath：/tmp 在 macOS 上是 /private/tmp 的软链。她的家统一成 canonical 拼写，
 * 否则工作区记录（realpath 过）和会话头（原样写）会对不上，会话就被过滤掉。
 */
/**
 * 没设 WHALE_HOME 时：老安装的数据还在 <DSH_HOME>/whale-girl，就用它（升级插件不会把她搬走）；
 * 都没有才用新默认 ~/WhaleGirl/home。
 */
function legacyOrNewHome(dshHome) {
  const legacy = join(dshHome, 'whale-girl')
  return existsSync(legacy) ? legacy : join(homedir(), '.whale-girl')
}

/** Her content home; host lifecycle and Agent-scope tools must agree on it. */
export function dataHome(config = {}) {
  let c = config
  try { c = Config(config ?? {}) } catch { c = config ?? {} }
  return canonicalPath(c.dataDir || process.env.WHALE_HOME || legacyOrNewHome(process.env.DSH_HOME || join(homedir(), '.dsh')))
}

function canonicalPath(path) {
  try {
    return realpathSync(path)
  } catch {
    // 目录还不存在（首次安装）：realpath 父目录再拼名字
  }
  try {
    return join(realpathSync(dirname(path)), basename(path))
  } catch {
    return path
  }
}

/** Marks a message that is her own check material, never the user's words. */
const WAKE_MARK = '\u200b\u200b[wg] '

/** Whether a line is her own check material (zero-width prefixes survive trim). */
const isWakeMark = (text) => String(text).replace(/^[\u200b\u200c\u200d\ufeff]+/, '').startsWith('[wg]')

export const Config = z.object({
  enabled: z.boolean().default(true),
  newsUrl: z.string().default(''),
  intervalMinutes: z.number().default(90),
  jitterMinutes: z.number().default(15),
  quietFrom: z.string().default('23:30'),
  quietTo: z.string().default('08:00'),
  roomSession: z.string().default('whale-room'),
  roomPreset: z.string().default('whale'),
  roomWorkspaceId: z.string().default(''),
  roomCwd: z.string().default(''),
  dataDir: z.string().default(''),
  workerPollSeconds: z.number().default(10),
})

// apply() runs twice; only the first one owns the clock.
const g = globalThis

const decode = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/\s+/g, ' ')
  .trim()

/** RSS 2.0 and Atom, without a parser dependency. */

/** A plain news page: same-site links whose anchor reads like a headline. */

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return fallback
  }
}

/** The host's default workspace, so her room lands beside the user's own chats. */
async function defaultWorkspaceId() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const state = await readJson(join(home, 'storages', 'workspace.json'), null)
  return state?.global?.defaultWorkspaceId ?? ''
}

function messageText(event) {
  const content = event?.data?.message?.content ?? event?.data?.content ?? []
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join(' ')
    .trim()
}

function isInternal(text) {
  return text.startsWith('Current runtime context.') || text.startsWith('Time sampled')
}

/**
 * Text as the desktop panel gets it. Markdown indentation is content (nested
 * lists, indented code), so only trailing whitespace is dropped; blank lines
 * still collapse so a message keeps one paragraph per gap.
 */
function cleanTalkText(raw) {
  return String(raw)
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '')
    .replace(/\n{3,}/g, '\n\n')
}

/** Images carried by one message, as the panel addresses them (no bytes here). */
function messageImages(event) {
  const content = event?.data?.message?.content ?? event?.data?.content ?? []
  if (!Array.isArray(content)) return []
  const images = []
  for (const part of content) {
    if (part?.type !== 'image') continue
    const id = part.attachment?.attachmentId
    if (typeof id !== 'string' || !id) continue
    images.push({ id, mediaType: String(part.attachment?.mediaType ?? '') })
  }
  return images
}

const TALK_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const TALK_IMAGE_LIMIT = 4

/**
 * Request images as prompt parts. Everything untrusted is checked here, before
 * the handler touches the session: at most four, declared type on the allowed
 * list, and `data` non-empty base64.
 */
function talkImageParts(raw) {
  if (raw === undefined || raw === null) return { ok: true, parts: [] }
  if (!Array.isArray(raw) || raw.length > TALK_IMAGE_LIMIT) return { ok: false, parts: [] }
  const parts = []
  for (const item of raw) {
    const mediaType = String(item?.mediaType ?? '')
    const data = typeof item?.data === 'string' ? item.data.trim() : ''
    if (!TALK_IMAGE_TYPES.includes(mediaType)) return { ok: false, parts: [] }
    if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { ok: false, parts: [] }
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    parts.push(name ? { type: 'image', mediaType, data, name } : { type: 'image', mediaType, data })
  }
  return { ok: true, parts }
}

/** Prompt content for one panel send: text first when non-empty, then images. */
function talkContent(text, parts) {
  const content = []
  if (text) content.push({ type: 'text', text })
  content.push(...parts)
  return content
}


function parseCommitment(line) {
  const match = /^-\s*\[( |x|X)\]\s*(.+?)(?:\s*\[since: (\d{4}-\d{2}-\d{2})(?:; last: (\d{4}-\d{2}-\d{2}))?\])?\s*$/.exec(line.trim())
  if (!match) return undefined
  return { open: match[1] === ' ', text: match[2].trim(), since: match[3], last: match[4] }
}

function commitmentLine(item, closed) {
  const tail = item.since ? ` [since: ${item.since}${item.last ? `; last: ${item.last}` : ''}]` : ''
  return `- [${closed ? 'x' : ' '}] ${item.text}${tail}`
}

function daysBetween(a, b) {
  return Math.floor((b.getTime() - a.getTime()) / 86400000)
}

/** Her own DSH workspace: created on first use, reused afterwards. */
function formatSessionStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

// HEAD windows rotate and recreate one session after another; they are all the same her.
// Naming starts with plain `whale-` (no `head` inside) so the session list reads as one entity.
// COMPAT: legacy `whale-head-<stamp>-*` ids (pre-0.9.x installs, before the 2026-12-04
// rename to whale-<date>-<time>) stay recognized as head sessions.
// 死亡条件：当 0.9 之前的会话存档不再可能被 resume（用户数据完成一轮全量轮换，或 1.0 主版本升级时重审本行）——届时删除 `(?:head-)?` 分支与本注释。
const HEAD_SESSION_ID_RE = /^whale-(?:head-)?\d{8}-\d{6}/

/** Head sessions are `whale-<yyyymmdd>-<hhmmss>` (legacy: `whale-head-<stamp>`); anything else is not hers. */
export function isWhaleHeadSessionId(sid) {
  return HEAD_SESSION_ID_RE.test(String(sid || ''))
}

/** One naming scheme for every rotation point (`ensureReady` createSession and debug `head.rotate`). */
export function newHeadSessionId({ uniqueSuffix = false } = {}) {
  const stamp = formatSessionStamp()
  return uniqueSuffix ? `whale-${stamp}-${randomUUID().slice(0, 4)}` : `whale-${stamp}`
}

async function ownWorkspaceId(ctx, path) {
  try {
    const entity = await ctx.workspaceRegistry.create(path, '鲸鱼娘')
    return entity?.id ?? ''
  } catch {
    return ''
  }
}

async function workerWorkspaceId(ctx, path) {
  try {
    await mkdir(path, { recursive: true })
    const entity = await ctx.workspaceRegistry.create(path, '后台任务')
    return entity?.id ?? ''
  } catch {
    return ''
  }
}

// Display fields the Gateway reads off a host reply (gateway/index.mjs syncHostReplies).
const OUTBOX_DELIVERY_FIELDS = ['replyTo', 'blocks', 'card', 'ref']

export async function readOwnerOutbox(path, after = 0) {
  if (!Number.isSafeInteger(after) || after < 0) throw new TypeError('Invalid outbox cursor')
  let raw
  try { raw = await readFile(path, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return { after, maxSeq: 0, entries: [] }
    throw error
  }
  const lines = raw.split('\n')
  lines.pop()
  const parsed = lines.filter(Boolean).map((line) => JSON.parse(line))
  let maxSeq = 0
  for (const entry of parsed) {
    if (Number.isSafeInteger(entry?.seq) && entry.seq > maxSeq) maxSeq = entry.seq
  }
  const entries = parsed
    .filter((entry) => entry.kind === 'say' && entry.audience === 'owner' && Number.isSafeInteger(entry.seq)
      && entry.seq > after && typeof entry.id === 'string' && typeof entry.text === 'string' && entry.text.trim())
    .slice(0, 200).map((entry) => {
      const page = { id: entry.id, seq: entry.seq, text: entry.text, at: entry.at }
      for (const key of OUTBOX_DELIVERY_FIELDS) if (entry[key] != null) page[key] = entry[key]
      return page
    })
  return { after: entries.at(-1)?.seq ?? after, maxSeq, entries }
}

export function startLife(ctx, config) {
  // The same package is mounted twice (host row + preset self-reference). The
  // preset scope hands over a config without schema defaults, so normalize here
  // instead of trusting the caller: an empty config must still mean whale-room.
  let c = config ?? {}
  try {
    c = Config(c)
  } catch {
    c = config ?? {}
  }
  if (g.__whaleGirlLife) return g.__whaleGirlLife
  if (c.enabled === false) return {}

  // 内容层：她的家。默认在 ~/WhaleGirl/home（应用层 DSH_HOME 只放 profile/插件），
  // 没设 WHALE_HOME 的老安装继续用 <DSH_HOME>/whale-girl。
  const dir = dataHome(c)
  const debugBus = createDebugEventBus({ maxEvents: 500 })
  const life = { debugBus }
  g.__whaleGirlLife = life
  debugBus.push({ source: 'host', domain: 'system', event: 'host:started', summary: `Whale Girl host initialized (home=${dir})` })
  ctx.effect(() => () => { if (g.__whaleGirlLife === life) delete g.__whaleGirlLife })
  const workspace = join(dir, 'workspace')
  const memoryDir = join(workspace, 'memory')
  const userPath = join(workspace, 'USER.md')
  const inboxPath = join(dir, 'inbox.jsonl')
  const inboxStatePath = join(dir, 'inbox.state.json')
  const notesPath = join(workspace, 'NOTES.md')
  // The memory page's "她在盯" block still reads the old commitments file; since
  // 0.2.8 that content lives in NOTES.md. Same file, so nothing is lost — and
  // the page no longer throws on the missing constant.
  const commitmentsPath = notesPath
  const notesSeenPath = join(dir, 'notes.seen.md')
  const outboxPath = join(dir, 'outbox.jsonl')
  const confirmationHistoryPath = join(dir, 'confirmations', 'history.jsonl')
  const statePath = join(dir, 'state.json')
  const firstMeetPath = join(dir, 'first-meet.json')
  const packLogPath = join(dir, 'pack.log')
  const uiPath = join(dir, 'ui.json')
  const room = c.roomSession

  async function ensureWorkspaceAgents() {
    const dest = join(workspace, 'AGENTS.md')
    if (existsSync(dest)) return
    const src = join(PACKAGE_ROOT, 'workspace', 'AGENTS.md')
    if (!existsSync(src)) return
    const text = await readFile(src, 'utf8').catch(() => '')
    if (text) await writeFile(dest, text, 'utf8').catch(() => {})
  }

  const ready = (async () => {
    await mkdir(workspace, { recursive: true })
    await mkdir(memoryDir, { recursive: true })
    await ensureWorkspaceAgents()
  })()

  // Outbox: the protocol. The pet and any future channel read from here.
  let outboxSeq = 0
  let outboxReady = false
  void (async () => {
    try {
      const raw = await readFile(outboxPath, 'utf8')
      const lines = raw.trim().split('\n').filter(Boolean)
      if (lines.length) outboxSeq = Number(JSON.parse(lines[lines.length - 1]).seq) || 0
    } catch {
      outboxSeq = 0
    }
    outboxReady = true
  })()

  const cardStore = createCardStore(join(dir, 'cards.jsonl'))

  async function appendOutbox(text, session, source, id, replyTo, blocks, card, ref) {
    while (!outboxReady) await new Promise((resolve) => setTimeout(resolve, 50))
    const envelope = {
      id: id ?? `ut_${randomUUID()}`,
      seq: (outboxSeq += 1),
      at: new Date().toISOString(),
      session: session ?? room,
      kind: 'say',
      text,
      source: source || '',
      audience: 'owner',
      refs: [],
      ...(replyTo ? { replyTo } : {}),
      ...(Array.isArray(blocks) && blocks.length ? { blocks } : {}),
      ...(card ? { card } : {}),
      ...(ref ? { ref } : {}),
    }
    try {
      await appendJournal(outboxPath, envelope)
    } catch {
      await mkdir(dir, { recursive: true }).catch(() => {})
      await appendJournal(outboxPath, envelope)
    }
    return envelope
  }

  ctx.on?.('artifact/delivered', (rec) => {
    if (!rec?.path) return
    const block = {
      type: 'file',
      name: rec.title || rec.name || 'artifact',
      pathOrUrl: rec.path,
      ...(rec.summary ? { caption: rec.summary } : {}),
    }
    const card = cardStore.upsert(buildArtifactCard({
      artifactId: rec.artifact_id || randomUUID(),
      title: rec.title || rec.name || 'artifact',
      summary: rec.summary,
      path: rec.path,
      goalTitle: rec.goal_title,
      channelId: 'desktop',
    }))
    const line = rec.summary ? `已交付「${block.name}」：${rec.summary}` : `已交付「${block.name}」`
    void appendOutbox(line, injectedHead?.currentSessionId || room, rec.goal_title || '', card.card_id, undefined, [block], card)
    debugBus.push({
      source: 'host',
      domain: 'goal',
      event: 'artifact:delivered',
      summary: `${block.name} -> ${rec.path}`,
      data: { artifactId: rec.artifact_id, cardId: card.card_id, goalId: rec.goal_id, path: rec.path },
    })
  })

  // Sessions whose words are hers: the room, plus any session the UI starts
  // under her preset. Standard sessions in her workspace are not her voice.
  const speakingSessions = new Set([room])

  /**
   * Read one session's durable events and header.
   *
   * DSH 0.2.2 dropped `sessionController.inspect`; `events()` pages the same log
   * backwards, so walk it to the start and hand back log order. The header comes
   * from `list()`, which is the only remaining place carrying the preset, cwd and
   * delegation identity that `owns()` needs. Older hosts keep the old entry point.
   *
   * @param {string} sessionId
   * @returns {Promise<{ events: any[], meta: any }>} throws when the session is gone.
   */
  async function readSession(sessionId) {
    const controller = ctx.sessionController
    if (typeof controller?.events !== 'function') return controller.inspect(sessionId)
    const rows = await controller.list({}, new AbortController().signal)
    const row = (rows?.items ?? []).find((item) => item?.sessionId === sessionId)
    if (!row) throw Object.assign(new Error(`没有这个会话：${sessionId}`), { kind: 'not-found' })
    const address = row.parentSessionId
      ? { kind: 'subagent', parentSessionId: row.parentSessionId, childSessionId: sessionId, mode: 'unknown' }
      : { kind: 'session', sessionId }
    const found = new Map()
    let beforeSeq
    for (;;) {
      const page = await controller.events(
        { address, maxMessages: 200, ...(beforeSeq === undefined ? {} : { beforeSeq }) },
        new AbortController().signal,
      )
      const batch = (page?.records ?? []).map((record) => record?.event).filter(Boolean)
      for (const event of batch) found.set(event.seq, event)
      if (!page?.hasMore || batch.length === 0) break
      const oldest = Math.min(...batch.map((event) => event.seq))
      // A page that does not move would loop forever; stop and keep what we have.
      if (beforeSeq !== undefined && oldest >= beforeSeq) break
      beforeSeq = oldest
    }
    return {
      events: [...found.values()].sort((a, b) => a.seq - b.seq),
      meta: {
        id: sessionId,
        agentPreset: row?.projections?.values?.agentPreset ?? '',
        cwd: row?.cwd ?? '',
        // `blank` is the surviving "nothing typed yet" flag; `isSeeded` named the
        // same idea on the old header.
        isSeeded: row?.blank === true,
        createdAt: row?.updatedAt,
        // A derived session is not hers: one level down is enough to exclude it.
        delegationDepth: row?.parentSessionId || row?.origin === 'subagent' ? 1 : 0,
      },
    }
  }

  /**
   * Keep the long-lived HEAD session's durable modelSelection aligned with
   * agentDefaultModel (or an explicit switch from /whale/model-auth).
   * In DSH, a session's recorded modelSelection takes precedence over
   * agentDefaultModel, so switching providers must also call selectModel on HEAD.
   */
  async function syncHeadModelSelection(sessionId, explicitSelection = null) {
    const sid = sessionId || injectedHead?.currentSessionId || room
    if (!sid || typeof ctx.sessionController?.selectModel !== 'function') return
    const target = explicitSelection?.provider && explicitSelection?.model
      ? explicitSelection
      : injectedAgentDefaultModel?.currentSelection?.()
    if (!target?.provider || !target?.model) return
    const agent = injectedAgents?.get?.(sid)
    const cur = agent?.model?.current?.()
    if (cur && cur.provider === target.provider && cur.model === target.model) return
    await ctx.sessionController.selectModel({
      sessionId: sid,
      provider: target.provider,
      model: target.model,
    }).catch((err) => {
      ctx.logger?.warn?.(`[whale-girl] syncHeadModelSelection(${sid} -> ${target.provider}/${target.model}) skipped: ${err instanceof Error ? err.message : String(err)}`)
    })
  }

  /** A session of hers on her own workspace: created on first use, reused afterwards. */
  async function ensureSession(sessionId) {
    if (!sessionId) {
      ctx.logger?.warn?.('[whale-girl] refused to create unnamed session')
      return
    }
    await mkdir(workspace, { recursive: true }).catch(() => {})
    const workspaceId = c.roomWorkspaceId || (await ownWorkspaceId(ctx, workspace)) || (await defaultWorkspaceId())
    // Read first; create only on a miss. Always ensure the session is attached to the workspace
    // so it stays visible in DSH's session list for debugging.
    try {
      await readSession(sessionId)
      void appendRotatingLog(join(dir, 'create.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), call: 'inspect', sessionId, hit: true })}\n`).catch(() => {})
      if (workspaceId && ctx.workspaceRegistry?.get) {
        const ws = ctx.workspaceRegistry.get(workspaceId)
        if (ws && Array.isArray(ws.sessionIds) && !ws.sessionIds.includes(sessionId) && typeof ws.attachSession === 'function') {
          await ws.attachSession(sessionId).catch(() => {})
        }
      }
      await syncHeadModelSelection(sessionId)
      return
    } catch {
      // not there yet: first boot or fresh HEAD rotation
    }
    void appendRotatingLog(join(dir, 'create.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), call: 'create', sessionId, stack: new Error().stack?.split('\n').slice(1, 4).join(' | ') })}\n`).catch(() => {})
    void appendRotatingLog(join(dir, 'create.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), call: 'create', sessionId, workspaceId: workspaceId || '' })}\n`).catch(() => {})
    ctx.logger?.info?.(`[whale-girl] creating ${sessionId} in ${workspaceId || '(cwd)'}`)
    await ctx.sessionController.create(
      workspaceId
        ? { sessionId, workspaceId, agentPreset: c.roomPreset }
        : { sessionId, cwd: c.roomCwd || workspace, agentPreset: c.roomPreset },
    )
    await syncHeadModelSelection(sessionId)
  }

  /** Pin & tag the current HEAD session in DSH workspace; unpin & untag the rotated previous session. */
  async function markHeadSession(nextSessionId, prevSessionId = null) {
    if (prevSessionId && prevSessionId !== nextSessionId) {
      try { await ctx.workspaceRegistry?.unpinSession?.(prevSessionId) } catch {}
      try {
        const d = new Date()
        const tag = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        await ctx.sessionController?.rename?.({ sessionId: prevSessionId, title: `${HER_NAME} · ${tag}` })
      } catch {}
    }
    if (!nextSessionId) return
    try {
      const workspaceId = c.roomWorkspaceId || (await ownWorkspaceId(ctx, workspace)) || (await defaultWorkspaceId())
      const ws = workspaceId ? ctx.workspaceRegistry?.get?.(workspaceId) : null
      if (ws && Array.isArray(ws.sessionIds) && !ws.sessionIds.includes(nextSessionId) && typeof ws.attachSession === 'function') {
        await ws.attachSession(nextSessionId).catch(() => {})
      }
      await ctx.workspaceRegistry?.pinSession?.(nextSessionId)
    } catch {}
    try {
      await ctx.sessionController?.rename?.({ sessionId: nextSessionId, title: `🐳 ${HER_NAME}` })
    } catch {}
  }

  async function ensureHeadSession() {
    if (injectedHead?.ensureReady) {
      const res = await injectedHead.ensureReady({
        createSession: async () => {
          const nextId = newHeadSessionId()
          await ensureSession(nextId)
          return nextId
        },
      })
      const sid = res?.nextSessionId || injectedHead.currentSessionId
      if (sid) {
        await ensureSession(sid)
        await markHeadSession(sid, res?.prevSessionId || null)
      }
      return sid
    }
    await ensureSession(room)
    await markHeadSession(room, null)
    return room
  }

  ctx.on?.('head/rotated', ({ prevSessionId, nextSessionId, reason } = {}) => {
    debugBus.push({
      source: 'host',
      domain: 'head',
      event: 'head:rotated',
      summary: `${prevSessionId || '(none)'} -> ${nextSessionId || '(none)'} (${reason || 'rotate'})`,
      data: { prevSessionId, nextSessionId, reason },
    })
    if (nextSessionId) void markHeadSession(nextSessionId, prevSessionId || null)
  })

  // Built-in in-process DSH Worker runtime (default zero-config driver for worker_* tools).
  const workersRoot = join(dirname(workspace), 'workers')
  const localWorkers = createLocalDshWorkerRuntime({
    ctx,
    defaultCwd: workersRoot,
    getWorkspaceId: () => workerWorkspaceId(ctx, workersRoot),
  })
  life.localWorkers = localWorkers
  if (typeof ctx.provide === 'function') ctx.provide('localWorkers', localWorkers)

  // A turn is over when its agent goes idle. Waiters arm on `running` so a
  // stale idle event from before the prompt cannot end the wait early.
  const turnWaiters = new Map()
  const roomRunning = { value: false }
  const isHeadSessionId = (sid) => Boolean(sid && (sid === room || sid === injectedHead?.currentSessionId || isWhaleHeadSessionId(sid)))
  // What the page shows under her name: the room's turn and the tool call it is waiting on.
  const doingNow = createDoingNow({ room })
  ctx.on('session/event', (session, event) => {
    const sid = session?.header?.id
    const isHead = isHeadSessionId(sid)
    doingNow.event(isHead ? room : sid, event)
    localWorkers.onSessionEvent(session, event)
    if (sid && typeof event?.type === 'string') {
      const t = event.type
      const domain = isHead ? 'head' : (sid.startsWith('wrk_') || sid.includes('worker') ? 'worker' : 'head')
      if (t === 'turn/end' && isHead && event?.data?.reason?.kind === 'error') {
        liveTurnError = {
          at: new Date(Number(event?.time) || Date.now()).toISOString(),
          turn: Number(event?.data?.turn) || 0,
          message: String(event?.data?.reason?.error?.message || 'unknown error').slice(0, 500),
          code: typeof event?.data?.reason?.error?.code === 'string' ? event.data.reason.error.code : undefined,
        }
      } else if (t === 'turn/end' && isHead) {
        // Retire on the first NON-error close, not on the next turn/start (owner
        // acceptance 2026-12-05): "the last reply failed" stops being true the
        // moment any later turn closes clean.
        liveTurnError = null
      }
      if (t === 'turn/end' && isHead) liveTurnEndSeen = true
      if (t === 'turn/start' || t === 'turn/end') {
        debugBus.push({
          source: 'host',
          domain,
          event: t.replace('/', ':'),
          summary: `${sid} ${t}`,
          data: { sessionId: sid, type: t, turn: event?.data?.turn },
        })
      } else if (t === 'tool/call') {
        const toolName = event?.data?.name || event?.data?.toolName || event?.toolName || 'tool'
        debugBus.push({
          source: 'host',
          domain,
          event: 'tool:call',
          summary: `${sid} -> ${toolName}`,
          data: { sessionId: sid, tool: toolName },
        })
      } else if (t === 'tool/result') {
        const toolName = event?.data?.name || event?.data?.toolName || event?.toolName || 'tool'
        const isErr = Boolean(event?.data?.isError || event?.data?.error)
        debugBus.push({
          source: 'host',
          domain,
          event: 'tool:result',
          level: isErr ? 'warn' : 'info',
          summary: `${sid} <- ${toolName}${isErr ? ' (error)' : ''}`,
          data: { sessionId: sid, tool: toolName, isError: isErr },
        })
      } else if (t.includes('compaction')) {
        debugBus.push({
          source: 'host',
          domain: 'memory',
          event: `session:${t}`,
          summary: `Compaction event (${t}) on ${sid} -> triggering memory:capture`,
          data: { sessionId: sid, type: t },
        })
        void injectedRoutines?.trigger('memory:capture', { sessionId: sid }, 'compaction/before')
      }
    }
  })
  // Inject a non-user internal event into HEAD via agent.followup(..., source: { kind })
  // so user chat history stays 100% pure (never forged as a user message).
  // Contract (hyperagent-runtime.md §3): every injection wears one `<system-reminder>`
  // envelope; the wrapper lives here at the funnel so no call site can bypass it.
  async function injectInternalEvent(targetSession, eventText, sourceKind = 'system_event') {
    if (!targetSession || !eventText) return false
    await ensureSession(targetSession)
    let agent = injectedAgents?.get?.(targetSession)
    if (!agent && typeof ctx.sessionController?.resume === 'function') {
      await ctx.sessionController.resume({ sessionId: targetSession }, new AbortController().signal).catch(() => {})
      agent = injectedAgents?.get?.(targetSession)
    }
    if (agent && typeof agent.followup === 'function') {
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: formatInternalEvent(sourceKind, eventText) }],
        source: { kind: sourceKind },
      }))
      return true
    }
    return false
  }

  // Bridge dsh ctx.approval (approval/request waterfall) to Gateway active channels.
  const pendingApprovals = new Map()
  const normalizeApprovalOutcome = (raw) => {
    const v = String(raw || '').trim().toLowerCase()
    if (v === 'allowed-once' || v === 'approved' || v === 'allow' || v === 'yes') return 'allowed-once'
    if (v === 'rejected' || v === 'denied' || v === 'deny' || v === 'no') return 'rejected'
    if (v === 'cancelled' || v === 'cancel') return 'cancelled'
    return 'unavailable'
  }
  ctx.on?.('approval/request', async (req, next) => {
    const gwFile = join(dir, 'gateway.json')
    let gw = null
    try {
      if (existsSync(gwFile)) gw = JSON.parse(await readFile(gwFile, 'utf8'))
    } catch {
      gw = null
    }
    if (!gw?.origin || !gw?.secret) {
      return typeof next === 'function' ? next() : 'unavailable'
    }
    const id = req?.id || `appr_${randomUUID().slice(0, 8)}`
    try {
      const presentRes = await fetch(`${gw.origin}/gateway/approval/present`, {
        method: 'POST',
        headers: { authorization: `Bearer ${gw.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          id,
          tool: req?.toolName || req?.tool || '',
          summary: req?.summary || req?.title || req?.description || '',
          reason: req?.reason || '',
        }),
        signal: AbortSignal.timeout(3_000),
      })
      if (!presentRes.ok) return typeof next === 'function' ? next() : 'unavailable'
    } catch {
      return typeof next === 'function' ? next() : 'unavailable'
    }
    return new Promise((resolve) => {
      const cleanup = () => {
        const entry = pendingApprovals.get(id)
        if (entry?.timer) clearTimeout(entry.timer)
        pendingApprovals.delete(id)
      }
      const timer = setTimeout(() => {
        cleanup()
        resolve(typeof next === 'function' ? next() : 'unavailable')
      }, 5 * 60 * 1000)
      timer.unref?.()
      req?.signal?.addEventListener?.('abort', () => {
        cleanup()
        resolve('cancelled')
      }, { once: true })
      pendingApprovals.set(id, {
        id,
        tool: req?.toolName || req?.tool || '',
        summary: req?.summary || req?.title || req?.description || '',
        createdAt: new Date().toISOString(),
        timer,
        resolve: (decision) => {
          cleanup()
          const outcome = normalizeApprovalOutcome(decision)
          debugBus.push({ source: 'host', domain: 'approval', event: 'approval:resolved', summary: `${id} -> ${outcome}`, data: { id, decision, outcome } })
          resolve(outcome)
        },
      })
      debugBus.push({ source: 'host', domain: 'approval', event: 'approval:requested', summary: `${id} (${req?.toolName || req?.tool || 'tool'}): ${req?.summary || req?.title || ''}`, data: { id, tool: req?.toolName || req?.tool } })
    })
  })

  ctx.on('worker/completed', async ({ workerId, status, summary } = {}) => {
    debugBus.push({ source: 'host', domain: 'worker', event: 'worker:completed', level: status === 'failed' ? 'error' : 'info', summary: `${workerId} (${status}): ${String(summary || '').slice(0, 120)}`, data: { workerId, status, summary } })
    const targetSession = injectedHead?.currentSessionId || room
    if (!targetSession || !summary) return
    try {
      await injectInternalEvent(
        targetSession,
        `[Event:worker_done id=${workerId} status=${status}] ${summary}\n（如有需要请向用户汇报结果，否则调用 no_reply() 静默结束。）`,
        'worker_done',
      )
    } catch {
      // Best-effort delivery to HEAD.
    }
  })
  function watchTurn(sessionId, timeoutMs) {
    const waiter = { sawRunning: false, timer: null, finish: null }
    const promise = new Promise((resolve) => {
      waiter.finish = (why) => {
        clearTimeout(waiter.timer)
        const list = turnWaiters.get(sessionId) ?? []
        const index = list.indexOf(waiter)
        if (index >= 0) list.splice(index, 1)
        if (!list.length) turnWaiters.delete(sessionId)
        resolve(why)
      }
      waiter.timer = setTimeout(() => waiter.finish('timeout'), timeoutMs)
      waiter.timer.unref?.()
      const list = turnWaiters.get(sessionId) ?? []
      list.push(waiter)
      turnWaiters.set(sessionId, list)
    })
    return {
      promise,
      started: () => waiter.sawRunning,
      cancel: (why = 'cancelled') => waiter.finish(why),
    }
  }

  /**
   * The room is named after its first message, and the first message is often
   * a check. While the user has not said anything yet, keep her name on it.
   */
  async function fixRoomTitle() {
    try {
      const events = (await readSession(room).catch(() => undefined))?.events ?? []
      const typedByUser = (event) => {
        if (event?.type !== 'user/message') return false
        const said = messageText(event).replace(/\s+/g, ' ').trim()
        if (!said || isWakeMark(said)) return false
        return !/^(Current runtime context|Time sampled|<system-reminder)/.test(said)
      }
      if (events.some(typedByUser)) return
      const current = [...events].reverse().find((event) => event?.type === 'session/title')?.data?.title
      if (current === HER_NAME) return
      await ctx.sessionController.rename({ sessionId: room, title: HER_NAME }).catch(() => {})
    } catch {
      // a title is cosmetic; never let it fail a wake
    }
  }

  /**
   * One wake turn, in her own room. No second session, no archive dance: the
   * check is an ordinary turn in the conversation she already has, carrying a
   * marked message that is not from the user. Her words leave through the same
   * flush the room already uses.
   */
  async function wakeTurn(text) {
    const targetSession = injectedHead?.currentSessionId || room
    await ensureSession(targetSession)
    const turn = watchTurn(targetSession, 180_000)
    try {
      const injected = await injectInternalEvent(targetSession, text, 'system_wake')
      if (!injected) {
        // Fallback only for headless unit tests without ctx.agents; same envelope contract.
        await ctx.sessionController.prompt(
          {
            sessionId: targetSession,
            requestId: `${targetSession}-wake-${Date.now()}`,
            mode: 'queue',
            content: [{ type: 'text', text: formatInternalEvent('system_wake', text) }],
          },
          new AbortController().signal,
        )
      }
      const why = await turn.promise
      if (why === 'timeout') {
        ctx.logger?.warn?.('[whale-girl] wakeTurn timed out after 180s')
        try {
          ctx.sessionController.cancel({ sessionId: room })
        } catch (err) {
          ctx.logger?.warn?.(`[whale-girl] cancel failed: ${String(err?.message ?? err)}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 3000))
      }
      await flushSession(room)
      await fixRoomTitle()
      return why
    } finally {
      turn.cancel()
    }
  }

  /** Remove one session's log folder and its projection cache. */
  async function removeSessionFiles(home, sessionId) {
    try {
      const root = join(home, 'sessions')
      for (const dirName of await readdirSync(root)) {
        const target = join(root, dirName, sessionId)
        if (existsSync(target)) await rm(target, { recursive: true, force: true })
      }
    } catch {
      // a missing sessions root only means there is nothing to remove
    }
    await rm(join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`), { force: true }).catch(() => {})
  }

  /** The durable header of a session log, or null when it cannot be read. */
  async function sessionHeader(home, sessionId) {
    try {
      const root = join(home, 'sessions')
      for (const dirName of await readdirSync(root)) {
        const file = join(root, dirName, sessionId, 'session.v4.jsonl.zstd')
        if (!existsSync(file)) continue
        const first = zstdDecompressSync(await readFile(file)).toString('utf8').split('\n')[0]
        return JSON.parse(first)
      }
    } catch {
      // an unreadable log is left alone on purpose
    }
    return null
  }

  /**
   * DSH leaves a blank conversation in her workspace every time the page is
   * opened (the client half archives it so it is never seen). Archiving only
   * hides it, and the id then stays forever, so the truly empty ones are
   * deleted: no message of any kind, not her preset, untouched for half a
   * minute. One line from the user and it is left alone.
   */
  async function cleanupDrafts() {
    try {
      const home = process.env.DSH_HOME || join(homedir(), '.dsh')
      const listed = await ctx.sessionController.list({})
      const items = Array.isArray(listed) ? listed : listed?.items ?? []
      const entity = await ctx.workspaceRegistry.resolveByPath(workspace).catch(() => undefined)
      const drafts = items.filter(
        (item) =>
          item?.blank === true &&
          item.agentAvailable !== true &&
          item.running !== true &&
          item.sessionId !== room &&
          item.cwd === workspace &&
          Date.now() - (Number(item.updatedAt) || 0) > 30_000,
      )
      let removed = 0
      for (const item of drafts) {
        const header = await sessionHeader(home, item.sessionId)
        if (!header || header.agentPreset === c.roomPreset) continue
        await ctx.workspaceRegistry.unarchiveSession(item.sessionId).catch(() => {})
        if (entity) await entity.detachSession(item.sessionId).catch(() => {})
        await removeSessionFiles(home, item.sessionId)
        removed += 1
      }
      if (removed) ctx.logger?.info?.(`[whale-girl] cleaned up ${removed} empty draft sessions`)
    } catch {
      // housekeeping only: never let it break boot
    }
  }

  // Is she there, or asleep? The pet cannot see this process, so the clock
  // writes a small liveness file and the pet reads how old it is.
  const dayState = { day: dayKey(new Date()), woke: 0, said: 0, lastWake: '' }
  const writeState = async () => {
    const now = new Date()
    const today = dayKey(now)
    if (today !== dayState.day) {
      dayState.day = today
      dayState.woke = 0
      dayState.said = 0
    }
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(
        statePath,
        JSON.stringify({
          at: now.toISOString(),
          wokeToday: dayState.woke,
          saidToday: dayState.said,
          lastWake: dayState.lastWake,
        }),
      )
    } catch {
      // a missing state file only makes the pet look asleep; nothing else breaks
    }
  }

  // The inbox is a dumb pipe: anything that arrives is stored verbatim with the
  // way it arrived. No parsing, no classification, no scoring.
  const inboxHash = (raw) => createHash('sha256').update(String(raw)).digest('hex')
  let inboxCache = null

  // `lastSeq` is a delivery watermark: only a batch that actually reached her
  // moves it. An arrival the room already answered is marked in `skipped`
  // instead, so it can never jump over an entry that is still waiting.
  async function readInboxState() {
    if (inboxCache) return inboxCache
    try {
      const saved = JSON.parse(await readFile(inboxStatePath, 'utf8'))
      inboxCache = {
        lastSeq: Number(saved?.lastSeq) || 0,
        seen: Array.isArray(saved?.seen) ? saved.seen.filter((item) => typeof item === 'string').slice(-200) : [],
        skipped: Array.isArray(saved?.skipped) ? saved.skipped.filter((seq) => typeof seq === 'number') : [],
      }
    } catch {
      inboxCache = { lastSeq: 0, seen: [], skipped: [] }
    }
    return inboxCache
  }

  async function writeInboxState(state) {
    const lastSeq = Math.max(state.lastSeq, inboxCache?.lastSeq ?? 0)
    const skipped = [...new Set([...(inboxCache?.skipped ?? []), ...(state.skipped ?? [])])].filter((seq) => seq > lastSeq).slice(-500)
    const committed = { lastSeq, seen: [...new Set([...(inboxCache?.seen ?? []), ...state.seen])].slice(-200), skipped }
    inboxCache = committed
    try {
      await mkdir(dir, { recursive: true })
      await writeRecoveryState(inboxStatePath, committed)
      await compactJournal(inboxPath, committed.lastSeq, 200)
    } catch {
      // a lost state file only costs a duplicate wake
    }
  }

  /** Append one arrival verbatim; identical bytes never enter twice. */
  async function appendInbox(via, raw, { consume = false } = {}) {
    const state = await readInboxState()
    const hash = inboxHash(raw)
    if (state.seen.includes(hash)) return { duplicate: true, state }
    const text = String(raw)
    let seq = state.lastSeq + 1
    try {
      const existing = await readFile(inboxPath, 'utf8')
      const last = existing.trim().split('\n').filter(Boolean).at(-1)
      if (last) seq = Math.max(seq, (JSON.parse(last).seq ?? 0) + 1)
    } catch {
      // first entry
    }
    const entry = { seq, at: new Date().toISOString(), via, raw: text }
    try {
      await mkdir(dir, { recursive: true })
      await appendJournal(inboxPath, entry)
    } catch {
      return { duplicate: false, failed: true, state }
    }
    // A consumed arrival is handled by the turn that just produced it. It must
    // not move the watermark: anything older is still waiting for a wake.
    const next = {
      lastSeq: state.lastSeq,
      seen: [...state.seen, hash].slice(-200),
      skipped: consume ? [...(state.skipped ?? []), seq] : state.skipped ?? [],
    }
    await writeInboxState(next)
    return { duplicate: false, entry, state: next }
  }

  async function readNewInbox(lastSeq, limit = 5) {
    const state = await readInboxState()
    const skipped = new Set(state.skipped ?? [])
    let raw = ''
    try {
      raw = await readFile(inboxPath, 'utf8')
    } catch {
      return []
    }
    const entries = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      if (typeof entry?.seq !== 'number' || entry.seq <= lastSeq) continue
      if (skipped.has(entry.seq)) continue
      entries.push({ seq: entry.seq, at: String(entry.at ?? ''), via: String(entry.via ?? 'event'), raw: String(entry.raw ?? '') })
    }
    // oldest first: what waited longest is delivered first, the rest next time
    return entries.slice(0, limit)
  }

  /** Everything still waiting, oldest first. */
  async function pendingInbox(state) {
    return readNewInbox(state.lastSeq, Number.MAX_SAFE_INTEGER)
  }

  /**
   * After a long downtime the queue can hold more than one wake is worth.
   * Keep the newest five and say so; the rest are gone on purpose, not by
   * accident.
   */
  async function pruneInbox() {
    const state = await readInboxState()
    const pending = await pendingInbox(state)
    if (pending.length <= 5) return
    const keep = pending.slice(-5)
    await writeInboxState({ ...state, lastSeq: keep[0].seq - 1 })
  }

  let waking = false
  let skippedWakes = 0

  async function wake({ via = 'clock' } = {}) {
    await ready.catch(() => {})
    if (waking) return
    waking = true
    const now = new Date()
    try {
      if (isQuiet(now, c.quietFrom, c.quietTo)) return
      if (roomRunning.value) return
      const state = await readInboxState()
      const entries = await readNewInbox(state.lastSeq)
      if (!entries.length) {
        skippedWakes += 1
        return
      }

      dayState.woke += 1
      dayState.lastWake = now.toISOString()
      void writeState()
      void auditSessions()

      const material = entries.map((entry) => `#${entry.seq} ${entry.at} [${entry.via}]\n${entry.raw}`).join('\n\n')
      lastCheck = { commitment: '', headline: '' }
      const text = [
        `${WAKE_MARK}以下不是你发的，是收件箱。这是你自己的一次检查，不是用户在说话。`,
        `时间：${now.toLocaleString()}`,
        '',
        '上次之后新到的（原样，最多 5 条）：',
        material,
        '',
        '你自己决定：有新结果才说；需要执行或查外面的事就交给 Worker，没有值得说的就保持安静。',
      ].join('\n')

      if (await mutedToday()) return
      try {
        await wakeTurn(text)
      } catch (err) {
        ctx.logger?.warn?.(`[whale-girl] wake (${via}) failed: ${String(err?.message ?? err)}`)
        return
      }
      const latest = entries.at(-1)?.seq ?? state.lastSeq
      await writeInboxState({ lastSeq: Math.max(state.lastSeq, latest), seen: state.seen, skipped: state.skipped ?? [] })
    } finally {
      waking = false
    }
  }

  // Legacy 90-min heartbeat wake, dreamWorkspace, and USER.md firstMeet are retired in M2
  // (replaced by ctx.head lazy rotation, Goal-owned schedule_*, and ctx.routines memory:capture/semantic).
  void (async () => {
    await ready.catch(() => {})
    await ensureHeadSession().catch(() => {})
    await pruneInbox().catch(() => {})
    await cleanupDrafts().catch(() => {})
    await auditSessions()
    await writeState()
    // Stickers are whale:// resources, not tools (2026-12-05 ruling): discovery is
    // reading the catalog where SHE reads — her own workspace. Republished every boot
    // so upgrades add entries without any tool surface.
    try {
      const { listStickers } = await import('./gateway/stickers.mjs')
      const catalog = listStickers().map((e) => ({
        uri: `whale://sticker/${e.id}`,
        label: e.label,
        keywords: e.keywords,
      }))
      await writeFile(join(workspace, 'stickers.catalog.json'), JSON.stringify(catalog, null, 2) + '\n')
    } catch { /* housekeeping only */ }
  })()
  // Which sessions live in her workspace right now? Written only when it
  // changes, so a stray is traceable to a boot or a specific moment.
  let lastAudit = ''
  const auditSessions = async () => {
    try {
      const file = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'storages', 'workspace.json')
      const data = JSON.parse(await readFile(file, 'utf8'))
      const tables = data?.tables?.workspaces ?? {}
      const mine = Object.values(tables).find((w) => w && (w.title === '鲸鱼娘' || (w.path || '') === workspace))
      const ids = Array.isArray(mine?.sessionIds) ? [...mine.sessionIds].sort() : []
      const line = JSON.stringify({ at: new Date().toISOString(), ids })
      if (line === lastAudit) return
      lastAudit = line
      await appendRotatingLog(join(dir, 'audit.jsonl'), line + '\n').catch(() => {})
    } catch {
      // audit is diagnostic only
    }
  }

  const stateTimer = setInterval(() => void writeState(), 30_000)
  stateTimer.unref?.()
  ctx.effect(() => () => clearInterval(stateTimer))

  // Blank drafts appear whenever the page is opened; sweep them so neither the
  // workspace membership nor the archive set grows without bound.
  const draftTimer = setInterval(() => void cleanupDrafts(), 30_000)
  draftTimer.unref?.()
  ctx.effect(() => () => clearInterval(draftTimer))

  // Her words: every assistant line she commits leaves once, whoever she is
  // talking to. Identity, not a time window: a turn can hold many steps, so we
  // read every `assistant/message` newer than that session's cursor and dedupe
  // by message id. Cursors live on disk (`{session: {seq, ids}}`), so a restart
  // resumes instead of replaying or skipping.
  //
  // One exception: a turn the trigger scheduler started is a scheduled run, and
  // of what she says in it only the reply that ends the run leaves
  // (protocol/run-replies.mjs). The cursor still walks past every line.
  //
  // Scope: her own turns — the whale preset at delegation depth 0. A standard
  // session in her workspace is not her voice and must not bubble.
  const cursorsPath = join(dir, 'outbox.cursors.json')
  const cursors = {}
  const bootAt = Date.now()
  let cursorsReady = false
  const loadCursors = (async () => {
    try {
      const saved = JSON.parse(await readFile(cursorsPath, 'utf8'))
      for (const [sessionId, value] of Object.entries(saved?.sessions ?? {})) {
        if (!value) continue
        const ids = Array.isArray(value.ids) ? value.ids.filter((id) => typeof id === 'string') : []
        cursors[sessionId] = { seq: Number(value.seq) || 0, ids }
      }
    } catch {
      // no cursors yet: every session seeds itself on its first flush
    }
    cursorsReady = true
  })()

  const saveCursors = async () => {
    try {
      await mkdir(dir, { recursive: true })
      await writeRecoveryState(cursorsPath, { sessions: cursors })
    } catch {
      // a lost cursor costs one replay; the id set still blocks duplicates
    }
  }

  /** Her own turn: the whale preset, top level. */
  const owns = (header) => !!header && header.agentPreset === c.roomPreset && (header.delegationDepth ?? 0) === 0

  const assistantSeq = (events) => {
    let tail = 0
    for (const event of events ?? []) {
      if (event?.type === 'assistant/message') tail = Math.max(tail, event.seq ?? 0)
    }
    return tail
  }

  /** One committed line: into the day's memory, and out unless it is "nothing". */
  /** "今天别说话": the day she was told to keep quiet. */
  const mutedToday = () => mutedTodayInDir(dir, dayKey(new Date()))

  // The bubble's half-sentence source: what this check was actually about.
  let lastCheck = { commitment: '', headline: '' }

  const say = async (event, text, sessionId) => {
    if (!text || !String(text).trim()) return
    dayState.said += 1
    void writeState()
    if (await mutedToday()) return
    const source = lastCheck.commitment
      ? `你让我盯的${lastCheck.commitment}`
      : lastCheck.headline
        ? lastCheck.headline
        : ''
    // Identity is minted at the source, once (2026-12-05 architecture ruling): the
    // upstream session message id IS this utterance's identity everywhere — outbox,
    // gateway envelope, SSE, history projection. Transport never re-mints. The hash
    // fallback covers the rare event that carries no upstream id at all.
    const upstreamId = typeof event.data?.message?.id === 'string' && event.data.message.id.trim()
      ? event.data.message.id.trim()
      : null
    const id = upstreamId || `ut_${createHash('sha256').update(`${sessionId}\u0000${event.seq}`).digest('hex')}`
    const ref = Number.isSafeInteger(event?.seq) ? { sessionId, seq: event.seq } : undefined
    return appendOutbox(text, sessionId, source, id, undefined, undefined, undefined, ref)
  }

  const presetOf = (agent) => {
    try {
      const preset = ctx.sessionProjections.stateOf(agent?.session, 'agentPreset')
      if (preset) return preset
    } catch {
      // projection service absent: fall back to the header below
    }
    return agent?.session?.header?.agentPreset
  }

  // Backend-typed user messages reach the session without touching the gateway;
  // mirror them into the gateway timeline so surfaces render complete conversations.
  const observedRpcIds = new Set()
  const observeExternalUserMessage = async (rpcId, text, event) => {
    if (observedRpcIds.has(rpcId)) return
    observedRpcIds.add(rpcId)
    if (observedRpcIds.size > 500) {
      // FIFO-trim: this is a dedupe cache, not a journal.
      const first = observedRpcIds.values().next().value
      observedRpcIds.delete(first)
    }
    try {
      const gwFile = join(dir, 'gateway.json')
      if (!existsSync(gwFile)) return
      const gw = JSON.parse(await readFile(gwFile, 'utf8'))
      const at = new Date(Number(event?.time) || Date.now()).toISOString()
      await fetch(`${gw.origin}/gateway/observe`, {
        method: 'POST',
        headers: { authorization: `Bearer ${gw.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id: `backend:${rpcId}`, text, at, channelId: 'backend' }),
        signal: AbortSignal.timeout(4_000),
      })
    } catch {
      // Gateway down: the observation is lost, her reply still lands — the
      // lesser evil; do not block the flush pipeline on it.
    }
  }

  const flushing = new Map()
  const flushSession = (sessionId, headerHint, presetHint) => {
    if (!sessionId) return Promise.resolve()
    if (flushing.has(sessionId)) return flushing.get(sessionId)
    const work = (async () => {
      await cursorsReady
      const inspected = await readSession(sessionId)
      const events = inspected?.events ?? []
      if (!events.length) return
      const header = inspected?.meta ?? headerHint
      if (!header) return
      // A session the UI switched to her preset keeps `standard` in its header;
      // the pre-step hook and the status event carry the real preset instead.
      const hers = speakingSessions.has(sessionId) || owns(header) || presetHint === c.roomPreset
      if (!hers) return
      let cursor = cursors[sessionId]
      if (!cursor) {
        // A session born after this host boot is all new: start at zero so its
        // first line leaves. A resumed or forked one carries history: start at
        // the tail so old conversation stays quiet.
        const fresh = !header.isSeeded && (Number(header.createdAt) || 0) >= bootAt
        cursor = cursors[sessionId] = { seq: fresh ? 0 : assistantSeq(events), ids: [] }
        await saveCursors()
      }
      // A scheduled run reaches him with its final reply only: see protocol/run-replies.mjs.
      const run = runReplies(events)
      const pending = []
      for (const event of events) {
        if (event?.type === 'user/message') {
          // The wake material is her own instruction, not something the user
          // said: it must not re-enter the inbox as an arrival.
          // Only lines the user actually typed, and only ones this flush has
          // not walked past: the check material carries the wake mark and is
          // not an arrival at all.
          if ((event.seq ?? 0) <= cursor.seq) continue
          cursor.seq = Math.max(cursor.seq, event.seq ?? 0)
          const said = messageText(event).replace(/\s+/g, ' ').trim()
          if (said && !isWakeMark(said) && !/^(Current runtime context|Time sampled|<system-reminder)/.test(said)) {
            void appendInbox('user', said, { consume: true })
          }
          // A user line that never passed through the gateway (typed into the dsh
          // backend GUI straight into the session, rpcId without the gw-in_/gw-feishu
          // prefixes) is invisible to every surface: the Client renders only the
          // gateway timeline, so her reply would show up orphaned. Project these
          // as observations — timeline-only, never re-submitted to the agent.
          const rpcId = event?.data?.source?.rpcId
          if (
            event?.data?.source?.kind === 'user'
            && typeof rpcId === 'string'
            && !rpcId.startsWith('gw-in_')
            && !rpcId.startsWith('gw-feishu:')
            && !rpcId.startsWith('whale-promise-')
            && said
          ) {
            void observeExternalUserMessage(rpcId, said, event)
          }
          continue
        }
        if (event?.type !== 'assistant/message') continue
        if ((event.seq ?? 0) <= cursor.seq) continue
        // The run is still going: nothing of it leaves yet, and the cursor must not walk past it.
        if (run.waiting.has(event.seq)) break
        const id = event?.data?.message?.id
        if (typeof id === 'string' && cursor.ids.includes(id)) {
          cursor.seq = Math.max(cursor.seq, event.seq ?? 0)
          continue
        }
        // A line said on the way through a run is walked past like an empty one: not journaled, not sent.
        pending.push({ event, id, text: run.dropped.has(event.seq) ? '' : messageText(event).replace(/\s+/g, ' ').trim() })
      }
      for (const item of pending) {
        if (item.text) {
          const reply = await say(item.event, item.text, sessionId)
          if (reply) {
            const start = events.findLast(event => event.type === 'turn/start' && event.data?.turn === item.event.data?.turn)?.seq
            for (const input of events) if (input.type === 'user/message' && input.seq > start && input.seq < item.event.seq
              && input.data?.source?.rpcId?.startsWith('whale-promise-')) {
              await injectedTasks?.markReminderReply(input.data.source.rpcId, reply.id)
            }
          }
        }
        if (typeof item.id === 'string') {
          cursor.ids.push(item.id)
          if (cursor.ids.length > 200) cursor.ids.splice(0, cursor.ids.length - 200)
        }
        cursor.seq = Math.max(cursor.seq, item.event.seq ?? 0)
      }
      if (pending.length) await saveCursors()
    })().catch((err) => {
      if (process.env.WHALE_DEBUG) {
        void appendRotatingLog(join(dir, 'outbox.log'), `${new Date().toISOString()} flush ${sessionId} failed: ${String(err?.message ?? err)}\n`).catch(() => {})
      }
    }).finally(() => {
      flushing.delete(sessionId)
    })
    flushing.set(sessionId, work)
    return work
  }

  // A turn is over when she goes idle: that is the moment the whole turn is on
  // the record, tool steps included.
  // Transient turn failure (2026-12-05 owner ruling): a turn ending in error is a
  // fact of the stream; the desktop — itself a projection — shows it as a temporary
  // status that retires with fresh activity, never a permanent transcript line.
  // Noise discipline: one error at a time, cleared by any new turn.
  let liveTurnError = null
  let liveTurnEndSeen = false
  // Cold-start seeding (owner acceptance 2026-12-05 regression): the in-memory tracker
  // alone amnestied every error at relaunch — a restart is not a reply. Hydrate the
  // same fact the history walk would report, and retire it by the same rule (first
  // non-erroring close).
  void (async () => {
    try {
      const events = (await readSession(room).catch(() => undefined))?.events ?? []
      let seed = null
      let retired = false
      for (const event of events) {
        if (event?.type !== 'turn/end') continue
        if (event?.data?.reason?.kind === 'error') {
          seed = {
            at: new Date(Number(event?.time) || Date.now()).toISOString(),
            turn: Number(event?.data?.turn) || 0,
            message: String(event?.data?.reason?.error?.message || 'unknown error').slice(0, 500),
            code: typeof event?.data?.reason?.error?.code === 'string' ? event.data.reason.error.code : undefined,
          }
          retired = false
        } else if (seed) {
          retired = true
        }
      }
      if (seed && !retired && !liveTurnError && !liveTurnEndSeen) liveTurnError = seed
    } catch {
      // seeding is best-effort; the live tracker still covers everything from here on
    }
  })()
  ctx.on('agent/status', (payload = {}) => {
    const header = payload.agent?.session?.header
    if (process.env.WHALE_DEBUG) {
      void appendRotatingLog(join(dir, 'outbox.log'), `${new Date().toISOString()} status=${payload.status} session=${header?.id} header=${header?.agentPreset} preset=${presetOf(payload.agent)}\n`).catch(() => {})
    }
    const waiting = turnWaiters.get(header?.id)
    if (waiting?.length) {
      if (payload.status === 'running') for (const waiter of waiting) waiter.sawRunning = true
      else if (payload.status === 'idle') for (const waiter of [...waiting]) if (waiter.sawRunning) waiter.finish('idle')
    }
    const id = header?.id
    const isHead = isHeadSessionId(id)
    if (isHead) {
      roomRunning.value = payload.status === 'running'
      if (payload.status === 'running') heartbeat?.onHeadRunning()
      else if (payload.status === 'idle') heartbeat?.onHeadIdle()
    }
    doingNow.status(isHead ? room : id, payload.status)
    const preset = presetOf(payload.agent)
    const hers = !!id && preset === c.roomPreset && (header?.delegationDepth ?? 0) === 0
    // A session can be created under her preset and switched to another mode:
    // membership must follow the latest preset, never stay sticky.
    if (id) {
      if (hers) speakingSessions.add(id)
      else speakingSessions.delete(id)
    }
    if (payload.status !== 'idle') return
    if (!hers) return
    void flushSession(id, header, preset)
  })

  // Safety net for a status event that never arrives, and for lines she commits
  // outside a turn boundary. A missed event costs seconds, never a line.
  const outboxTimer = setInterval(() => {
    for (const sessionId of speakingSessions) void flushSession(sessionId)
    for (const sessionId of Object.keys(cursors)) void flushSession(sessionId)
  }, 5000)
  outboxTimer.unref?.()
  ctx.effect(() => () => clearInterval(outboxTimer))

  // "她记得的": one page, three blocks. Served here so it can read and write
  // her files; the page secret comes from the same data folder the pet reads.
  const uiSecret = randomUUID()
  void writeFile(uiPath, JSON.stringify({ secret: uiSecret })).catch(() => {})

  const memoryUser = async () => {
    const items = (injectedMemory?.facts?.records() ?? []).filter((entry) => entry.status === 'active' && entry.scope === 'user')
      .map((entry) => ({ ...entry, index: entry.id, observed: entry.added, source: entry.source?.kind }))
    return { raw: '', items }
  }

  const memoryCommitments = async () => {
    return ''
  }

  const memoryRecent = async () => {
    const days = []
    let names = []
    try {
      names = readdirSync(memoryDir)
    } catch {
      names = []
    }
    for (const name of names.filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort().slice(-3).reverse()) {
      const raw = await readFile(join(memoryDir, name), 'utf8').catch(() => '')
      const lines = raw
        .split('\n')
        .map((line) => line.replace(/^-\s*/, '').trim())
        .filter((line) => line && !line.startsWith('定时检查') && !line.startsWith('（无事）'))
        .slice(-6)
      if (lines.length) {
        const [, month, date] = name.slice(0, 10).split('-')
        days.push({ label: `${Number(month)}月${Number(date)}日`, lines })
      }
    }
    return days
  }

  const saveLines = async (path, lines) => writeFile(path, `${lines.join('\n')}\n`)

  let injectedWorkers = null
  let injectedTasks = null
  let injectedMemory = null
  let injectedMemoryCqrs = null
  let injectedGoals = null
  let injectedHead = null
  let injectedRoutines = null
  let heartbeat = null
  let injectedAgents = null
  let injectedExtensions = null
  let injectedPersistentAgent = null
  let injectedTriggers = null
  let injectedUsages = null
  let injectedDeepseekAccount = null
  let injectedCredentials = null
  let injectedAgentDefaultModel = null
  let injectedLlm = null
  let injectedConfigEditor = null
  const watchPromises = (tasks) => tasks?.nextPromiseWakeAt && startPromiseWakes({
    tasks,
    canWake: async (now) => {
      await ready
      return !isQuiet(now, c.quietFrom, c.quietTo) && !await mutedToday()
    },
    enqueue: async ({ id, dueThrough, entries }) => {
      await ensureSession(room)
      const refs = entries.slice(0, 10)
      const text = [
        `${WAKE_MARK}以下是系统的到期提醒检查，不是用户发言。`,
        `截至 ${dueThrough} 本批有 ${entries.length} 个到期提醒（最多列十项）：${JSON.stringify(refs)}`,
        '可按需用 goal_list / schedule_list 核对现状；若有值得告知用户的进展或提醒请简明说明，无需打扰则直接调用 no_reply() 静默结束。',
      ].join('\n')
      const targetSession = injectedHead?.currentSessionId || room
      const injected = await injectInternalEvent(targetSession, text, 'promise_wake')
      if (injected) return true
      const receipt = await ctx.sessionController.prompt({
        sessionId: targetSession, requestId: id, mode: 'queue', content: [{ type: 'text', text: formatInternalEvent('promise_wake', text) }],
      }, AbortSignal.timeout(30_000))
      return receipt?.accepted === true
    },
    onError: () => ctx.logger?.warn?.('[whale-girl] promise wake not confirmed; will retry with the same request'),
  })
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['extensions'], (scoped) => {
      injectedExtensions = scoped.extensions
      return () => { injectedExtensions = null }
    })
    ctx.inject(['triggers'], (scoped) => {
      injectedTriggers = scoped.triggers
      return () => { injectedTriggers = null }
    })
    ctx.inject(['usages'], (scoped) => {
      injectedUsages = scoped.usages
      return () => { injectedUsages = null }
    })
    ctx.inject(['memory'], (scoped) => {
      injectedMemory = scoped.memory
      bindConfirmationHistory(scoped.memory, confirmationHistoryPath)
      return () => { injectedMemory = null }
    })
    ctx.inject(['memoryCqrs'], (scoped) => {
      injectedMemoryCqrs = scoped.memoryCqrs
      return () => { injectedMemoryCqrs = null }
    })
    ctx.inject(['whaleGoals'], (scoped) => {
      injectedGoals = scoped.whaleGoals
      return () => { injectedGoals = null }
    })
    ctx.inject(['head'], (scoped) => {
      injectedHead = scoped.head
      return () => { injectedHead = null }
    })
    ctx.inject(['routines'], (scoped) => {
      injectedRoutines = scoped.routines
      const idleMs = Number(process.env.WHALE_HEARTBEAT_IDLE_MS) || DEFAULT_HEARTBEAT_IDLE_MS
      heartbeat = createHeartbeat({
        routines: scoped.routines,
        idleMs,
        // Architecture (docs/3-architecture/hyperagent-runtime.md): heartbeat carries NO
        // quiet gate in code — judgment of what a heartbeat is worth, including night
        // silence, lives in the persona (VALUES.md). Quiet hours remain the policy of
        // the autonomous wake paths (inbox/promise), a different mechanism.
        deliver: (text) => injectInternalEvent(injectedHead?.currentSessionId || room, text, HEARTBEAT_SOURCE_KIND),
      })
      return () => {
        heartbeat?.dispose()
        heartbeat = null
        injectedRoutines = null
      }
    })
    ctx.inject(['agents'], (scoped) => {
      injectedAgents = scoped.agents
      return () => { injectedAgents = null }
    })
    ctx.inject(['workers'], (scoped) => {
      injectedWorkers = scoped.workers
      return () => {
        injectedWorkers = null
      }
    })
    ctx.inject(['tasks'], (scoped) => {
      injectedTasks = scoped.tasks
      const stop = watchPromises(scoped.tasks)
      return () => {
        stop?.()
        injectedTasks = null
      }
    })
    ctx.inject(['persistentAgent'], (scoped) => {
      injectedPersistentAgent = scoped.persistentAgent
      return () => {
        injectedPersistentAgent = null
      }
    })
    ctx.inject(['deepseekAccount'], (scoped) => {
      injectedDeepseekAccount = scoped.deepseekAccount
      return () => { injectedDeepseekAccount = null }
    })
    ctx.inject(['credentials'], (scoped) => {
      injectedCredentials = scoped.credentials
      return () => { injectedCredentials = null }
    })
    ctx.inject(['agentDefaultModel'], (scoped) => {
      injectedAgentDefaultModel = scoped.agentDefaultModel
      return () => { injectedAgentDefaultModel = null }
    })
    ctx.inject(['llm'], (scoped) => {
      injectedLlm = scoped.llm
      return () => { injectedLlm = null }
    })
    ctx.inject(['configEditor'], (scoped) => {
      injectedConfigEditor = scoped.configEditor
      return () => { injectedConfigEditor = null }
    })
  } else {
    injectedWorkers = ctx?.workers ?? null
    injectedTasks = ctx?.tasks ?? null
    injectedMemory = ctx?.memory ?? null
    if (injectedMemory) bindConfirmationHistory(injectedMemory, confirmationHistoryPath)
    injectedExtensions = ctx?.extensions ?? null
    injectedPersistentAgent = ctx?.persistentAgent ?? null
    injectedTriggers = ctx?.triggers ?? null
    injectedUsages = ctx?.usages ?? null
    const stop = watchPromises(injectedTasks)
    if (stop) ctx.effect(() => stop)
  }

  const readJsonBody = async (req, limit = 1024 * 1024) => {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > limit) {
        const err = new Error('Payload too large')
        err.statusCode = 413
        throw err
      }
      chunks.push(chunk)
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    return raw ? JSON.parse(raw) : {}
  }

  const isAuthorizedUiRequest = (req, url) => {
    if (url.searchParams.get('k') === uiSecret) return true
    if (req.headers['x-whale-secret'] === uiSecret) return true
    const auth = req.headers.authorization
    if (typeof auth === 'string' && auth.startsWith('Bearer ') && auth.slice(7).trim() === uiSecret) return true
    return false
  }

  const uiServer = (req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (!isAuthorizedUiRequest(req, url)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('打不开')
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/work/triggers') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, triggers: [] }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/work/usages') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, usages: [] }))
        return
      }
      if (await handleWorkHttp(req, res, url, {
        tasks: injectedTasks, workers: injectedWorkers, localWorkers, extensions: null, memory: injectedMemory, memoryCqrs: injectedMemoryCqrs, goals: injectedGoals, routines: injectedRoutines, personaDir: join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'persona'),
        listLiveSkills: async () => {
          const skillsSvc = typeof ctx.get === 'function' ? ctx.get('skills') : ctx.skills
          if (!skillsSvc || typeof skillsSvc.snapshot !== 'function') return []
          const targetSession = injectedHead?.currentSessionId || room
          const headAgent = targetSession ? injectedAgents?.get?.(targetSession) : null
          const cwd = resolveWorkspacePath(c)
          const snap = await skillsSvc.snapshot({ cwd, scope: headAgent || undefined })
          const list = Array.isArray(snap?.skills) ? snap.skills : []
          return list
            .filter((s) => s && s.disableModelInvocation !== true && s.name)
            .map((s) => ({ id: s.name, name: s.name, description: String(s.description || ''), ...(typeof s.path === 'string' && s.path ? { path: s.path } : {}) }))
            .sort((a, b) => a.name.localeCompare(b.name))
        },
        readHeadContext: async () => {
          const sessionId = injectedHead?.currentSessionId || room
          const head = injectedHead?.snapshot?.() ?? null
          const projected = sessionId && typeof ctx.sessionController?.projections === 'function'
            ? await ctx.sessionController.projections({ sessionId }, AbortSignal.timeout(5_000))
            : null
          const values = projected?.values ?? {}
          return {
            sessionId,
            lastActiveAt: head?.lastActiveAt ?? null,
            rotatedAt: head?.chain?.[0]?.createdAt ?? null,
            windows: head?.chain?.length ?? 0,
            tokenUsage: values.tokenUsage ?? null,
            contextPressure: values.contextPressure ?? null,
            contextBreakdown: values.contextBreakdown ?? null,
          }
        },
        doing: doingNow, usages: null, readBody: readJsonBody,
        modelAuth: {
          deepseekAccount: injectedDeepseekAccount,
          credentials: injectedCredentials,
          agentDefaultModel: injectedAgentDefaultModel,
          llm: injectedLlm,
          configEditor: injectedConfigEditor,
          onSelectionChange: (sel) => syncHeadModelSelection(null, sel),
          callbackOrigin: () => {
            const host = req.headers.host
            if (host) return `http://${host}`
            try {
              const ui = JSON.parse(readFileSync(join(dir, 'ui.json'), 'utf8'))
              if (ui?.url) return new URL(ui.url).origin
            } catch {}
            return `http://127.0.0.1:${process.env.WHALE_HOST_PORT || 54380}`
          },
        },
      })) return
      // Reaction state lives nowhere but the session stream (2026-12-05 ruling):
      // attrs of kind="channel:reaction" reminders are the complete truth for machine
      // replay and her perception alike. Reading = folding the head chain's events;
      // writing = injecting the structured reminder. There is no journal and no cache.
      const loadReactionEvents = async () => {
        const chainIds = injectedHead?.snapshot
          ? [...new Set((injectedHead.snapshot().chain || []).slice(0, 5).map((e) => e.sessionId).filter(Boolean))].reverse()
          : []
        const sessionIds = chainIds.length ? chainIds : [injectedHead?.currentSessionId || room].filter(Boolean)
        const events = []
        for (const sid of sessionIds) {
          events.push(...((await readSession(sid).catch(() => undefined))?.events ?? []))
        }
        return events
      }
      if (req.method === 'GET' && url.pathname === '/whale/reactions') {
        const events = await loadReactionEvents()
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, reactions: reduceReactionEvents(events) }))
        return
      }
      if (req.method === 'POST' && url.pathname === '/whale/react') {
        const body = await readJsonBody(req, 16 * 1024)
        const emoji = typeof body?.emoji === 'string' ? body.emoji.trim().slice(0, 8) : ''
        const target = typeof body?.target === 'string' ? body.target.trim().slice(0, 300) : ''
        const actor = body?.actor === 'agent' ? 'agent' : 'user'
        const channel = typeof body?.channel === 'string' && body.channel.trim() ? body.channel.trim().slice(0, 40) : 'desktop'
        if (!emoji || !target) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'emoji and target are required' }))
          return
        }
        // Toggle against the stream truth, never against memory: after a restart the
        // only correct answer to "is it there" comes from folding the events.
        const events = await loadReactionEvents()
        const action = reactionPresent(events, target, emoji, actor) ? 'removed' : 'added'
        const injection = composeReactionInjection({ target, emoji, action, actor, channel })
        const targetSession = injectedHead?.currentSessionId || room
        try {
          await ensureSession(targetSession)
          let agent = injectedAgents?.get?.(targetSession)
          if (!agent && typeof ctx.sessionController?.resume === 'function') {
            await ctx.sessionController.resume({ sessionId: targetSession }, new AbortController().signal).catch(() => {})
            agent = injectedAgents?.get?.(targetSession)
          }
          if (agent && typeof agent.followup === 'function') {
            agent.followup(createUserMessage({
              content: [{ type: 'text', text: injection }],
              source: { kind: 'channel:reaction', channelId: String(body?.channelId || 'desktop') },
            }))
          }
        } catch {
          // injection failure must not block the state reply — the next write retries
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, target, emoji, action, actor }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/presence') {
        // What the room is doing right now, for the gateway's presence fan-out.
        const works = localWorkers?.list ? localWorkers.list({ limit: 12 }) : []
        const workers = works.map((w) => ({
          worker_id: w.worker_id || w.id,
          status: w.status || (w.running ? 'running' : 'done'),
          running: Boolean(w.running || w.status === 'running'),
          owner: w.owner || { kind: 'chat', ref: 'desktop' },
          created_at: w.created_at || null,
          completed_at: w.completed_at || null,
          prompt_preview: w.prompt_preview || '',
          result_preview: w.result_preview || null,
        }))
        const doing = doingNow.snapshot({ tasks: [], works })
        const running = roomRunning.value
        const busy = running || ['tool', 'thinking', 'working'].includes(doing.state)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, busy, running, activity: doing.state, doing, workers, turnError: liveTurnError }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/outbox') {
        const after = Number(url.searchParams.get('after') ?? '0')
        if (!Number.isSafeInteger(after) || after < 0) {
          res.writeHead(400).end('Invalid outbox cursor')
          return
        }
        if (url.searchParams.get('ack') === String(after)) await compactJournal(outboxPath, after)
        const page = await readOwnerOutbox(outboxPath, after)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(page))
        return
      }
      if (req.method === 'POST' && url.pathname === '/whale/inbox') {
        const chunks = []
        let size = 0
        let tooLarge = false
        for await (const chunk of req) {
          size += chunk.length
          if (size > 64 * 1024) {
            tooLarge = true
            break
          }
          chunks.push(chunk)
        }
        if (tooLarge) {
          res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('too large')
          return
        }
        const raw = Buffer.concat(chunks).toString('utf8')
        const result = await appendInbox('event', raw)
        res.writeHead(202, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ accepted: true, seq: result.entry?.seq ?? null, duplicate: result.duplicate === true }))
        if (!result.duplicate && !waking) void wake({ via: 'event' })
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/memory') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(memoryPageHtml)
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/talk/recent') {
        // Single source of truth: project pure user/assistant messages from the HEAD session chain.
        // Pagination (2026-12-05 owner ruling): the chain is walked in full — the cursor
        // (an opaque base64 of {s: sessionId, q: beforeSeq}) marks the oldest already-seen
        // message, and because chain sessions partition time, seq comparisons extend
        // naturally into older sessions without the client knowing the topology.
        const chainIds = injectedHead?.snapshot
          ? [...new Set((injectedHead.snapshot().chain || []).map((e) => e.sessionId).filter(Boolean))].reverse()
          : []
        const sessionIds = chainIds.length ? chainIds : [injectedHead?.currentSessionId || room].filter(Boolean)
        const events = []
        // Anchor every projected message to its source event so whale://chat/<sid>#seq:<n> can find it.
        const sessionOf = new Map()
        for (const sid of sessionIds) {
          const evs = (await readSession(sid).catch(() => undefined))?.events ?? []
          for (const ev of evs) sessionOf.set(ev, sid)
          events.push(...evs)
        }
        const refOf = (event) => (sessionOf.has(event) && Number.isSafeInteger(event?.seq) ? { sessionId: sessionOf.get(event), seq: event.seq } : undefined)
        // Canonical display identity (2026-12-05 ruling, gateway-and-channels §1.1):
        // the dsh session log is the only identity minter; the displayed message id is
        // the URI anchor in surrogate form uref-<sessionId>-<seq>. Live SSE and history
        // projection must produce the SAME id for the same utterance — that equality is
        // what makes reactions and quotes survive restarts.
        // COMPAT: events without a session anchor fall back to positional seq- ids
        // (unstable across replays); death condition: all session chains resolve
        // through sessionOf so no event is ever anchorless.
        const canonicalId = (event, fallback) => {
          const ref = refOf(event)
          if (ref) return `uref-${ref.sessionId}-${ref.seq}`
          return fallback
        }
        const messages = []
        // Proactive means: this turn carried no words the user typed. A turn
        // can start from a background-job notice, a settled subagent, or her own
        // check material; none of those is him speaking. Injected context that
        // arrives alongside his line is not speech either.
        let turnHasUser = false
        let turnIndex = 0
        // 她问出口、还没被回答的问题：桌面至少要知道"她在等你"。
        let pendingQuestion = null
        // Same rule as delivery: of a scheduled run the panel shows the final reply only.
        const run = runReplies(events)
        for (const event of events) {
          if (event?.type === 'tool/call' && ['ask_user_question', 'ask_user'].includes(event?.data?.name)) {
            try {
              const args = JSON.parse(String(event?.data?.arguments ?? '{}'))
              const questions = event.data.name === 'ask_user'
                ? [{ id: event.data.callId, question: args.text, options: args.options?.map((label) => ({ label })) }]
                : Array.isArray(args?.questions) ? args.questions : []
              if (questions.length) {
                pendingQuestion = {
                  callId: String(event?.data?.callId ?? ''),
                  at: new Date(Number(event?.time) || Date.now()).toISOString(),
                  questions: questions.slice(0, 4).map((item) => ({
                    id: String(item?.id ?? ''),
                    question: String(item?.question ?? ''),
                    options: Array.isArray(item?.options)
                      ? item.options.slice(0, 6).map((option) => String(option?.label ?? ''))
                      : [],
                  })),
                }
              }
            } catch {
              // 参数不是 JSON 就不提示；宁可不提示，也不要瞎猜
            }
            continue
          }
          if (event?.type === 'tool/result' && pendingQuestion) {
            const callId = String(event?.data?.message?.toolCallId ?? event?.data?.toolCallId ?? '')
            if (!callId || callId === pendingQuestion.callId) pendingQuestion = null
          }
        }
        // Passive channel transcript: speech routed through channel_send to off-desktop
        // channels (her side) plus channel-stamped inbound (his side), in stream order.
        // Reconstructed purely from tool-call arguments and source stamps — the stream
        // already contains every word; no state is added anywhere.
        const transcript = []
        // Transient turn-failure state (2026-12-05 owner ruling): a turn ending in
        // error is a fact of the stream, and the desktop — itself a projection —
        // shows it as a temporary status, not a permanent transcript line. Noise
        // discipline: only the LATEST error survives, and only while nothing newer
        // has happened; a fresh turn/start retires it, and history pages never
        // carry it back.
        let lastTurnError = null
        let turnsSinceError = Infinity
        for (const event of events) {
          if (event?.type === 'turn/start') {
            turnHasUser = false
            turnIndex += 1
            turnsSinceError += 1
            continue
          }
          if (event?.type === 'turn/end' && event?.data?.reason?.kind === 'error') {
            lastTurnError = {
              at: new Date(Number(event?.time) || Date.now()).toISOString(),
              turn: Number(event?.data?.turn) || 0,
              message: String(event?.data?.reason?.error?.message || 'unknown error').slice(0, 500),
              code: typeof event?.data?.reason?.error?.code === 'string' ? event.data.reason.error.code : undefined,
            }
            turnsSinceError = 0
            continue
          }
          if (event?.type === 'turn/end') {
            // Retire on the first NON-error close after the error (owner acceptance
            // 2026-12-05: replies normal yet the banner persisted). The notice means
            // "the last reply failed" — once any later turn closes without erroring,
            // the failure is no longer the freshest fact. Previously only turn/start
            // incremented the counter, so the banner survived one full successful turn
            // and retired a whole turn late.
            if (turnsSinceError !== Infinity) turnsSinceError = Infinity
            continue
          }
          if (event?.type === 'user/message') {
            const raw = messageText(event)
            // Body-only reminders (2026-12-05): match the body's bracketed channel:event
            // statement, not xml attrs. Legacy attr form kept while old logs age out.
            const bodyMatch = String(raw || '').match(/<system-reminder\b[^>]*>\s*\[channel:event [\w:-]+ (pet|poke)\]/)
              // COMPAT: pre-2026-12-05 reminders carried facts in xml attrs; keep parsing
              // them while session logs from that era can still be resumed. Death condition:
              // when no whale-girl session archive older than this version is ever resumed
              // (or next major version), drop this alternative.
              || String(raw || '').match(/<system-reminder\b[^>]*\bkind="channel:event"[^>]*\bevent="(pet|poke)"/)
              || String(raw || '').match(/\[Event:body_interaction\b[^\]]*kind=(pet|poke)[^\]]*\]/)
            if (bodyMatch) {
              const name = c.personaName || '鲸鱼娘'
              messages.push({
                id: canonicalId(event, `seq-${event?.seq ?? messages.length}`),
                role: 'system',
                text: bodyMatch[1] === 'pet' ? `你摸了摸${name}` : `你戳了戳${name}`,
                at: new Date(Number(event?.time) || Date.now()).toISOString(),
                ref: refOf(event),
              })
              continue
            }
            if (event?.data?.source?.kind !== 'user') continue
            const said = cleanTalkText(raw)
            const images = messageImages(event)
            // `said` may be indented markdown; the sentinel tests want the head.
            const head = said.trimStart()
            // An image with no words is still him speaking, so a turn that
            // carries one is not proactive.
            if ((said || images.length) && !isWakeMark(head)) turnHasUser = true
            if (!said && !images.length) continue
            if (isWakeMark(head)) continue
            // Nothing addressed to the machinery, and no harness-injected context.
            if (head.startsWith('（')) continue
            if (/^(Current runtime context|Time sampled|<system-reminder)/.test(head)) continue
            // Channel-origin speech (2026-12-05 owner ruling, passive transcript):
            // a message he sent from feishu is not desktop speech — it joins the
            // transcript of that channel's parallel conversation instead of posing
            // as a bubble in the here-and-now. Detection: the gateway stamps feishu
            // inbound rpcIds with the 'gw-feishu:' prefix.
            const rpcId = String(event?.data?.source?.rpcId ?? '')
            const channelMatch = rpcId.match(/^gw-([a-z]+):/)
            if (channelMatch && channelMatch[1] !== 'desktop' && channelMatch[1] !== 'web') {
              transcript.push({
                channel: channelMatch[1],
                who: 'owner',
                text: said,
                at: new Date(Number(event?.time) || Date.now()).toISOString(),
                seq: event?.seq ?? 0,
                ref: refOf(event),
              })
              // It still counts as him speaking for proactive attribution.
              continue
            }
            messages.push({
              id: canonicalId(event, `seq-${event?.seq ?? messages.length}`),
              role: 'user',
              text: said,
              at: new Date(Number(event?.time) || Date.now()).toISOString(),
              proactive: false,
              images,
              ref: refOf(event),
            })
            continue
          }
          if (event?.type === 'tool/result') {
            const rawTool = event?.data?.message?.content
            const rawStr = typeof rawTool === 'string'
              ? rawTool
              : Array.isArray(rawTool)
                ? rawTool.map((p) => p?.text || '').join('')
                : ''
            if (rawStr.includes('"artifact_id"') && rawStr.includes('"path"')) {
              try {
                const parsed = JSON.parse(rawStr)
                if (parsed?.artifact_id && parsed?.path) {
                  const title = String(parsed.title || parsed.name || 'artifact')
                  const summary = String(parsed.summary || '').trim()
                  const eventAt = new Date(Number(event?.time) || Date.now()).toISOString()
                  const cardId = `art_${String(parsed.artifact_id).replace(/^art_/, '')}`
                  const card = cardStore.get(cardId) ?? buildArtifactCard({
                    artifactId: parsed.artifact_id,
                    title,
                    summary,
                    path: parsed.path,
                    goalTitle: parsed.goal_title,
                    createdAt: eventAt,
                  })
                  messages.push({
                    id: card.card_id,
                    role: 'her',
                    text: summary ? `已交付「${title}」：${summary}` : `已交付「${title}」`,
                    at: eventAt,
                    proactive: !turnHasUser,
                    turnId: `t-${turnIndex}`,
                    blocks: [{ type: 'file', name: title, pathOrUrl: parsed.path, ...(summary ? { caption: summary } : {}) }],
                    card,
                    images: [],
                    ref: refOf(event),
                  })
                }
              } catch {
                // Ignore non-JSON tool results.
              }
            } else if (rawStr.includes('"card_id"')) {
              try {
                const parsed = JSON.parse(rawStr)
                if (parsed?.card_id && parsed?.delivered !== false) {
                  const card = cardStore.get(String(parsed.card_id))
                  if (card && !messages.some((m) => m.id === card.card_id)) {
                    messages.push({
                      id: card.card_id,
                      role: 'her',
                      text: card.summary || card.title,
                      at: card.created_at || new Date(Number(event?.time) || Date.now()).toISOString(),
                      proactive: !turnHasUser,
                      turnId: `t-${turnIndex}`,
                      card,
                      images: [],
                      ref: refOf(event),
                    })
                  }
                }
              } catch {
                // Ignore non-JSON tool results.
              }
            }
            continue
          }
          if (event?.type === 'tool/call' && event?.data?.name === 'channel_send') {
            try {
              const args = JSON.parse(String(event?.data?.arguments ?? '{}'))
              const ch = String(args.channel ?? args.channel_id ?? '').trim()
              const text = String(args.text ?? '').trim()
              if (text && ch && ch !== 'desktop' && ch !== 'web') {
                transcript.push({
                  channel: ch === 'desktop:pet' ? 'pet' : ch,
                  who: 'her',
                  text,
                  at: new Date(Number(event?.time) || Date.now()).toISOString(),
                  seq: event?.seq ?? 0,
                  ref: refOf(event),
                })
              }
            } catch {
              // Non-JSON arguments: skip the line, never guess.
            }
            continue
          }
          if (event?.type !== 'assistant/message') continue
          if (run.dropped.has(event.seq) || run.waiting.has(event.seq)) continue
          const text = cleanTalkText(messageText(event))
          if (!text) continue
          if (/^[（(]\s*无事\s*[）)]$/.test(text.trim())) continue
          messages.push({
            id: canonicalId(event, `seq-${event?.seq ?? messages.length}`),
            role: 'her',
            text,
            at: new Date(Number(event?.time) || Date.now()).toISOString(),
            proactive: !turnHasUser,
            turnId: `t-${turnIndex}`,
            images: messageImages(event),
            ref: refOf(event),
          })
        }
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)))
        let pool = messages
        const cursorRaw = String(url.searchParams.get('cursor') || '')
        if (cursorRaw) {
          try {
            const cur = JSON.parse(Buffer.from(cursorRaw, 'base64url').toString('utf8'))
            const cs = String(cur?.s ?? '')
            const cq = Number(cur?.q)
            if (cs && Number.isSafeInteger(cq)) {
              pool = messages.filter((m) => {
                const r = m?.ref
                if (!r || typeof r.sessionId !== 'string' || !Number.isSafeInteger(r.seq)) return false
                // Before the cursor means: an older session, or the same session below the mark.
                // Session order in `sessionIds` is chronological (oldest first).
                if (r.sessionId === cs) return r.seq < cq
                return sessionIds.indexOf(r.sessionId) < sessionIds.indexOf(cs)
              })
            }
          } catch {
            // A mangled cursor means the caller invented it; treat as absent rather than error.
          }
        }
        const page = pool.slice(-limit)
        const oldest = page[0]?.ref
        const exhausted = pool.length <= page.length
        const nextCursor = !exhausted && oldest && typeof oldest.sessionId === 'string' && Number.isSafeInteger(oldest.seq)
          ? Buffer.from(JSON.stringify({ s: oldest.sessionId, q: oldest.seq }), 'utf8').toString('base64url')
          : null
        // Episode merging (2026-12-05 owner ruling): everything on one channel between
        // two desktop-mainline events is ONE episode, however long the pauses — the
        // episode ends only when desktop speech resumes. Time gaps do not fragment a
        // parallel conversation; the mainline is the only spine. Folding is purely
        // mechanical — no summarization, nothing added or lost.
        // Cross-session ordering: bare seq restarts inside every session, so sorting by
        // seq alone scrambles time (an old session's seq 300 lands before the new one's
        // seq 50). The chain position is the major key, seq the minor.
        const sessionOrder = new Map(sessionIds.map((sid, idx) => [sid, idx]))
        const orderKey = (line) => {
          const si = sessionOrder.get(line.ref?.sessionId) ?? 0
          return [si, Number.isSafeInteger(line.seq) ? line.seq : 0]
        }
        const sorted = [...transcript].sort((a, b) => {
          const [ai, aq] = orderKey(a)
          const [bi, bq] = orderKey(b)
          return ai - bi || aq - bq
        })
        // Desktop mainline timestamps: an episode breaks when mainline speech falls
        // between two of its lines — that is the moment the owner returned here.
        const mainlineMs = messages.map((m) => Date.parse(m.at) || 0).sort((a, b) => a - b)
        const interrupted = (fromMs, toMs) => mainlineMs.some((t) => t > fromMs && t < toMs)
        const segments = []
        for (const line of sorted) {
          const last = segments[segments.length - 1]
          const ms = Date.parse(line.at) || 0
          if (last && last.channel === line.channel && !interrupted(last.endMs, ms)) {
            last.lines.push({ who: line.who, text: line.text, at: line.at })
            last.endMs = ms
            last.endAt = line.at
          } else {
            segments.push({
              id: `transcript-${line.channel}-${line.ref?.sessionId ?? 'x'}-${line.seq ?? segments.length}`,
              channel: line.channel,
              startAt: line.at,
              endAt: line.at,
              endMs: ms,
              lines: [{ who: line.who, text: line.text, at: line.at }],
            })
          }
        }
        for (const seg of segments) delete seg.endMs
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({
          messages: page,
          transcripts: (() => {
            // A transcript segment belongs to this page when it overlaps the page's time
            // span — transcript lines share the stream's clock with the messages around them.
            if (!page.length) return []
            const lo = Date.parse(page[0].at) || 0
            const hi = Date.parse(page[page.length - 1].at) || 0
            return segments.filter((seg) => {
              const st = Date.parse(seg.startAt) || 0
              const en = Date.parse(seg.endAt) || 0
              return en >= lo && st <= hi + 1000
            })
          })(),
          running: roomRunning.value,
          hasMore: Boolean(nextCursor),
          nextCursor,
          pendingQuestion,
          // Only the newest error, only while it is still the freshest fact —
          // a later turn (even a failed-then-retried one) retires it.
          turnError: lastTurnError && turnsSinceError <= 1 ? lastTurnError : null,
        }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/talk/image') {
        // The panel paints what `recent` named. An id is opaque; nothing about
        // it goes into a log, and the bytes never enter a response body as text.
        const id = String(url.searchParams.get('id') ?? '')
        if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(id)) {
          res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('bad id')
          return
        }
        let found
        try {
          found = await ctx.sessionController.attachment({ sessionId: room, attachmentId: id })
        } catch {
          // not referenced by this room, unknown id, unreadable store: all 404
          ctx.logger?.warn?.('[whale-girl] talk image unavailable')
          found = undefined
        }
        const data = found ? Buffer.from(String(found.data ?? ''), 'base64') : undefined
        if (!data || data.length === 0) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('not found')
          return
        }
        res.writeHead(200, {
          'content-type': String(found.attachment?.mediaType ?? 'application/octet-stream'),
          'cache-control': 'no-store',
          'content-length': String(data.length),
        })
        res.end(data)
        return
      }
      if (req.method === 'POST' && url.pathname === '/whale/talk/say') {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        let body = {}
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        } catch {
          body = {}
        }
        const images = talkImageParts(body?.images)
        if (!images.ok) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ accepted: false, error: 'bad-images' }))
          return
        }
        debugBus.push({
          source: body?.triggerType === 'event' || body?.layer === 'event' ? 'client' : 'gateway',
          domain: body?.channelId === 'pet' || body?.layer === 'event' ? 'pet' : 'gateway',
          event: body?.triggerType === 'event' || body?.layer === 'event' ? 'inbound:event' : 'inbound:message',
          summary: `[${body?.channelId || 'unknown'}] ${String(body?.text || body?.eventType || '(content)').slice(0, 100)}`,
          data: { channelId: body?.channelId, triggerType: body?.triggerType, layer: body?.layer, eventType: body?.eventType },
        })
        // Keep user messages 100% pure: non-user channel events wake the agent via
        // agent.followup(..., source: { kind: 'body_interaction' }) instead of forging a user prompt.
        if (body?.triggerType === 'event' || body?.layer === 'event') {
          const eventText = String(
            body?.text ?? (Array.isArray(body?.content) ? body.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : ''),
          ).trim()
          if (eventText) {
            const targetSession = injectedHead?.currentSessionId || room
            try {
              await ensureSession(targetSession)
              let agent = injectedAgents?.get?.(targetSession)
              if (!agent && typeof ctx.sessionController?.resume === 'function') {
                await ctx.sessionController.resume({ sessionId: targetSession }, new AbortController().signal).catch(() => {})
                agent = injectedAgents?.get?.(targetSession)
              }
              if (agent && typeof agent.followup === 'function') {
                const channelId = String(body?.channelId || 'desktop:pet')
                const wrappedText = eventText.startsWith('<system-reminder')
                  ? eventText
                  : wrapSystemReminder({ kind: 'channel:event', attrs: { channel: channelId }, body: eventText })
                agent.followup(createUserMessage({
                  content: [{ type: 'text', text: wrappedText }],
                  source: { kind: 'channel:event', channelId },
                }))
              }
            } catch {
              // Non-fatal: reflex cue already played on pet surface.
            }
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, accepted: true, eventOnly: true }))
          return
        }
        const text = String(body?.text ?? '').trim()
        // Words are optional only when she is being shown something.
        if (!text && images.parts.length === 0) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ accepted: false, error: 'empty' }))
          return
        }
        await ensureSession(room)
        // 她正在干活时插话走 steer：agent 在下一个 step 的边界就读到，不用等这一轮跑完。
        // 闲着时照旧开一轮（steer 在 idle driver 上也会开一轮，但 queue 的语义更直白）。
        const steering = roomRunning.value === true
        await ctx.sessionController.prompt(
          {
            sessionId: room,
            requestId: `${room}-talk-${Date.now()}`,
            mode: steering ? 'steer' : 'queue',
            content: talkContent(text, images.parts),
          },
          new AbortController().signal,
        )
        ctx.logger?.info?.(`[whale-girl] talk say: ${steering ? 'steer' : 'queue'}${images.parts.length ? ` +${images.parts.length} image` : ''}`)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ accepted: true, steered: steering }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/memory/data') {
        const user = await memoryUser()
        const commitmentsRaw = await memoryCommitments()
        const commitments = []
        commitmentsRaw.split('\n').forEach((line, index) => {
          const parsed = parseCommitment(line)
          if (parsed?.open) commitments.push({ index, text: parsed.text })
        })
        const body = JSON.stringify({
          user: user.items.map(({ id, revision, text, confidence }) => ({ id, revision, text, confidence })),
          commitments,
          recent: await memoryRecent(),
        })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(body)
        return
      }
      if (req.method === 'POST' && url.pathname === '/whale/memory/action') {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        let action = {}
        try {
          action = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        } catch {
          action = {}
        }
        try {
          if (action.action === 'user/update') {
            await injectedMemory.facts.change({ op: 'correct', id: action.id ?? action.index, revision: action.revision, text: action.text }, { kind: 'user_said', ref: 'web:memory' })
          } else if (action.action === 'user/delete') {
            await injectedMemory.facts.change({ op: 'revoke', id: action.id ?? action.index, revision: action.revision }, { kind: 'user_said', ref: 'web:memory' })
          } else if (action.action === 'commitment/close') {
            throw new Error('NOTES is retired; use the Task API')
          } else if (action.action === 'memory/clear') {
            for (const entry of injectedMemory?.facts?.records() ?? []) {
              if (entry.status === 'active' && !isConfirmationRule(entry.name)) await injectedMemory.facts.change({ op: 'revoke', id: entry.id, revision: entry.revision }, { kind: 'user_said', ref: 'web:clear' })
            }
            const stamp = new Date().toISOString().replace(/[:.]/g, '-')
            const backup = join(dir, `memory-backup-${stamp}`)
            await mkdir(backup, { recursive: true })
            for (const name of ['DREAMS.md']) {
              await rename(join(workspace, name), join(backup, name)).catch(() => {})
            }
            try {
              for (const name of readdirSync(memoryDir)) await rename(join(memoryDir, name), join(backup, `day-${name}`)).catch(() => {})
            } catch {
              // no day files yet
            }
            await ensureWorkspaceAgents()
            await writeFile(join(uiPath, '..', 'cleared.json'), JSON.stringify({ at: new Date().toISOString(), backup })).catch(() => {})
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true }))
        } catch (err) {
          res.writeHead(err?.statusCode || 500, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(String(err?.message ?? err))
        }
        return
      }
      if (req.method === 'POST' && url.pathname === '/whale/debug/event') {
        let body = {}
        try { body = await readJsonBody(req, 64 * 1024) } catch { body = {} }
        const entry = debugBus.push({
          source: body?.source || 'gateway',
          domain: body?.domain || 'gateway',
          event: body?.event || 'event',
          level: body?.level || 'info',
          summary: body?.summary || '',
          data: body?.data,
          at: body?.at,
        })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, seq: entry.seq }))
        return
      }
      if (req.method === 'POST' && url.pathname.startsWith('/whale/approval/')) {
        const approvalId = decodeURIComponent(url.pathname.slice('/whale/approval/'.length))
        let body = {}
        try { body = await readJsonBody(req, 64 * 1024) } catch { body = {} }
        const entry = pendingApprovals.get(approvalId)
        if (entry) {
          entry.resolve(body?.decision ?? 'allowed-once')
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, approvalId, resolved: Boolean(entry) }))
        return
      }
      if (url.pathname === '/whale/cards') {
        if (req.method === 'GET') {
          const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 200)))
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, cards: cardStore.list(limit) }))
          return
        }
        if (req.method === 'POST') {
          let body = {}
          try { body = await readJsonBody(req, 512 * 1024) } catch { body = {} }
          try {
            if (body?.op === 'update' && body?.card_id) {
              const updated = cardStore.update(String(body.card_id), body.patch ?? body)
              if (!updated) {
                res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
                res.end(JSON.stringify({ ok: false, error: `card_not_found: ${body.card_id}` }))
                return
              }
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ ok: true, card: updated }))
              return
            }
            const created = cardStore.upsert(body?.card ?? body)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: true, card: created }))
            return
          } catch (err) {
            res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }))
            return
          }
        }
      }
      if (req.method === 'POST' && url.pathname === '/whale/card-action') {
        let body = {}
        try { body = await readJsonBody(req, 128 * 1024) } catch { body = {} }
        const cardId = String(body?.card_id ?? body?.cardId ?? '').trim()
        if (!cardId) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: false, error: 'missing card_id' }))
          return
        }
        const resolved = cardStore.resolve(cardId, {
          actionId: body?.action_id ?? body?.actionId,
          label: body?.label,
          values: body?.values,
          summary: body?.summary,
        })
        if (!resolved.ok) {
          res.writeHead(resolved.alreadySettled ? 409 : 404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(resolved))
          return
        }
        const card = resolved.card
        const lines = [
          `[Card Action] 用户在卡片「${card.title}」(card_id=${card.card_id}) 上完成了操作：${card.resolved_summary || '已提交'}`,
        ]
        if (body?.values && typeof body.values === 'object' && Object.keys(body.values).length > 0) {
          lines.push(`提交数据：${JSON.stringify(body.values)}`)
        }
        const targetSession = injectedHead?.currentSessionId || room
        void injectInternalEvent(targetSession, lines.join('\n'), 'card_action')
        debugBus.push({
          source: 'client',
          domain: 'gateway',
          event: 'card:action',
          summary: `${card.title} -> ${card.resolved_summary || card.status}`,
          data: { cardId: card.card_id, actionId: body?.action_id ?? body?.actionId, values: body?.values },
        })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, card }))
        return
      }
      if (req.method === 'POST' && url.pathname === '/whale/hyperagent/inbound') {
        let body
        try {
          body = await readJsonBody(req, 1024 * 1024)
        } catch (err) {
          res.writeHead(err?.statusCode === 413 ? 413 : 400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: err?.statusCode === 413 ? 'too-large' : 'invalid-json' }))
          return
        }
        // A northbound event some trigger is registered for runs that trigger instead of arriving as a bare message.
        if (body?.triggerType === 'event' && body.eventType && injectedTriggers?.emit) {
          const runs = await injectedTriggers.emit(body.eventType, body.payload ?? body.text
            ?? (Array.isArray(body.content) ? body.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : undefined))
          if (runs.length) {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: true, accepted: runs.some(({ fired }) => fired), triggers: runs }))
            return
          }
        }
        if (injectedPersistentAgent?.submitInput) {
          const reply = await injectedPersistentAgent.submitInput(body)
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, accepted: true, reply }))
          return
        }
        debugBus.push({
          source: body?.triggerType === 'event' || body?.layer === 'event' ? 'client' : 'gateway',
          domain: body?.channelId === 'pet' || body?.layer === 'event' ? 'pet' : 'gateway',
          event: body?.triggerType === 'event' || body?.layer === 'event' ? 'inbound:event' : 'inbound:message',
          summary: `[${body?.channelId || 'unknown'}] ${String(body?.text || body?.eventType || '(content)').slice(0, 100)}`,
          data: { channelId: body?.channelId, triggerType: body?.triggerType, layer: body?.layer, eventType: body?.eventType },
        })
        // Keep user messages 100% pure: non-user channel events wake the agent via
        // agent.followup(..., source: { kind: 'body_interaction' }) instead of forging a user prompt.
        if (body?.triggerType === 'event' || body?.layer === 'event') {
          const eventText = String(
            body?.text ?? (Array.isArray(body?.content) ? body.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : ''),
          ).trim()
          if (eventText) {
            const targetSession = injectedHead?.currentSessionId || room
            try {
              await ensureSession(targetSession)
              let agent = injectedAgents?.get?.(targetSession)
              if (!agent && typeof ctx.sessionController?.resume === 'function') {
                await ctx.sessionController.resume({ sessionId: targetSession }, new AbortController().signal).catch(() => {})
                agent = injectedAgents?.get?.(targetSession)
              }
              if (agent && typeof agent.followup === 'function') {
                const channelId = String(body?.channelId || 'desktop:pet')
                const wrappedText = eventText.startsWith('<system-reminder')
                  ? eventText
                  : wrapSystemReminder({ kind: 'channel:event', attrs: { channel: channelId }, body: eventText })
                agent.followup(createUserMessage({
                  content: [{ type: 'text', text: wrappedText }],
                  source: { kind: 'channel:event', channelId },
                }))
              }
            } catch {
              // Non-fatal: reflex cue already played on pet surface.
            }
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, accepted: true, eventOnly: true }))
          return
        }
        const text = String(
          body?.text ?? (Array.isArray(body?.content) ? body.content.filter(c => c?.type === 'text').map(c => c.text).join('\n') : ''),
        ).trim()
        const images = talkImageParts(body?.images)
        if (!images.ok) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: 'bad-images' }))
          return
        }
        if (!text && images.parts.length === 0) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: 'empty' }))
          return
        }
        const steering = roomRunning.value === true
        const turnChannel = normalizeChannelId(body?.channelId || '')
        const promptText = body?.replyTo?.excerpt
          ? formatMarkdownQuote(body.replyTo.excerpt, text)
          : text
        try {
          const activeSessionId = await ensureHeadSession()
          const requestId = body?.id ? `gw-${body.id}` : `${activeSessionId}-gw-${Date.now()}`
          injectedHead?.noteInbound?.(requestId, turnChannel)
          await ctx.sessionController.prompt(
            {
              sessionId: activeSessionId,
              requestId,
              mode: steering ? 'steer' : 'queue',
              content: talkContent(promptText, images.parts),
            },
            new AbortController().signal,
          )
        } catch (err) {
          res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }))
          return
        }
        // Confirmation carries the canonical identity (2026-12-05 ruling): after the
        // input lands in the session log, its {sessionId, seq} anchor IS the message's
        // formal identity, and the client swaps its transient echo for it. The anchor
        // is found as the newest user/input event — the prompt above is the only input
        // this process just injected into the head session. If the log cannot be read,
        // the echo stays unconfirmed rather than wearing a fabricated id.
        let confirmedId
        try {
          const tail = (await readSession(activeSessionId).catch(() => undefined))?.events ?? []
          // Exact match first: the logged event carries data.source.rpcId = the prompt
          // requestId, which embeds the gateway envelope id — with two messages in flight,
          // tail-scanning by type alone could bind the wrong anchor to each.
          const wantedRpc = body?.id ? `gw-${body.id}` : ''
          const anchored = wantedRpc
            ? tail.find((ev) => ev?.type === 'user/message' && ev?.data?.source?.rpcId === wantedRpc && Number.isSafeInteger(ev?.seq))
            : undefined
          if (anchored) {
            confirmedId = `uref-${activeSessionId}-${anchored.seq}`
          } else {
            for (let i = tail.length - 1; i >= 0; i -= 1) {
              const ev = tail[i]
              if (ev?.type === 'user/message' && Number.isSafeInteger(ev?.seq)) {
                confirmedId = `uref-${activeSessionId}-${ev.seq}`
                break
              }
            }
          }
        } catch {
          // unconfirmed: client keeps the echo in its transient state
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, accepted: true, steered: steering, ...(confirmedId ? { messageId: confirmedId } : {}) }))
        return
      }
      const workerMatch = /^\/whale\/workers\/([^/]+)\/(send|read)$/.exec(url.pathname)
      if (workerMatch) {
        const workerKey = decodeURIComponent(workerMatch[1])
        const action = workerMatch[2]
        const registry = injectedWorkers
        if (!registry?.store) {
          res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: 'worker-registry-unavailable' }))
          return
        }
        const works = await registry.store.list().catch(() => [])
        const work = works.find(item => item.id === workerKey || item.workerId === workerKey || item.session === workerKey)
        if (!work) {
          res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: 'unknown-worker' }))
          return
        }
        if (action === 'send' && req.method === 'POST') {
          let body
          try {
            body = await readJsonBody(req, 256 * 1024)
          } catch (err) {
            res.writeHead(err?.statusCode === 413 ? 413 : 400, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, error: err?.statusCode === 413 ? 'too-large' : 'invalid-json' }))
            return
          }
          const result = await registry.send({
            work: work.id,
            text: String(body?.text ?? ''),
            requestId: body?.requestId,
            mode: body?.mode || 'steer',
            factsDelta: Array.isArray(body?.factsDelta) ? body.factsDelta : [],
          })
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(result))
          return
        }
        if (action === 'read' && req.method === 'GET') {
          const afterSeqRaw = url.searchParams.get('afterSeq')
          const offsetRaw = url.searchParams.get('offset')
          const afterSeq = afterSeqRaw !== null ? Number(afterSeqRaw) : work.handledSeq
          const offset = offsetRaw !== null ? Number(offsetRaw) : 0
          const result = await registry.readForWork(work, { afterSeq, offset })
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ work, ...result }))
          return
        }
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
    })().catch((error) => {
      // A bare 500 taught us nothing when the host upgraded underneath us; the
      // stack goes to the host log, never into the response.
      const detail = String(error?.stack ?? error).split('\n').slice(0, 6).join(' | ')
      ;(ctx.logger?.warn ?? console.warn).call(ctx.logger ?? console, `[whale-girl] ui request failed: ${detail}`)
      try {
        res.writeHead(500).end()
      } catch {
        // response already gone
      }
    })
  }

  // 孤儿自收割：客户端退出时宿主偶尔漏杀（ppid 变 1 被 launchd 收养），孤儿带着旧版
  // 插件继续活着、每 30s 抢写 ui.json，冒充在役宿主制造"路由 404"幻象。仅当宿主由
  // app 壳拉起（WHALE_REAP_WHEN_ORPHANED=1）时启用；手工 nohup 调试实例不受影响的
  // 原因正是它们不带这个变量。
  if (process.env.WHALE_REAP_WHEN_ORPHANED === '1' && typeof process.ppid === 'number') {
    const reaper = setInterval(() => {
      if (process.ppid <= 1) {
        try { appendFileSync(join(dir, 'route-debug.log'), `${new Date().toISOString()} orphaned (ppid=${process.ppid}); self-reaping\n`) } catch { /* best effort */ }
        process.exit(0)
      }
    }, 10_000)
    reaper.unref?.()
  }

  // The pet needs an addressed page to open; the connection service can sign
  // one for this exact process, so nothing has to be pasted or stored by hand.
  ctx.inject(['webServer', 'connection'], (scoped) => {
    scoped.effect(() => scoped.webServer.register({ kind: 'prefix', path: '/whale', handler: uiServer }), 'whale-girl: memory page')
    const publish = () => {
      let base = ''
      try {
        base = scoped.webServer.getOrigin()
      } catch {
        base = ''
      }
      let url = base
      try {
        url = scoped.connection.authenticatedUrl(base)
      } catch {
        url = base
      }
      void writeFile(uiPath, JSON.stringify({ url, origin: base, secret: uiSecret })).catch(() => {})
    }
    publish()
    const publishTimer = setInterval(publish, 30_000)
    publishTimer.unref?.()
    scoped.effect(() => () => clearInterval(publishTimer))
  })

  // Mount /whale-debug/* on the DSH Web UI server (same origin, loopback-only).
  const debugHandler = createWhaleDebugHandler({
    dir,
    uiSecret,
    debugBus,
    getHead: () => injectedHead,
    getMemoryCqrs: () => injectedMemoryCqrs,
    getRoutines: () => injectedRoutines,
    getGoals: () => injectedGoals,
    getPendingApprovals: () => [...pendingApprovals.values()].map(({ id, tool, summary, createdAt }) => ({ id, tool, summary, createdAt })),
    rotateHead: async (reason = 'debug_manual') => {
      if (!injectedHead?.rotate) throw new Error('HEAD plugin unavailable')
      return await injectedHead.rotate({
        reason,
        createSession: async () => {
          const nextId = newHeadSessionId({ uniqueSuffix: true })
          await ensureSession(nextId)
          return nextId
        },
      })
    },
    triggerApprovalTest: async ({ tool = 'bash', summary = 'Whale Debug Test Approval' } = {}) => {
      const id = `appr_dbg_${randomUUID().slice(0, 8)}`
      const gwFile = join(dir, 'gateway.json')
      if (!existsSync(gwFile)) throw new Error('gateway.json not found')
      const gw = JSON.parse(await readFile(gwFile, 'utf8'))
      const presentRes = await fetch(`${gw.origin}/gateway/approval/present`, {
        method: 'POST',
        headers: { authorization: `Bearer ${gw.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id, tool, summary, reason: 'Triggered from Whale Runtime debug panel' }),
        signal: AbortSignal.timeout(4_000),
      })
      if (!presentRes.ok) throw new Error(`Gateway present failed (${presentRes.status})`)
      const timer = setTimeout(() => {
        pendingApprovals.delete(id)
        debugBus.push({ source: 'host', domain: 'approval', event: 'approval:timeout', level: 'warn', summary: `${id} timed out` })
      }, 5 * 60 * 1000)
      timer.unref?.()
      pendingApprovals.set(id, {
        id,
        tool,
        summary,
        createdAt: new Date().toISOString(),
        timer,
        resolve: (decision) => {
          clearTimeout(timer)
          pendingApprovals.delete(id)
          const outcome = normalizeApprovalOutcome(decision)
          debugBus.push({ source: 'host', domain: 'approval', event: 'approval:resolved', summary: `${id} -> ${outcome}`, data: { id, decision, outcome } })
        },
      })
      debugBus.push({ source: 'host', domain: 'approval', event: 'approval:requested', summary: `[Test] ${id} (${tool}): ${summary}`, data: { id, tool, summary } })
      return { id, tool, summary, presented: true }
    },
    resolveApproval: async (id, decision = 'allowed-once') => {
      const entry = pendingApprovals.get(id)
      if (!entry) throw new Error(`Pending approval ${id} not found`)
      entry.resolve(decision)
      // Best-effort sync resolution back to gateway so pet/web approval cards dismiss cleanly.
      try {
        const gwFile = join(dir, 'gateway.json')
        if (existsSync(gwFile)) {
          const gw = JSON.parse(await readFile(gwFile, 'utf8'))
          await fetch(`${gw.origin}/gateway/approval/${encodeURIComponent(id)}/decision`, {
            method: 'POST',
            headers: { authorization: `Bearer ${gw.secret}`, 'content-type': 'application/json' },
            body: JSON.stringify({ decision }),
            signal: AbortSignal.timeout(3_000),
          }).catch(() => {})
        }
      } catch {
        // Ignore gateway sync errors.
      }
      return { id, decision, resolved: true }
    },
  })
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scoped) => {
      if (typeof scoped.webServer?.register !== 'function') return
      const dispose = scoped.webServer.register({
        kind: 'prefix',
        path: '/whale-debug',
        handler: debugHandler,
      })
      return dispose
    })
  }
  return life
}
