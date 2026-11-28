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
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash } from 'node:crypto'
import { zstdDecompressSync } from 'node:zlib'
import z from '@deepseek-ai/schemastery'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { memoryPageHtml } from './lib/memory-page.mjs'
import { connectTarget, loadTargets, pairUrl, unpairTarget, sanitizeTarget } from './lib/remote.mjs'
import { workStoreFor, startWorkPolling } from './lib/work.mjs'
import { createLocalDshWorkerRuntime } from './plugins/worker/local-runtime.mjs'
import { createDebugEventBus } from './lib/debug-bus.mjs'
import { createWhaleDebugHandler } from './lib/debug-http.mjs'
import { handleWorkHttp } from './lib/work-http.mjs'
import { createDoingNow } from './lib/doing-now.mjs'
import { isConfirmationRule } from './protocol/memory.mjs'
import { bindConfirmationHistory } from './protocol/confirmation.mjs'
import { startPromiseWakes } from './lib/promise-wake.mjs'
import { appendJournal, compactJournal, appendRotatingLog, writeRecoveryState } from './protocol/durable-log.mjs'
import { parseQuoteReplies } from './protocol/quote-reply.mjs'
import { runReplies } from './protocol/run-replies.mjs'
import { resolveWorkerTarget } from './lib/worker-tools.mjs'
import { connectionsPageHtml } from './lib/connections-page.mjs'
import { HER_NAME, isQuiet, mutedToday as mutedTodayInDir } from './plugins/persona-whale/index.mjs'
import {
  dayKey,
  timeKey,
  parseEntry,
  formatEntry,
  entryLines,
  renderBootstrap,
  seedWorkspace,
  stripProtocol as stripWorkspaceProtocol,
  refreshRules as refreshWorkspaceRules,
  appendMemory as appendWorkspaceMemory,
  migrateNotes as migrateWorkspaceNotes,
  notesChange as diffWorkspaceNotes,
  dreamWorkspace,
} from './plugins/memory-workspace/index.mjs'

const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url))

