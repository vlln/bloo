// Her own changes to her persona files. A change she makes takes effect at once if it passes the
// cheap checks (not empty, within the prompt budget, no secret); it is recorded here with the text it
// replaced, so he is told about it and can undo it in one click. A change that fails a check is put back.
// What he writes from the files tab is his and is only recorded as the text in effect.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const PERSONA_FILES = Object.freeze(['IDENTITY.md', 'SOUL.md'])
// `pending` / `blocked` only exist in records written while a replay was a condition; they are settled at start.
export const PERSONA_CHANGE_STATES = Object.freeze(['pending', 'blocked', 'accepted', 'rejected', 'superseded', 'reverted'])
const WAITING = ['pending', 'blocked']
const HISTORY = 40

const sha = (text) => createHash('sha256').update(text).digest('hex')
const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const fail = (status, message) => Object.assign(new Error(message), { status, statusCode: status })

/** Lines the candidate adds and drops against what is in effect, for the page and her notice. */
export function personaDiff(before, after, limit = 12) {
  const lines = (text) => String(text ?? '').split('\n').map((line) => line.trimEnd()).filter((line) => line.trim())
  const old = lines(before)
  const next = lines(after)
  const added = next.filter((line) => !old.includes(line))
  const removed = old.filter((line) => !next.includes(line))
  const cut = (rows) => rows.slice(0, limit).map((line) => clip(line, 200))
  return { added: cut(added), removed: cut(removed), addedCount: added.length, removedCount: removed.length }
}

