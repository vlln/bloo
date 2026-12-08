// Host routes for the 资源库 data sources (plugins/library) and the note-library mount
// (plugins/vault). Sources are read-only; the mount is changed only here, by the owner.
import { resolveVault } from '../plugins/vault/index.mjs'

const VAULT_ENTRY_ID = 'whale-vault'

/** @returns {Promise<boolean>} whether the request was one of these routes. */
export async function handleLibraryHttp(req, res, url, { librarySources, vault, configEditor, readBody }) {
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
    return true
  }
  const route = `${req.method} ${url.pathname}`
  const q = (key) => url.searchParams.get(key) ?? ''
  const sourceRoutes = ['GET /whale/library/sources', 'GET /whale/library/list', 'GET /whale/library/read', 'GET /whale/library/locate', 'GET /whale/library/search']
  if (sourceRoutes.includes(route)) {
    if (librarySources === undefined) return false
    if (!librarySources) return reply(503, { ok: false, error: 'Library sources unavailable' })
    try {
      if (route === 'GET /whale/library/sources') return reply(200, { ok: true, sources: librarySources.list() })
      if (route === 'GET /whale/library/list') return reply(200, { ok: true, entries: await librarySources.get(q('source')).list(q('dir')) })
      if (route === 'GET /whale/library/read') return reply(200, { ok: true, ...(await librarySources.get(q('source')).read(q('path'))) })
      if (route === 'GET /whale/library/locate') {
        const source = librarySources.get(q('source'))
        if (typeof source.locate !== 'function') return reply(404, { ok: false, error: `Library source "${source.id}" serves no files` })
        return reply(200, { ok: true, ...(await source.locate(q('path'))) })
      }
      const ids = q('source') ? [q('source')] : librarySources.list().map((s) => s.id)
      const results = (await Promise.all(ids.map(async (id) => (await librarySources.get(id).search(q('q'))).map((hit) => ({ source: id, ...hit }))))).flat()
      return reply(200, { ok: true, results })
    } catch (err) {
      return reply(Number(err?.status) || 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }

  if (url.pathname !== '/whale/vault' || !['GET', 'POST'].includes(req.method)) return false
  if (vault === undefined && configEditor === undefined) return false
  if (req.method === 'GET') return reply(200, { ok: true, vault: vault?.current() ?? null })
  const entry = configEditor?.configuration?.().find((c) => c?.entry?.options?.id === VAULT_ENTRY_ID || c?.entry?.id === VAULT_ENTRY_ID)?.entry
  if (!entry || !configEditor?.edit) return reply(503, { ok: false, error: 'Note library plugin is not mounted in this profile' })
  const input = await readBody(req, 16 * 1024)
  const next = input?.remove === true
    ? { vaults: [] }
    : { vaults: [{ name: String(input?.name || ''), path: String(input?.path || '').trim(), writable: String(input?.writable || '').trim() }] }
  const checked = resolveVault(next)
  if (checked?.error) return reply(400, { ok: false, error: checked.error })
  await configEditor.edit(entry, (cur) => ({ ...(cur || {}), ...next }))
  return reply(200, { ok: true, vault: checked })
}
