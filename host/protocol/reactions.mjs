/**
 * Reaction truth projection (2026-12-05 ruling): a reaction is a structured
 * channel event in the session stream —
 *
 *   <system-reminder kind="channel:reaction" target="uref-<sessionId>-<seq>" emoji="😮" action="added">
 *   </system-reminder>
 *
 * The attrs ARE the truth — for the machine (replay parses them deterministically)
 * and for her (they are the complete perception). The body is empty because no fact
 * may be expressed twice. The session log is the only store; there is no journal,
 * no cache, no second truth. This module is the pure parse/reduce core, unit-tested
 * without any host runtime.
 */

const OPEN_RE = /^<system-reminder\s+kind="channel:reaction"\s([^>]*)>/
const ATTR_RE = /([a-zA-Z][\w-]*)="([^"]*)"/g

const unescapeAttr = (value) => String(value)
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&amp;/g, '&')

/** Parse one injected reminder text into { target, emoji, action } or null. */
export function parseReactionEventText(text) {
  if (typeof text !== 'string') return null
  const open = OPEN_RE.exec(text.trimStart())
  if (!open) return null
  const attrs = {}
  for (const match of open[1].matchAll(ATTR_RE)) {
    attrs[match[1]] = unescapeAttr(match[2])
  }
  if (!attrs.target || !attrs.emoji) return null
  const action = attrs.action === 'removed' ? 'removed' : 'added'
  // COMPAT: reactions injected before the actor dimension (2026-12-05) carry no actor;
  // they were all the owner's — reactions from her did not exist yet. Death condition:
  // any session chain containing pre-actor events is itself pre-actor, so this default
  // can never misattribute her reactions; revisit when those chains age out.
  const actor = attrs.actor === 'agent' ? 'agent' : 'user'
  return { target: attrs.target, emoji: attrs.emoji, action, actor }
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

/** Compose the injection text for a reaction event — attrs are the whole truth, body empty. */
export function composeReactionInjection({ target, emoji, action, actor = 'user' }) {
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<system-reminder kind="channel:reaction" target="${esc(target)}" emoji="${esc(emoji)}" action="${esc(action)}" actor="${esc(actor)}">\n</system-reminder>`
}
