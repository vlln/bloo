// What each internal Gateway event becomes on a client's SSE stream. Every type the
// Gateway emits has a row here — a test walks the source and fails on a missing one, so
// a new event cannot silently die at the egress. `null` means deliberately not streamed;
// `pet: false` keeps an event off the pet surface.

const isPetTarget = (item) => {
  const target = item?.targetChannel || item?.channelId || ''
  return target === 'desktop:pet' || target === 'pet'
}

export const SSE_EGRESS = {
  outbound: {
    frame: (ev, stream) => (ev.item && (!stream.isPet || isPetTarget(ev.item))
      ? { data: { ...ev.item, targetChannel: ev.item.targetChannel || ev.item.channelId || 'web' }, id: ev.item.seq }
      : null),
  },
  inbound: { pet: false, frame: (ev) => (ev.item ? { data: ev.item } : null) },
  presence: { frame: (ev) => ({ data: ev.presence }) },
  card_action: { frame: (ev) => ({ data: ev.action }) },
  card_upsert: { pet: false, frame: (ev) => (ev.card ? { data: { card: ev.card } } : null) },
  body_cue: { frame: (ev) => ({ data: ev.cue }) },
  body_interaction: { frame: (ev) => ({ data: ev.interaction }) },
  surface_focus: { frame: (ev) => ({ data: { target: ev.target, taskId: ev.taskId, source: ev.source } }) },
  approval_request: {
    frame: (ev) => ({ data: { id: ev.id, tool: ev.tool, summary: ev.summary, reason: ev.reason, createdAt: ev.createdAt } }),
  },
  approval_resolved: { frame: (ev) => ({ data: { id: ev.id, decision: ev.decision } }) },
  turn_fact: { pet: false, frame: (ev) => ({ data: ev.fact }) },
  turn_facts_reset: { pet: false, frame: (ev) => ({ data: { epoch: ev.epoch } }) },
  reaction: { frame: (ev) => ({ data: { target: ev.target, emoji: ev.emoji, action: ev.action } }) },
  // Surface registration is Gateway bookkeeping; clients learn surfaces from `ready`.
  body_surface: null,
}

/** The SSE frame for one event on one stream, or null when this stream does not get it. */
export function sseFrame(ev, stream = {}) {
  const row = SSE_EGRESS[ev?.type]
  if (!row || (row.pet === false && stream.isPet)) return null
  return row.frame(ev, stream)
}
