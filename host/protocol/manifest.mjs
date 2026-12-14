// Project-level System Manifest contract:
// Pure validation, descriptor construction, URI whitelist checking, and secret-key redaction guard.
import { VALID_APP_URIS } from './app-map.mjs'
import { parseWhaleUri } from './whale-uri.mjs'

export const MANIFEST_CATEGORIES = Object.freeze(['surface', 'runtime', 'extensions'])
export const SUMMARY_MAX_LEN = 48
const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/

const SENSITIVE_KEY_PATTERN = /(?:^|_|-)(?:secret|token|apikey|api_key|appsecret|app_secret|password|passwd|privatekey|private_key|authorization|cookie|credential)$/i

/**
 * Validate and freeze a System Manifest descriptor.
 * Enforces contract invariants at registration time and in static CI guardrails.
 */
export function defineDescriptor(spec = {}) {
  const errors = validateDescriptor(spec)
  if (errors.length > 0) {
    throw new Error(`Invalid manifest descriptor (${spec?.id || 'unnamed'}): ${errors.join('; ')}`)
  }
  const tools = Array.isArray(spec.tools) && spec.tools.length > 0
    ? Object.freeze([...new Set(spec.tools.map((t) => String(t).trim()))])
    : null
  const normalized = {
    id: String(spec.id).trim(),
    category: spec.category,
    summary: String(spec.summary).trim(),
    doc: String(spec.doc).trim(),
    order: Number.isFinite(spec.order) ? Number(spec.order) : 100,
    ...(spec.uri ? { uri: String(spec.uri).trim() } : {}),
    ...(tools ? { tools } : {}),
    ...(typeof spec.state === 'function' ? { state: spec.state } : {}),
  }
  return Object.freeze(normalized)
}

export function validateDescriptor(spec = {}) {
  const errors = []
  if (!spec || typeof spec !== 'object') return ['descriptor must be an object']
  const id = typeof spec.id === 'string' ? spec.id.trim() : ''
  if (!ID_PATTERN.test(id)) {
    errors.push(`id "${id}" must match ${ID_PATTERN}`)
  }
  if (!MANIFEST_CATEGORIES.includes(spec.category)) {
    errors.push(`category "${spec.category}" must be one of ${MANIFEST_CATEGORIES.join(', ')}`)
  }
  const summary = typeof spec.summary === 'string' ? spec.summary.trim() : ''
  if (!summary) {
    errors.push('summary must be a non-empty string')
  } else if (summary.length > SUMMARY_MAX_LEN) {
    errors.push(`summary exceeds ${SUMMARY_MAX_LEN} chars (${summary.length})`)
  }
  const doc = typeof spec.doc === 'string' ? spec.doc.trim() : ''
  if (!doc) {
    errors.push('doc must be a non-empty string')
  }
  if (spec.uri !== undefined && spec.uri !== null && spec.uri !== '') {
    const uri = String(spec.uri).trim()
    const parsed = parseWhaleUri(uri)
    if (!parsed) {
      errors.push(`uri "${uri}" is not a valid whale:// URI`)
    } else if (!VALID_APP_URIS.has(uri)) {
      errors.push(`uri "${uri}" is not in VALID_APP_URIS (register it in host/protocol/app-map.mjs first)`)
    }
  }
  if (spec.tools !== undefined) {
    if (!Array.isArray(spec.tools)) {
      errors.push('tools must be an array of tool names when provided')
    } else {
      for (const t of spec.tools) {
        const name = typeof t === 'string' ? t.trim() : ''
        if (!TOOL_NAME_PATTERN.test(name)) {
          errors.push(`tool name "${t}" must match ${TOOL_NAME_PATTERN}`)
        }
      }
    }
  }
  if (spec.state !== undefined && typeof spec.state !== 'function') {
    errors.push('state must be a function when provided')
  }
  return errors
}

/**
 * Recursively scan a dynamic `state()` payload for sensitive keys (secret/token/apiKey/etc.).
 * Returns an array of dotted paths where forbidden keys were found (empty array = safe).
 */
export function findSensitiveStateKeys(value, prefix = '', seen = new Set()) {
  if (!value || typeof value !== 'object') return []
  if (seen.has(value)) return []
  seen.add(value)
  const hits = []
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      hits.push(...findSensitiveStateKeys(value[i], `${prefix}[${i}]`, seen))
    }
    return hits
  }
  for (const [key, val] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (SENSITIVE_KEY_PATTERN.test(key)) hits.push(path)
    if (val && typeof val === 'object') {
      hits.push(...findSensitiveStateKeys(val, path, seen))
    }
  }
  return hits
}

export function assertSafeState(id, value) {
  const hits = findSensitiveStateKeys(value)
  if (hits.length > 0) {
    throw new Error(`Manifest descriptor "${id}" state() leaked sensitive keys: ${hits.join(', ')}`)
  }
  return value
}
