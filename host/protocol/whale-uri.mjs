// whale:// in-app resource addresses (docs/3-architecture/whale-uri.md).
// Pure parsing shared by Gateway, host plugins and the App; `app://` is accepted as an alias.

export const WHALE_SCHEME = 'whale://'
export const WHALE_KINDS = Object.freeze(['chat', 'feed', 'matter', 'goal', 'schedule', 'worker', 'agent', 'files', 'notes', 'memory', 'skill', 'settings', 'sticker'])

const ALIAS_SCHEMES = ['whale://', 'app://']
const LEGACY_KINDS = { matters: 'matter', goals: 'goal', schedules: 'schedule', workers: 'worker', skills: 'skill' }
const LEGACY_SETTINGS = { feishu: 'channels' }
/** `whale://files/<source>/<id>`: the file sources. */
const FILE_SOURCE = /^(?:artifacts|attachments)$/
/** `whale://notes/<vault>/<path>`: a mounted note library by name. */
const VAULT_NAME = /^[\w-]+$/

function stripScheme(input) {
  const raw = String(input ?? '').trim()
  const lower = raw.toLowerCase()
  const scheme = ALIAS_SCHEMES.find((s) => lower.startsWith(s))
  return scheme ? raw.slice(scheme.length) : null
}

export function isWhaleUri(input) {
  return stripScheme(input) !== null
}

function decodeSegments(rest) {
  const segments = []
  for (const part of rest.split('/')) {
    if (!part) continue
    const seg = decodeURIComponent(part)
    if (seg === '.' || seg === '..' || /[\\/\0]/.test(seg)) throw new Error('unsafe segment')
    segments.push(seg)
  }
  return segments
}

/**
 * Parse a `whale://` (or legacy `app://`) address.
 * Returns `{ kind, id, path, anchor, uri }`, or null when the address is unknown, malformed or escapes its source.
 * `path` holds the segments after `id`: for `files` `id` is the source and `path` the entry id; for `notes`
 * `id` is the library name and `path` the note path; for `memory` `id` and `path` together are the file path.
 */
export function parseWhaleUri(input) {
  const body = stripScheme(input)
  if (body === null) return null
  const hashAt = body.indexOf('#')
  const rest = (hashAt >= 0 ? body.slice(0, hashAt) : body).replace(/^\/+/, '')
  const anchor = hashAt >= 0 ? body.slice(hashAt + 1) || null : null
  let segments
  try {
    segments = decodeSegments(rest)
  } catch {
    return null
  }
  if (!segments.length) return null
  const kind = LEGACY_KINDS[segments[0]] || segments[0]
  if (!WHALE_KINDS.includes(kind)) return null
  let [id = null, ...path] = segments.slice(1)
  if (kind === 'settings' && id && LEGACY_SETTINGS[id]) id = LEGACY_SETTINGS[id]
  if (kind === 'files' && id && !FILE_SOURCE.test(id)) return null
  if (kind === 'notes' && id && !VAULT_NAME.test(id)) return null
  if (kind === 'chat' && anchor && !/^seq:\d+$/.test(anchor)) return null
  return { kind, id, path, anchor, uri: formatWhaleUri(kind, [id, ...path].filter(Boolean), anchor) }
}

/** Build a canonical `whale://` address; segments are percent-encoded individually. */
export function formatWhaleUri(kind, segments = [], anchor = null) {
  const tail = segments.map((s) => encodeURIComponent(String(s))).join('/')
  return `${WHALE_SCHEME}${kind}${tail ? `/${tail}` : ''}${anchor ? `#${anchor}` : ''}`
}

/**
 * Tool-side tolerance: turn a `whale://` address of the expected kind into the plain id the tool already accepts.
 * Chat anchors become `<sessionId>#seq:<n>` (the `history_read` ref form). Non-URI values pass through unchanged.
 */
export function whaleRefToId(value, kind) {
  if (!isWhaleUri(value)) return value
  const parsed = parseWhaleUri(value)
  if (!parsed || parsed.kind !== kind || !parsed.id) {
    throw new Error(`Expected a whale://${kind}/<id> address, got "${String(value).trim()}"`)
  }
  return kind === 'chat' && parsed.anchor ? `${parsed.id}#${parsed.anchor}` : parsed.id
}

const WHALE_LINK = /\[([^\]]*)\]\(\s*(?:whale|app):\/\/[^)\s]*\s*\)/gi
const BARE_WHALE = /[ \t]?(?:whale|app):\/\/[^\s<>()\]]*/gi

/** External-channel degradation: keep link titles, drop in-app addresses. */
export function stripWhaleLinks(text) {
  return String(text ?? '')
    .replace(WHALE_LINK, (_, label) => label)
    .replace(BARE_WHALE, '')
}
