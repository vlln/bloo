// The 「文件」 source for what she delivered (goal artifacts): each registered artifact whose
// file still exists, newest first, with the goal it belongs to.
import { existsSync } from 'node:fs'
import { fileEntry, imageMime, readPreview } from './file-preview.mjs'

const fail = (status, message) => Object.assign(new Error(message), { status })

/**
 * @param {() => Array<object>} listArtifacts newest-first artifact records
 * @param {(artifactId: string) => Promise<{ sessionId: string, seq: number } | null>} [locateDelivery]
 *   the message she delivered it with; read only when one file is opened
 */
export function createArtifactSource(listArtifacts, locateDelivery = async () => null) {
  const live = () => listArtifacts().filter((a) => a?.artifact_id && a.path && existsSync(a.path))
  const entry = (a) => fileEntry(a.artifact_id, a.path, {
    title: a.title || a.name || '',
    origin: 'delivered',
    addedAt: a.created_at || null,
    ...(a.goal_id ? { goal: { id: a.goal_id, title: a.goal_title || '' } } : {}),
  })
  return {
    id: 'artifacts',
    title: 'artifacts',
    section: 'files',
    list() {
      return live().map(entry)
    },
    async read(id) {
      const record = live().find((a) => a.artifact_id === id)
      if (!record) throw fail(404, `No deliverable "${id}"`)
      const ref = await locateDelivery(id)
      return {
        ...entry(record),
        ...readPreview(record.path),
        ...(record.summary ? { summary: record.summary } : {}),
        origins: [{ at: record.created_at || null, ...(ref ? { ref } : {}), ...(record.goal_id ? { goal: { id: record.goal_id, title: record.goal_title || '' } } : {}) }],
      }
    },
    locate(id) {
      const record = live().find((a) => a.artifact_id === id)
      if (!record) throw fail(404, `No deliverable "${id}"`)
      return { absPath: record.path, mime: imageMime(record.path) }
    },
    search(query) {
      const want = String(query || '').trim().toLowerCase()
      if (!want) return []
      return live().filter((a) => `${a.title || ''} ${a.name || ''}`.toLowerCase().includes(want)).slice(0, 20).map(entry)
    },
  }
}
