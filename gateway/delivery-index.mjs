import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

const key = id => createHash('sha256').update(id).digest()

export class DeliveryIndex {
  constructor(path) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA cache_size=-512; CREATE TABLE IF NOT EXISTS delivered (id BLOB PRIMARY KEY, seq INTEGER NOT NULL) WITHOUT ROWID')
    this.find = this.db.prepare('SELECT 1 FROM delivered WHERE id=?')
    this.insert = this.db.prepare('INSERT OR IGNORE INTO delivered(id,seq) VALUES (?,?)')
  }
  has(id) { return Boolean(this.find.get(key(id))) }
  add(id, seq = 0) { this.insert.run(key(id), seq) }
  sequence() { return this.db.prepare('SELECT MAX(seq) AS seq FROM delivered').get().seq ?? 0 }
  close() { if (this.db) { this.db.close(); this.db = null } }
}