export class PersonaChangeStore {
  /** `check(file, content)` returns why the text may not take effect (`empty`, `too-long`, `secret`), or nothing. */
  constructor({ dir, home, workspace, now = () => new Date(), check = () => null }) {
    this.dir = dir ?? join(home, 'persona')
    this.workspace = workspace
    this.now = now
    this.check = (file, content) => (String(content ?? '').trim() ? check(file, content) : 'empty') || null
    this.listeners = new Set()
    this.queue = Promise.resolve()
  }

  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  #serial(task) {
    const run = this.queue.then(task)
    this.queue = run.catch(() => {})
    return run
  }

  async #load() {
    try {
      const state = JSON.parse(await readFile(join(this.dir, 'index.json'), 'utf8'))
      return { next: 1, accepted: {}, changes: [], ...state }
    } catch {
      return { next: 1, accepted: {}, changes: [] }
    }
  }

  async #save(state) {
    await mkdir(join(this.dir, 'changes'), { recursive: true })
    const live = state.changes.filter((change) => WAITING.includes(change.state))
    const settled = state.changes.filter((change) => !WAITING.includes(change.state)).slice(-HISTORY)
    state.changes = [...settled, ...live].sort((a, b) => a.id - b.id)
    const path = join(this.dir, 'index.json')
    await writeFile(`${path}.tmp`, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  }

  #emit() {
    for (const listener of this.listeners) { try { listener() } catch {} }
  }

  async #disk(file) {
    return readFile(join(this.workspace, file), 'utf8').catch(() => '')
  }

  async #put(file, content) {
    const path = join(this.workspace, file)
    await writeFile(`${path}.tmp`, content)
    await rename(`${path}.tmp`, path)
    await mkdir(join(this.dir, 'accepted'), { recursive: true })
    await writeFile(join(this.dir, 'accepted', file), content)
  }

  #view(change) {
    const { content: _content, sha: _sha, base: _base, ...rest } = change
    return rest
  }

  /** Her changes, newest first, without the full text. */
  async list() {
    const state = await this.#load()
    // `undoable`: the file still stands on this change, so his one click puts back exactly what it replaced.
    return state.changes.map((change) => ({ ...this.#view(change),
      ...(change.state === 'accepted' && change.previous && state.accepted[change.file]?.change === change.id && { undoable: true }) })).reverse()
  }

  async get(id) {
    const state = await this.#load()
    const change = state.changes.find((item) => item.id === Number(id))
    if (!change) return null
    const content = await readFile(join(this.dir, 'changes', `${change.id}.md`), 'utf8').catch(() => '')
    return { ...change, content }
  }

  /**
   * Records what is on disk as in effect: the first start, a factory update, or his own edit.
   * A change of hers an earlier release left waiting was written against the old text, so it is dropped.
   */
  accept(file, { by = 'user', content: written } = {}) {
    return this.#serial(async () => {
      if (!PERSONA_FILES.includes(file)) throw fail(404, 'Unknown file')
      const state = await this.#load()
      // Written here, inside the queue, so a check between the write and the record cannot mistake his edit for hers.
      if (typeof written === 'string') await this.#put(file, written)
      const content = await this.#disk(file)
      const at = this.now().toISOString()
      state.accepted[file] = { sha: sha(content), at, by }
      await mkdir(join(this.dir, 'accepted'), { recursive: true })
      await writeFile(join(this.dir, 'accepted', file), content)
      const dropped = state.changes.filter((change) => change.file === file && WAITING.includes(change.state))
      for (const change of dropped) Object.assign(change, { state: 'superseded', settledAt: at, report: { reason: by === 'user' ? 'owner-edit' : 'file-replaced' } })
      await this.#save(state)
      if (dropped.length) this.#emit()
      return dropped.map((change) => this.#view(change))
    })
  }

  /** Before her first activity in a process: whatever differs from the record becomes the baseline (first run, pack update, offline edit). */
  async adopt() {
    await this.#release()
    const state = await this.#load()
    for (const file of PERSONA_FILES) {
      if (state.accepted[file]?.sha !== sha(await this.#disk(file))) await this.accept(file, { by: 'start' })
    }
  }

  /**
   * A change an earlier release left waiting for its replay takes effect now if it passes the checks
   * and the file has not moved since; otherwise it is dropped.
   */
  #release() {
    return this.#serial(async () => {
      const state = await this.#load()
      const held = state.changes.filter((change) => WAITING.includes(change.state))
      if (!held.length) return
      const at = this.now().toISOString()
      for (const change of held) {
        const current = await this.#accepted(state, change.file)
        const content = await readFile(join(this.dir, 'changes', `${change.id}.md`), 'utf8').catch(() => '')
        const refused = this.check(change.file, content)
        const moved = sha(current) !== change.base || sha(await this.#disk(change.file)) !== change.base
        if (moved || refused || held.some((other) => other.file === change.file && other.id > change.id)) {
          Object.assign(change, { state: moved || !refused ? 'superseded' : 'rejected', settledAt: at, report: { reason: moved ? 'file-replaced' : refused || 'newer-change' } })
          continue
        }
        change.previous = `${change.id}.before.md`
        await writeFile(join(this.dir, 'changes', change.previous), current)
        await this.#put(change.file, content)
        state.accepted[change.file] = { sha: sha(content), at, by: 'her', change: change.id }
        Object.assign(change, { state: 'accepted', settledAt: at, notice: 'due' })
        delete change.report
      }
      await this.#save(state)
      this.#emit()
    })
  }

  async #accepted(state, file) {
    const kept = await readFile(join(this.dir, 'accepted', file), 'utf8').catch(() => null)
    return kept !== null && state.accepted[file]?.sha === sha(kept) ? kept : this.#disk(file)
  }

  /**
   * Compares the files with what is in effect. A file that changed since (her write or edit, a Worker,
   * a shell command, a patch) is her change: it stays if it passes the checks, and is put back if not.
   * Either way it is recorded, with the text it replaced, so he hears about it and can undo it.
   */
  verify({ ref, origin = 'direct', reason } = {}) {
    return this.#serial(async () => {
      const state = await this.#load()
      const found = []
      let seeded = false
      for (const file of PERSONA_FILES) {
        const disk = await this.#disk(file)
        const record = state.accepted[file]
        // No baseline yet (adopt() runs before her first activity): nothing to compare with, so nothing is judged.
        if (!record || record.sha === sha(disk)) continue
        const kept = await readFile(join(this.dir, 'accepted', file), 'utf8').catch(() => null)
        if (kept === null || sha(kept) !== record.sha) continue
        const at = this.now().toISOString()
        // The host looked before the file was seeded: the first text it gets is the baseline, not a change of hers.
        if (!kept.trim()) {
          await writeFile(join(this.dir, 'accepted', file), disk)
          state.accepted[file] = { sha: sha(disk), at, by: 'start' }
          seeded = true
          continue
        }
        const refused = this.check(file, disk)
        // Several edits before he has heard about the first are one change: one notice, and one undo back to before all of them.
        const open = !refused && record.change && state.changes.find((item) => item.id === record.change && item.state === 'accepted' && item.notice === 'due' && item.previous)
        if (open) {
          const before = await readFile(join(this.dir, 'changes', open.previous), 'utf8')
          await writeFile(join(this.dir, 'accepted', file), disk)
          if (sha(before) === sha(disk)) {
            // She put it back herself: nothing changed in the end, so there is nothing to tell him or undo.
            Object.assign(open, { state: 'superseded', settledAt: at, notice: 'dropped', report: { reason: 'newer-change' } })
            state.accepted[file] = { sha: sha(disk), at, by: 'her' }
          } else {
            await writeFile(join(this.dir, 'changes', `${open.id}.md`), disk.slice(0, 200_000))
            Object.assign(open, { sha: sha(disk), settledAt: at, diff: personaDiff(before, disk) })
            state.accepted[file] = { sha: sha(disk), at, by: 'her', change: open.id }
          }
          found.push(this.#view(open))
          continue
        }
        const change = { id: state.next++, file, state: refused ? 'rejected' : 'accepted', origin, reason: clip(reason, 300), ref: clip(ref, 120),
          base: sha(kept), sha: sha(disk), createdAt: at, settledAt: at, diff: personaDiff(kept, disk), notice: 'due',
          ...(refused && { report: { reason: refused } }) }
        await mkdir(join(this.dir, 'changes'), { recursive: true })
        // An empty or oversized candidate is not worth keeping; the diff says what it was.
        if (refused !== 'secret') await writeFile(join(this.dir, 'changes', `${change.id}.md`), disk.slice(0, 200_000))
        if (refused) {
          await this.#put(file, kept)
        } else {
          change.previous = `${change.id}.before.md`
          await writeFile(join(this.dir, 'changes', change.previous), kept)
          await writeFile(join(this.dir, 'accepted', file), disk)
          state.accepted[file] = { sha: sha(disk), at, by: 'her', change: change.id }
        }
        // A refused secret is named by its file, not quoted in the record.
        if (refused === 'secret') change.diff = { added: [], removed: [], addedCount: change.diff.addedCount, removedCount: change.diff.removedCount }
        state.changes.push(change)
        found.push(this.#view(change))
      }
      if (found.length || seeded) await this.#save(state)
      if (found.length) this.#emit()
      return found
    })
  }

  /** Changes he has not been told about yet, oldest first. */
  async due() {
    return (await this.#load()).changes.filter((change) => change.notice === 'due').map((change) => this.#view(change))
  }

  /** The host handed her the notice for this change. */
  noticed(id) {
    return this.#serial(async () => {
      const state = await this.#load()
      const change = state.changes.find((item) => item.id === Number(id))
      if (!change || change.notice !== 'due') return
      change.notice = 'sent'
      await this.#save(state)
    })
  }

  /**
   * His one-click undo of a change of hers: the text it replaced is back in effect. Only the change
   * the file currently stands on can be undone this way; anything older is edited by hand.
   */
  revert(id) {
    return this.#serial(async () => {
      const state = await this.#load()
      const change = state.changes.find((item) => item.id === Number(id))
      if (!change) throw fail(404, 'Unknown change')
      if (change.state !== 'accepted' || !change.previous) throw fail(409, 'This change is not in effect')
      const record = state.accepted[change.file]
      if (record?.change !== change.id || record.sha !== sha(await this.#disk(change.file))) throw fail(409, 'File changed since; reload first')
      const before = await readFile(join(this.dir, 'changes', change.previous), 'utf8')
      await this.#put(change.file, before)
      const at = this.now().toISOString()
      state.accepted[change.file] = { sha: sha(before), at, by: 'user', reverted: change.id }
      // She is told, or she would put the line back the next time she edits the file.
      Object.assign(change, { state: 'reverted', revertedAt: at, notice: 'due' })
      await this.#save(state)
      this.#emit()
      return this.#view(change)
    })
  }
}