export function isSilentOutput(text) {
  const clean = String(text ?? '').replace(/[\s\u200b-\u200d\ufeff]/g, '')
  if (!clean) return true
  const parts = clean.match(/（[^（）]*）|\([^()]*\)|\*[^*]*\*/g)
  return !!parts && parts.join('') === clean && parts.every((part) =>
    /^(?:无事|沉默|无回复|不回复|无输出|保持安静|安静|不说话|不做声|silent|silence|noreply|noresponse)[。.!！]?$/i.test(part.slice(1, -1)))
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

/** The last stretch of actual conversation in her room. */
function roomConversation(events, limit = 30) {
  const lines = []
  for (const event of events ?? []) {
    if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
    const text = messageText(event)
    if (!text || isInternal(text)) continue
    lines.push(`${event.type === 'user/message' ? '用户' : '鲸鱼娘'}：${text.slice(0, 400)}`)
  }
  return lines.slice(-limit).join('\n')
}

/** Same, but only lines whose event time falls on one local day. */
function roomConversationOn(events, day) {
  const lines = []
  for (const event of events ?? []) {
    if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
    const text = messageText(event)
    if (!text || isInternal(text)) continue
    if (dayKey(new Date(event.time ?? 0)) !== day) continue
    lines.push(`${event.type === 'user/message' ? '用户' : '鲸鱼娘'}：${text.slice(0, 400)}`)
  }
  return lines.slice(-80).join('\n')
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
async function ownWorkspaceId(ctx, path) {
  try {
    const entity = await ctx.workspaceRegistry.create(path, '鲸鱼娘')
    return entity?.id ?? ''
  } catch {
    return ''
  }
}

export async function readOwnerOutbox(path, after = 0) {
  if (!Number.isSafeInteger(after) || after < 0) throw new TypeError('Invalid outbox cursor')
  let raw
  try { raw = await readFile(path, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return { after, entries: [] }
    throw error
  }
  const lines = raw.split('\n')
  lines.pop()
  const entries = lines.filter(Boolean).map((line) => JSON.parse(line))
    .filter((entry) => entry.kind === 'say' && entry.audience === 'owner' && Number.isSafeInteger(entry.seq)
      && entry.seq > after && typeof entry.id === 'string' && typeof entry.text === 'string' && entry.text.trim())
    .slice(0, 200).map(({ id, seq, text, at }) => ({ id, seq, text, at }))
  return { after: entries.at(-1)?.seq ?? after, entries }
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
  if (c.enabled === false) return { workStore: workStoreFor(dataHome(c)) }

  // 内容层：她的家。默认在 ~/WhaleGirl/home（应用层 DSH_HOME 只放 profile/插件），
  // 没设 WHALE_HOME 的老安装继续用 <DSH_HOME>/whale-girl。
  const dir = dataHome(c)
  const workStore = workStoreFor(dir)
  const debugBus = createDebugEventBus({ maxEvents: 500 })
  const life = { workStore, debugBus }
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
  const interval = Math.max(1, c.intervalMinutes) * 60_000
  const jitter = Math.max(0, c.jitterMinutes) * 60_000

  const memoryFile = (day) => join(memoryDir, `${day}.md`)

  const stripProtocol = () => stripWorkspaceProtocol(workspace)

  const refreshRules = () => refreshWorkspaceRules(workspace, PACKAGE_ROOT)

  /**
   * 合并出厂层和她家：IDENTITY.md / SOUL.md 按 hash 三分支（docs/history/DESIGN-FILES.md §5）。
   * 第一次跑只记基线——他现在这两份是手工部署的，一键覆盖等于把他写的东西删了。
   */
  // 宿主的 logger 在多数启动方式下不进终端，所以同一份内容也写到 <data>/pack.log
  function sayPack(line) {
    ctx.logger?.info?.(`[whale-girl] pack: ${line}`)
    appendRotatingLog(packLogPath, `[${new Date().toISOString()}] ${line}\n`).catch(() => {})
  }

  async function recordPack(result) {
    const say = sayPack
    say(`${result.mode} ${result.pack.character}/${result.pack.voice}/${result.pack.motion}/${result.pack.seeds}`)
    if (result.mode === 'baseline') say('首次运行，只记基线，没有改任何文件')
    else say(`这次动了：${[...result.seeded, ...result.updated, ...result.kept].join(' ') || '（没有）'}`)
    for (const name of result.seeded) {
      say(`补上缺的 ${name}`)
      await appendMemory(dayKey(new Date()), `- 补上了缺的 ${name}`)
    }
    for (const name of result.updated) {
      say(`换成新版 ${name}（旧版存为 ${name}.bak-${result.stamp}）`)
      await appendMemory(dayKey(new Date()), `- 换上了新的说法：${name}（旧版存为 ${name}.bak-${result.stamp}）`)
    }
    for (const name of result.kept) {
      say(`有新版但没换 ${name}（新版存为 ${name}.new）`)
      await appendMemory(dayKey(new Date()), `- 有新的说法，我没换：${name}（新版存为 ${name}.new）`)
    }
  }

  const ready = (async () => {
    await mkdir(workspace, { recursive: true })
    await mkdir(memoryDir, { recursive: true })
    await refreshRules()
    await stripProtocol()
  })()

  /** Append one line to the day's memory file, keeping it bounded. */
  const appendMemory = (day, line) => appendWorkspaceMemory(workspace, day, line)

  /** One direct model call (not a room turn): the dreaming merge. */
  async function askModel(promptText, system, maxTokens) {
    const selection = ctx.agentDefaultModel.currentSelection()
    const signal = AbortSignal.timeout(90_000)
    const call = await ctx.llm.prepareCall({ provider: selection.provider, model: selection.model, maxTokens }, signal)
    const assembler = new BlockAssembler()
    const messages = [createUserMessage({ content: [{ type: 'text', text: promptText }], source: { kind: 'whale-girl' } })]
    for await (const chunk of call.stream({
      ...call.config,
      messages,
      system,
      sessionId: room,
      purpose: 'whale-girl-dream',
      signal,
    })) {
      assembler.push(chunk)
    }
    const text = assembler.blocks()
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim()
    if (!text) throw new Error('empty dream response')
    return text
  }

  /** Merge one day into USER.md / MEMORY.md and leave a note in DREAMS.md. */
  async function dream(day) {
    const raw = await readFile(memoryFile(day), 'utf8').catch(() => '')
    if (!raw.trim() || !raw.includes('她说')) return
    const events = (await readSession(room).catch(() => undefined))?.events ?? []
    const conversation = roomConversationOn(events, day)
    await dreamWorkspace({
      workspace,
      memory: ctx.memory,
      day,
      conversation,
      askModel,
      requireSaid: true,
    })
  }

  let lastDreamDay = ''
  async function maybeDream(now) {
    const today = dayKey(now)
    if (lastDreamDay === today) return
    lastDreamDay = today
    const yesterday = dayKey(new Date(now.getTime() - 86400000))
    try {
      await dream(yesterday)
    } catch (err) {
      await appendMemory(yesterday, `- 记忆合并失败：${String(err?.message ?? err)}`)
    }
  }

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

  let lastInboundChannel = 'web'

  async function appendOutbox(text, session, source, id, replyTo) {
    while (!outboxReady) await new Promise((resolve) => setTimeout(resolve, 50))
    const envelope = {
      id: id ?? `ut_${randomUUID()}`,
      seq: (outboxSeq += 1),
      at: new Date().toISOString(),
      session: session ?? room,
      kind: 'say',
      text,
      source: source || '',
      sourceChannel: lastInboundChannel || 'web',
      audience: 'owner',
      refs: [],
      ...(replyTo ? { replyTo } : {}),
    }
    try {
      await appendJournal(outboxPath, envelope)
    } catch {
      await mkdir(dir, { recursive: true }).catch(() => {})
      await appendJournal(outboxPath, envelope)
    }
    return envelope
  }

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

  /** A session of hers on her own workspace: created on first use, reused afterwards. */
  async function ensureSession(sessionId) {
    if (!sessionId) {
      await appendMemory(dayKey(new Date()), '- 拒绝创建一个没有名字的会话')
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
      await ctx.sessionController?.rename?.({ sessionId: nextSessionId, title: `🐋 ${HER_NAME}` })
    } catch {}
  }

  async function ensureHeadSession() {
    if (injectedHead?.ensureReady) {
      const res = await injectedHead.ensureReady({
        createSession: async () => {
          const nextId = `whale-head-${Date.now().toString(36)}`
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
  const localWorkers = createLocalDshWorkerRuntime({
    ctx,
    defaultCwd: workspace,
    getWorkspaceId: () => ownWorkspaceId(ctx, workspace),
  })
  life.localWorkers = localWorkers
  if (typeof ctx.provide === 'function') ctx.provide('localWorkers', localWorkers)

  // A turn is over when its agent goes idle. Waiters arm on `running` so a
  // stale idle event from before the prompt cannot end the wait early.
  const turnWaiters = new Map()
  const roomRunning = { value: false }
  // What the page shows under her name: the room's turn and the tool call it is waiting on.
  const doingNow = createDoingNow({ room })
  ctx.on('session/event', (session, event) => {
    const sid = session?.header?.id
    doingNow.event(sid, event)
    localWorkers.onSessionEvent(session, event)
    if (sid && typeof event?.type === 'string') {
      const t = event.type
      const isHead = sid === (injectedHead?.currentSessionId || room)
      const domain = isHead ? 'head' : (sid.startsWith('wrk_') || sid.includes('worker') ? 'worker' : 'head')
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
  async function injectInternalEvent(targetSession, eventText, sourceKind = 'system_event', { proactive = false } = {}) {
    if (!targetSession || !eventText) return false
    if (proactive) lastInboundChannel = null
    await ensureSession(targetSession)
    let agent = injectedAgents?.get?.(targetSession)
    if (!agent && typeof ctx.sessionController?.resume === 'function') {
      await ctx.sessionController.resume({ sessionId: targetSession }, new AbortController().signal).catch(() => {})
      agent = injectedAgents?.get?.(targetSession)
    }
    if (agent && typeof agent.followup === 'function') {
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: eventText }],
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
        { proactive: true },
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
      const injected = await injectInternalEvent(targetSession, text, 'system_wake', { proactive: true })
      if (!injected) {
        // Fallback only for headless unit tests without ctx.agents.
        await ctx.sessionController.prompt(
          {
            sessionId: targetSession,
            requestId: `${targetSession}-wake-${Date.now()}`,
            mode: 'queue',
            content: [{ type: 'text', text }],
          },
          new AbortController().signal,
        )
      }
      const why = await turn.promise
      if (why === 'timeout') {
        await appendMemory(dayKey(new Date()), `- ${timeKey(new Date())} 这一轮超过 180 秒，放弃`)
        try {
          ctx.sessionController.cancel({ sessionId: room })
        } catch (err) {
          await appendMemory(dayKey(new Date()), `- 停止失败：${String(err?.message ?? err)}`)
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
      if (removed) await appendMemory(dayKey(new Date()), `- 删掉 ${removed} 个空白对话`)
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

  /** What changed in her notes since the last check (first run: the whole file). */
  const notesChange = () => diffWorkspaceNotes(workspace, notesSeenPath)

  /**
   * After a long downtime the queue can hold more than one wake is worth.
   * Keep the newest five and say so; the rest are gone on purpose, not by
   * accident, and the journal records the count.
   */
  async function pruneInbox() {
    const state = await readInboxState()
    const pending = await pendingInbox(state)
    if (pending.length <= 5) return
    const keep = pending.slice(-5)
    const dropped = pending.length - keep.length
    await writeInboxState({ ...state, lastSeq: keep[0].seq - 1 })
    await appendMemory(dayKey(new Date()), `- 积压 ${pending.length} 条，只留最近 ${keep.length} 条（丢 ${dropped} 条）`)
  }

  /** Her notes always exist, even on a workspace seeded by an older install. */
  const migrateNotes = () => migrateWorkspaceNotes(workspace)

  // First meeting: on a fresh workspace she says the first word herself.
  const firstMeet = async () => {
    try {
      const raw = await readFile(userPath, 'utf8').catch(() => '')
      if (entryLines(raw).length) return
      try {
        await readFile(firstMeetPath, 'utf8')
        return
      } catch {
        // never greeted yet
      }
      lastCheck = { commitment: '', headline: '' }
      const today = dayKey(new Date())
      const text = [
        '（这是你自己的一次检查，不是用户在说话。）',
        '用户刚把你装好，USER.md 还是空的，他还没跟你说过话，房间也还是空的。',
        '',
        '先说一句：你是谁、你能帮他做什么、从哪儿开始。',
        '一到两句话；不列点、不反问、不要问他想做什么；像熟人第一次见面的第一句。',
      ].join('\n')
      const words = await askModel(text, renderBootstrap(workspace), 400)
      await say({ time: Date.now() }, words, room)
      await writeFile(firstMeetPath, JSON.stringify({ at: new Date().toISOString(), day: today })).catch(() => {})
      await appendMemory(today, `- ${timeKey(new Date())} 第一次见面，我先开口`)
    } catch (err) {
      await appendMemory(dayKey(new Date()), `- 第一次见面没开口：${String(err?.message ?? err)}`)
    }
  }

  let waking = false
  let skippedWakes = 0

  async function wake({ via = 'clock' } = {}) {
    await ready.catch(() => {})
    if (waking) return
    waking = true
    const now = new Date()
    const day = dayKey(now)
    const time = timeKey(now)
    try {
      if (isQuiet(now, c.quietFrom, c.quietTo)) {
        await appendMemory(day, `- ${time} 通知窗口外，不醒（${via}）`)
        await maybeDream(now)
        return
      }
      // The user is talking in the room: that turn owns it, and a check never
      // interrupts a conversation. The entries wait for the next tick.
      if (roomRunning.value) {
        await appendMemory(day, `- ${time} 她在房间里说话，这次不醒（${via}）`)
        return
      }
      const state = await readInboxState()
      const entries = await readNewInbox(state.lastSeq)
      if (!entries.length) {
        // the only silence this code owns: nothing arrived, so no model call
        skippedWakes += 1
        await appendMemory(day, `- ${time} 收件箱空，没调用模型（跳过 ${skippedWakes} 次）`)
        await maybeDream(now)
        return
      }

      dayState.woke += 1
      dayState.lastWake = now.toISOString()
      void writeState()
      void auditSessions()

      const material = entries.map((entry) => `#${entry.seq} ${entry.at} [${entry.via}]\n${entry.raw}`).join('\n\n')
      const notes = await notesChange()
      lastCheck = { commitment: '', headline: '' }
      const text = [
        `${WAKE_MARK}以下不是你发的，是收件箱。这是你自己的一次检查，不是用户在说话。`,
        `时间：${now.toLocaleString()}`,
        '',
        '上次之后新到的（原样，最多 5 条）：',
        material,
        '',
        '任务状态（使用 Task 核对）：',
        notes,
        '',
        '你自己决定：有新结果才说；需要执行或查外面的事就交给 Worker，没有值得说的就保持安静。',
        '说话最多两句、总共不超过 100 个字；不列点、不反问、不主动给方案。',
      ].join('\n')
      await appendMemory(day, `- ${time} 定时检查（${via}），看到 ${entries.length} 条新东西`)

      await maybeDream(now)
      if (await mutedToday()) return

      // The turn itself: her words reach the outbox through the same flush the
      // room uses, so nothing is said twice and nothing is said differently.
      try {
        await wakeTurn(text)
      } catch (err) {
        await appendMemory(day, `- ${time} 检查失败：${String(err?.message ?? err)}`)
        return
      }
      // Only the batch that actually reached her moves the watermark; anything
      // that arrived meanwhile stays queued for the next check.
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
    const at = new Date(event.time ?? Date.now())
    const day = dayKey(at)
    const time = timeKey(at)
    if (
      injectedHead?.silenceTracker?.consume(sessionId)
      || injectedHead?.silenceTracker?.consume('default')
      || isSilentOutput(text)
    ) {
      await appendMemory(day, `- ${time} （无事）`)
      return
    }
    const segments = parseQuoteReplies(text)
    const cleanText = segments.map((s) => s.text).join('\n') || text
    await appendMemory(day, `- ${time} 她说：${cleanText}`)
    dayState.said += 1
    void writeState()
    if (await mutedToday()) return
    const source = lastCheck.commitment
      ? `你让我盯的${lastCheck.commitment}`
      : lastCheck.headline
        ? lastCheck.headline
        : ''
    const id = createHash('sha256').update(`${sessionId}\u0000${event.data?.message?.id ?? event.seq}`).digest('hex')
    if (segments.length <= 1) {
      return appendOutbox(segments[0]?.text ?? cleanText, sessionId, source, `ut_${id}`, segments[0]?.replyTo)
    }
    let last = null
    for (let i = 0; i < segments.length; i += 1) {
      last = await appendOutbox(segments[i].text, sessionId, source, `ut_${id}_${i}`, segments[i].replyTo)
    }
    return last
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
    if (id === room) roomRunning.value = payload.status === 'running'
    doingNow.status(id, payload.status)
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
  let injectedAgents = null
  let injectedExtensions = null
  let injectedPersistentAgent = null
  let injectedTriggers = null
  let injectedUsages = null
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
      const injected = await injectInternalEvent(targetSession, text, 'promise_wake', { proactive: true })
      if (injected) return true
      const receipt = await ctx.sessionController.prompt({
        sessionId: targetSession, requestId: id, mode: 'queue', content: [{ type: 'text', text }],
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
      return () => { injectedRoutines = null }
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
        tasks: injectedTasks, workers: injectedWorkers, extensions: null, memory: injectedMemory, memoryCqrs: injectedMemoryCqrs, goals: injectedGoals, doing: doingNow, usages: null, readBody: readJsonBody,
      })) return
      if (req.method === 'GET' && url.pathname === '/whale/presence') {
        // What the room is doing right now, for the gateway's presence fan-out.
        const works = await (injectedWorkers?.store?.list() ?? Promise.resolve([])).catch(() => [])
        const items = await (injectedTasks?.list() ?? Promise.resolve([])).catch(() => [])
        const doing = doingNow.snapshot({ tasks: items ?? [], works: works ?? [] })
        const running = roomRunning.value
        const busy = running || ['tool', 'thinking', 'working'].includes(doing.state)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, busy, running, activity: doing.state, doing }))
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
      if (req.method === 'GET' && url.pathname === '/whale/connections') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
        res.end(connectionsPageHtml)
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/connections/data') {
        const targets = (await loadTargets()).map(sanitizeTarget)
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ targets }))
        return
      }
      if (req.method === 'POST' && url.pathname === '/whale/connections/action') {
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 16384) { res.writeHead(413).end(); return }
          chunks.push(chunk)
        }
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          let target
          if (body.action === 'pair') target = sanitizeTarget((await pairUrl(body.url)).target)
          else if (body.action === 'remove') await unpairTarget(body.target)
          else if (body.action === 'probe') {
            const found = (await loadTargets()).find(t => t.origin === body.target)
            if (!found) throw new Error('Unknown target')
            const remote = await connectTarget(found, undefined, { force: true })
            target = { ...sanitizeTarget(found), ...remote.status, cookie: undefined }
            // Never expose arbitrary remote fields, errors or credentials.
            target = { ...sanitizeTarget(found), auth: target.auth, connected: target.connected }
          } else throw new Error('Unknown action')
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, target }))
        } catch {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'connection-action-failed' }))
        }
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
      if (req.method === 'GET' && url.pathname === '/whale/remote') {
        const targets = await loadTargets(join(dir, '..'))
        const results = []
        for (const target of targets) {
          try {
            const remote = await connectTarget(target, undefined, { force: true })
            // the cookie never leaves this process except as a request header
            results.push({ ...remote.status, label: remote.label, origin: remote.origin, pairedAt: remote.pairedAt, expiresAt: remote.expiresAt })
          } catch (err) {
            results.push({ label: target.label, origin: target.origin, pairedAt: target.pairedAt, expiresAt: target.expiresAt, auth: 'error', connected: false, error: String(err?.message ?? err), ops: {} })
          }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ targets: results }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/whale/talk/recent') {
        // Single source of truth: project pure user/assistant messages from the HEAD session chain.
        const chainIds = injectedHead?.snapshot
          ? [...new Set((injectedHead.snapshot().chain || []).slice(0, 5).map((e) => e.sessionId).filter(Boolean))].reverse()
          : []
        const sessionIds = chainIds.length ? chainIds : [injectedHead?.currentSessionId || room].filter(Boolean)
        const events = []
        for (const sid of sessionIds) {
          const evs = (await readSession(sid).catch(() => undefined))?.events ?? []
          events.push(...evs)
        }
        const messages = []
        // Proactive means: this turn carried no words the user typed. A turn
        // can start from a background-job notice, a settled subagent, or her own
        // check material; none of those is him speaking. Injected context that
        // arrives alongside his line is not speech either.
        let turnHasUser = false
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
        for (const event of events) {
          if (event?.type === 'turn/start') {
            turnHasUser = false
            continue
          }
          if (event?.type === 'user/message') {
            const raw = messageText(event)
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
            messages.push({
              id: String(event?.data?.message?.id ?? `seq-${event?.seq ?? messages.length}`),
              role: 'user',
              text: said,
              at: new Date(Number(event?.time) || Date.now()).toISOString(),
              proactive: false,
              images,
            })
            continue
          }
          if (event?.type !== 'assistant/message') continue
          if (run.dropped.has(event.seq) || run.waiting.has(event.seq)) continue
          const text = cleanTalkText(messageText(event))
          if (!text) continue
          if (/^[（(]\s*无事\s*[）)]$/.test(text.trim())) continue
          messages.push({
            id: String(event?.data?.message?.id ?? `seq-${event?.seq ?? messages.length}`),
            role: 'her',
            text,
            at: new Date(Number(event?.time) || Date.now()).toISOString(),
            proactive: !turnHasUser,
            images: messageImages(event),
          })
        }
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)))
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({
          messages: messages.slice(-limit),
          running: roomRunning.value,
          hasMore: messages.length > 20,
          pendingQuestion,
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
        if (typeof body?.channelId === 'string' && body.channelId.trim()) {
          lastInboundChannel = body.channelId.trim()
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
                agent.followup(createUserMessage({
                  content: [{ type: 'text', text: eventText }],
                  source: { kind: 'body_interaction' },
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
            await seedWorkspace(workspace)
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
        if (typeof body?.channelId === 'string' && body.channelId.trim()) {
          lastInboundChannel = body.channelId.trim()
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
                agent.followup(createUserMessage({
                  content: [{ type: 'text', text: eventText }],
                  source: { kind: 'body_interaction' },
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
        try {
          const activeSessionId = await ensureHeadSession()
          await ctx.sessionController.prompt(
            {
              sessionId: activeSessionId,
              requestId: body?.id ? `gw-${body.id}` : `${activeSessionId}-gw-${Date.now()}`,
              mode: steering ? 'steer' : 'queue',
              content: talkContent(text, images.parts),
            },
            new AbortController().signal,
          )
        } catch (err) {
          res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, accepted: true, steered: steering }))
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

  let pendingNotice = ''
  let noticeAt = 0
  const workerPoller = startWorkPolling({
    store: workStore,
    intervalMs: Math.max(2, c.workerPollSeconds || 10) * 1000,
    resolveRegistry: () => injectedWorkers,
    beforePoll: async () => {
      await injectedWorkers?.recoverDispatches?.()
      await injectedWorkers?.flushWorkReplies?.()
      void injectedWorkers?.flushDeliveryGate?.().catch(() =>
        ctx.logger?.warn?.('[whale-girl] delivery gate failed; candidate retained for retry'))
      await injectedWorkers?.flushMemory?.()
    },
    resolveRemote: async target => (await resolveWorkerTarget(target)).remote,
    notify: async pending => {
      const key = pending.map(item => `${item.id}:${item.pending.map(t => t.endSeq).join(',')}:${item.stall?.startSeq ?? ''}`).join('|')
      // A pending notice is not an acknowledgement. Remind after a bounded delay if unhandled.
      if (key === pendingNotice && Date.now() - noticeAt < 120_000) return
      await ready
      const targetSession = injectedHead?.currentSessionId || room
      const summaryText = await workStore.context({ tasks: injectedTasks })
      if (typeof ctx.emit === 'function') {
        ctx.emit('worker/completed', {
          workerId: key,
          status: 'done',
          summary: summaryText.slice(0, 600),
          completedAt: new Date().toISOString(),
        })
      } else {
        const text = `${WAKE_MARK}后台 Worker 状态有新变化（非用户发言）。如需查看详情请调 worker_list；用户交代的结果请简明汇报，无需打扰则调用 no_reply() 静默结束。\n${summaryText}`
        const injected = await injectInternalEvent(targetSession, text, 'worker_done', { proactive: true })
        if (!injected) {
          await ctx.sessionController.prompt({ sessionId: targetSession, requestId: `whale-work-${randomUUID()}`, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
        }
      }
      pendingNotice = key
      noticeAt = Date.now()
    },
    onError: () => ctx.logger?.warn?.('[whale-girl] worker polling failed; work index retained'),
  })
  ctx.effect(() => () => workerPoller.stop())
  life.workerPoller = workerPoller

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
        createSession: async (nextId) => {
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
