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

/** Format a uniform `<system-reminder>` block with sorted/explicit attributes. */
export function wrapSystemReminder({ kind, mode, attrs = {}, body = '' } = {}) {
  const parts = []
  if (kind) parts.push(`kind="${escapeAttr(kind)}"`)
  if (mode) parts.push(`mode="${escapeAttr(mode)}"`)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === '') continue
    parts.push(`${k}="${escapeAttr(v)}"`)
  }
  const openTag = parts.length ? `<system-reminder ${parts.join(' ')}>` : '<system-reminder>'
  const safeBody = escapeReminderBody(String(body ?? '').trimEnd())
  return `${openTag}\n${safeBody}\n</system-reminder>`
}
