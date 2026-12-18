/**
 * Reaction truth projection (2026-12-05 ruling): a reaction is a structured
 * channel event in the session stream —
 *
 *   <system-reminder kind="reaction" target="uref-<sessionId>-<seq>" emoji="😮" action="added|removed" actor="user|agent" channel="desktop|im:feishu">
 *   </system-reminder>
 *
 * Orthogonality ruling (2026-12-05): `kind` carries the event TYPE, `channel` carries
 * the communication channel id — "channel" never appears inside a kind value.
 *
 * The attrs ARE the truth — for the machine (replay parses them deterministically)
 * and for her (they are the complete perception). The body is empty because no fact
 * may be expressed twice. The session log is the only store; there is no journal,
 * no cache, no second truth. This module is the pure parse/reduce core, unit-tested
 * without any host runtime.
 */

// Orthogonal form: `<system-reminder from="channel/<id>" type="reaction" target="..." emoji="..." action="..." actor="..." />`
// COMPAT(remove-by: 0.13.0): legacy `kind="(?:channel:)?reaction"` persisted in pre-0.13 session streams.
const OPEN_RE = /^<system-reminder\s+([^>]*?)\s*\/?>/
const ATTR_RE = /([a-zA-Z][\w-]*)="([^"]*)"/g

const unescapeAttr = (value) => String(value)
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&amp;/g, '&')

/** Parse one injected reminder text into { target, emoji, action, actor, channel } or null. */
export function parseReactionEventText(text) {
  if (typeof text !== 'string') return null
  const open = OPEN_RE.exec(text.trimStart())
  if (!open) return null
  const attrs = {}
  for (const match of open[1].matchAll(ATTR_RE)) {
    attrs[match[1]] = unescapeAttr(match[2])
  }
  const isNewForm = attrs.type === 'reaction' && typeof attrs.from === 'string' && attrs.from.startsWith('channel/')
  const isLegacyForm = attrs.kind === 'reaction' || attrs.kind === 'channel:reaction'
  if (!isNewForm && !isLegacyForm) return null
  if (!attrs.target || !attrs.emoji) return null
  const action = attrs.action === 'removed' ? 'removed' : 'added'
  // COMPAT(remove-by: 0.13.0): reactions injected before the actor dimension (2026-12-05) carry no actor;
  // they were all the owner's — reactions from her did not exist yet.
  const actor = attrs.actor === 'agent' ? 'agent' : 'user'
  // COMPAT(remove-by: 0.13.0): pre-channel-attr reactions were all desktop-surface events.
  const fromChannel = isNewForm ? attrs.from.slice('channel/'.length).trim() : ''
  const channel = fromChannel || (typeof attrs.channel === 'string' && attrs.channel.trim() ? attrs.channel.trim() : 'desktop')
  return { target: attrs.target, emoji: attrs.emoji, action, actor, channel }
}

/** Extract the text parts of one session event's message content. */
function eventTexts(event) {
  const content = event?.data?.message?.content ?? event?.data?.content
  if (typeof content === 'string') return [content]
  if (!Array.isArray(content)) return []
  return content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text)
}

/**
 * Fold a session event chain into reaction state: { '<target>|<emoji>': { target, emoji, at } }.
 * Later events win; 'removed' deletes the key. Events are processed in seq order.
 */
export function reduceReactionEvents(events) {
  const reactions = new Map()
  const sorted = [...events].sort((a, b) => (a?.seq ?? 0) - (b?.seq ?? 0))
  for (const event of sorted) {
    if (event?.type !== 'user/message') continue
    for (const text of eventTexts(event)) {
      const parsed = parseReactionEventText(text)
      if (!parsed) continue
      // (target, emoji, actor) is the identity of a reaction: hers and his coexist on the
      // same message with the same emoji, and a toggle never crosses the actor line.
      const key = `${parsed.target}|${parsed.emoji}|${parsed.actor}`
      if (parsed.action === 'removed') reactions.delete(key)
      else reactions.set(key, { target: parsed.target, emoji: parsed.emoji, actor: parsed.actor, at: new Date(Number(event?.time) || Date.now()).toISOString() })
    }
  }
  return Object.fromEntries(reactions)
}

/** Current state of one (target, emoji) pair inside an event chain. */
export function reactionPresent(events, target, emoji, actor = 'user') {
  const state = reduceReactionEvents(events)
  return Boolean(state[`${target}|${emoji}|${actor}`])
}

/** Compose the orthogonal injection text for a reaction event — attrs are the whole truth, self-closing. */
export function composeReactionInjection({ target, emoji, action, actor = 'user', channel = 'desktop' }) {
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const ch = String(channel || 'desktop').trim().replace(/^im:/, '').replace(/^desktop:pet$/, 'pet') || 'desktop'
  return `<system-reminder from="channel/${esc(ch)}" type="reaction" target="${esc(target)}" emoji="${esc(emoji)}" action="${esc(action)}" actor="${esc(actor)}" />`
}
