// Standalone Cordis plugin: ctx.librarySources, the 资源库 data-source extension point.
// A plugin registers a source (id, title, section, list, read, search); the host exposes every
// source through one set of routes and the App shows each in its L1 view: `files` (inputs and
// deliverables) or `notes` (the owner's note libraries). Read-only by contract.

import { handleLibraryHttp } from '../../lib/library-http.mjs'

export const name = 'whale-library'
export const manifestMeta = { internal: true }

const SOURCE_ID = /^(?:vault:[\w-]+|attachments|artifacts)$/
const SECTIONS = ['files', 'notes']

export function createLibrarySources() {
  const sources = new Map()
  return {
    /** Register a source; the returned function removes it. */
    register(source) {
      const id = String(source?.id || '')
      if (!SOURCE_ID.test(id)) throw new Error(`Library source id must be vault:<name>, attachments or artifacts, got "${id}"`)
      if (!SECTIONS.includes(source.section)) throw new Error(`Library source "${id}" needs section files or notes`)
      for (const fn of ['list', 'read', 'search']) {
        if (typeof source[fn] !== 'function') throw new Error(`Library source "${id}" needs ${fn}()`)
      }
      sources.set(id, source)
      return () => {
        if (sources.get(id) === source) sources.delete(id)
      }
    },
    /** Every registered source, as the App lists them. */
    list() {
      return [...sources.values()].map((s) => ({ id: s.id, title: s.title || s.id, section: s.section, ...(s.root ? { root: s.root } : {}) }))
    },
    /** One source by id; throws with the known ids when absent. */
    get(id) {
      const source = sources.get(String(id || ''))
      if (!source) throw Object.assign(new Error(`No library source "${id}". Known: ${[...sources.keys()].join(', ') || '(none)'}`), { status: 404 })
      return source
    },
  }
}

export function apply(ctx) {
  const service = createLibrarySources()
  if (typeof ctx.provide === 'function') ctx.provide('librarySources', service)
  else ctx.librarySources = service
  if (typeof ctx.inject === 'function') {
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleLibraryHttp(req, res, url, { librarySources: service, readBody }),
    ))
  }
  return service
}
