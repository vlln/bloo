// Pure `<system-reminder>` text formatting, shared by the host and the standalone Gateway.
// No DSH SDK imports: the Gateway ships inside the .app without @deepseek-ai/* packages.

const CLOSING_TAG_RE = /<\/system-reminder>/gi

/** Escape any literal closing tag inside injected content so the frame stays sealed. */
export function escapeReminderBody(text) {
  return String(text ?? '').replace(CLOSING_TAG_RE, '&lt;/system-reminder&gt;')
}

function escapeAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Format a uniform orthogonal `<system-reminder>` envelope:
 * - `from`: `<domain>/<entity>` (e.g. `channel/desktop`, `runtime/heartbeat`, `store/memory`)
 * - `type`: transient event name (omitted when `from` uniquely identifies the event, or for state projections)
 * - `mode`: state sync mode (`baseline` | `diff` | `snapshot` | `once` | `cleared`)
 * - `attrs`: structured scalar truth (body is omitted -> self-closing tag when empty)
 * - `body`: unstructured multiline text / diff only (never duplicates attrs)
 */
export function wrapSystemReminder({ from, type, mode, kind, attrs = {}, body = '' } = {}) {
  const parts = []
  if (from) parts.push(`from="${escapeAttr(from)}"`)
  if (type) parts.push(`type="${escapeAttr(type)}"`)
  if (kind && !from) parts.push(`kind="${escapeAttr(kind)}"`)
  if (mode) parts.push(`mode="${escapeAttr(mode)}"`)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === '') continue
    parts.push(`${k}="${escapeAttr(v)}"`)
  }
  const safeBody = escapeReminderBody(String(body ?? '').trimEnd())
  if (!safeBody) {
    return parts.length ? `<system-reminder ${parts.join(' ')} />` : '<system-reminder />'
  }
  const openTag = parts.length ? `<system-reminder ${parts.join(' ')}>` : '<system-reminder>'
  return `${openTag}\n${safeBody}\n</system-reminder>`
}
