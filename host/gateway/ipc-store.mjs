import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const keyHash = (id) => createHash('sha256').update(String(id)).digest()

/**
 * Unified WAL-mode SQLite store (`runtime/ipc.sqlite`) for Gateway IPC state:
 * - `delivered`: global O(1) envelope deduplication + monotonic sequence
 * - `outbox_records`: bounded recent outbound records for SSE replay
 * - `cursors`: named runtime cursors (e.g. `host_reply_cursor`)
 */
export class IpcStore {
  constructor(filePath, { maxRecords = 1000 } = {}) {
    mkdirSync(dirname(filePath), { recursive: true })
    this.maxRecords = Math.max(1, Math.trunc(maxRecords) || 1000)
    this.db = new DatabaseSync(filePath)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -512;
      CREATE TABLE IF NOT EXISTS pet_receipts (
        id BLOB PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        envelopeId TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS delivered (
        id BLOB PRIMARY KEY,
        seq INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS outbox_records (
        seq INTEGER PRIMARY KEY,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cursors (
        name TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) WITHOUT ROWID;
    `)
    this._findDelivered = this.db.prepare('SELECT 1 FROM delivered WHERE id = ?')
    this._insertDelivered = this.db.prepare('INSERT OR IGNORE INTO delivered(id, seq) VALUES (?, ?)')
    this._maxDeliveredSeq = this.db.prepare('SELECT MAX(seq) AS seq FROM delivered')
    this._maxOutboxSeq = this.db.prepare('SELECT MAX(seq) AS seq FROM outbox_records')
    this._insertRecord = this.db.prepare('INSERT OR REPLACE INTO outbox_records(seq, json) VALUES (?, ?)')
    this._pruneRecords = this.db.prepare('DELETE FROM outbox_records WHERE seq <= (SELECT COALESCE(MAX(seq), 0) - ? FROM outbox_records)')
    this._loadRecent = this.db.prepare('SELECT json FROM outbox_records ORDER BY seq DESC LIMIT ?')
    this._getCursor = this.db.prepare('SELECT value FROM cursors WHERE name = ?')
    this._setCursor = this.db.prepare('INSERT OR REPLACE INTO cursors(name, value) VALUES (?, ?)')
  }

  petReceipt(id) {
    return this.db.prepare('SELECT fingerprint, envelopeId FROM pet_receipts WHERE id = ?').get(keyHash(id))
  }

  recordPetReceipt(id, fingerprint, envelopeId) {
    this.db.prepare('INSERT INTO pet_receipts VALUES (?, ?, ?)').run(keyHash(id), fingerprint, envelopeId)
  }

  hasDelivered(id) {
    return Boolean(this._findDelivered.get(keyHash(id)))
  }

  recordDelivery(id, seq, record) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this._insertDelivered.run(keyHash(id), seq)
      if (record) {
        this._insertRecord.run(seq, JSON.stringify(record))
        this._pruneRecords.run(this.maxRecords)
      }
      this.db.exec('COMMIT')
    } catch (err) {
      try { this.db.exec('ROLLBACK') } catch { /* ignore */ }
      throw err
    }
  }

  maxSequence() {
    const d = this._maxDeliveredSeq.get()?.seq ?? 0
    const r = this._maxOutboxSeq.get()?.seq ?? 0
    return Math.max(Number(d) || 0, Number(r) || 0)
  }

  loadRecentRecords(limit = this.maxRecords) {
    const rows = this._loadRecent.all(limit)
    const out = []
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      try {
        out.push(JSON.parse(rows[i].json))
      } catch {
        // Skip malformed row.
      }
    }
    return out
  }

  getCursor(name, fallback = 0) {
    const row = this._getCursor.get(String(name))
    if (!row) return fallback
    try {
      return JSON.parse(row.value)
    } catch {
      return fallback
    }
  }

  setCursor(name, value) {
    this._setCursor.run(String(name), JSON.stringify(value))
  }

  close() {
    if (this.db) {
      this.db.close()
      this.db = null
    }
  }
}
