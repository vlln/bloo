// Host inbox persistence (deduped JSONL + watermark) and empty draft-session housekeeping.
// Extracted from `host/life.mjs` with zero behavior change.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { appendJournal, compactJournal, writeRecoveryState } from '../protocol/durable-log.mjs'

/** Remove one session's log folder and its projection cache. */
export async function removeSessionFiles(home, sessionId) {
  try {
    const root = join(home, 'sessions')
    for (const dirName of readdirSync(root)) {
      const target = join(root, dirName, sessionId)
      if (existsSync(target)) await rm(target, { recursive: true, force: true })
    }
  } catch {
    // a missing sessions root only means there is nothing to remove
  }
  await rm(join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`), { force: true }).catch(() => {})
}

/** The durable header of a session log, or null when it cannot be read. */
export async function readSessionHeader(home, sessionId) {
  try {
    const root = join(home, 'sessions')
    for (const dirName of readdirSync(root)) {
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

/** Delete truly empty, untouched non-preset draft sessions left in her workspace. */
export async function cleanupDraftSessions({ ctx, workspace, room, roomPreset }) {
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
      const header = await readSessionHeader(home, item.sessionId)
      if (!header || header.agentPreset === roomPreset) continue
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

/** Dumb-pipe durable inbox: verbatim arrivals, sha256 dedup, watermark + compaction. */
export function createInboxStore({ dir, inboxPath, inboxStatePath }) {
  const inboxHash = (raw) => createHash('sha256').update(String(raw)).digest('hex')
  let inboxCache = null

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
    return entries.slice(0, limit)
  }

  async function pendingInbox(state) {
    return readNewInbox(state.lastSeq, Number.MAX_SAFE_INTEGER)
  }

  async function pruneInbox() {
    const state = await readInboxState()
    const pending = await pendingInbox(state)
    if (pending.length <= 5) return
    const keep = pending.slice(-5)
    await writeInboxState({ ...state, lastSeq: keep[0].seq - 1 })
  }

  return { readInboxState, writeInboxState, appendInbox, readNewInbox, pendingInbox, pruneInbox }
}
