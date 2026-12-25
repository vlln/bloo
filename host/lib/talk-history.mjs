// The desktop's view of her conversation, projected from the HEAD session chain — the
// only record. Pure: given the chain's events (oldest session first) it returns one page
// of the timeline — desktop messages and folded episodes of other channels, in stream
// order, paged as one list — the cursor for the next older page, and the question she
// is still waiting on. Nothing here is stored; every request projects afresh.
import { buildArtifactCard } from '../protocol/cards.mjs'
import { runReplies } from '../protocol/run-replies.mjs'
import { formatMarkdownQuote } from '../protocol/quote-reply.mjs'
import { cleanTalkText, isWakeMark, messageAttachments, messageImages, messageText } from './session-text.mjs'

/** Channels that project directly onto the main conversation timeline (never folded as IM episodes). */
export const isPrimaryTimelineChannel = (ch) =>
  !ch || ch === 'desktop' || ch === 'web' || ch === 'mobile' || ch.startsWith('mobile:')

// `attachmentPath(kind, ref)` resolves a durable attachment to its read-only copy on
// this host (DSH's attachment store), so the desktop can show and open what he sent.
export function projectTalkHistory({ sessions = [], cardStore, personaName = '', limit = 50, cursor = '', attachmentPath = () => undefined } = {}) {
  const sessionIds = sessions.map((entry) => entry.sessionId)
  const events = []
  // Anchor every projected message to its source event so whale://chat/<sid>#seq:<n> can find it.
  const sessionOf = new Map()
  for (const { sessionId: sid, events: evs } of sessions) {
    for (const ev of evs) sessionOf.set(ev, sid)
    events.push(...evs)
  }
  const refOf = (event) => (sessionOf.has(event) && Number.isSafeInteger(event?.seq) ? { sessionId: sessionOf.get(event), seq: event.seq } : undefined)
  // Canonical display identity (2026-12-05 ruling, gateway-and-channels §1.1):
  // the dsh session log is the only identity minter; the displayed message id is
  // the URI anchor in surrogate form uref-<sessionId>-<seq>. Live SSE and history
  // projection must produce the SAME id for the same utterance — that equality is
  // what makes reactions and quotes survive restarts.
  // COMPAT(remove-by: 1.0.0): events without a session anchor fall back to positional seq- ids
  // (unstable across replays); death condition: all session chains resolve
  // through sessionOf so no event is ever anchorless.
  const canonicalId = (event, fallback) => {
    const ref = refOf(event)
    if (ref) return `uref-${ref.sessionId}-${ref.seq}`
    return fallback
  }
  const messages = []
  // The timeline: desktop messages and channel episodes in stream order, one list.
  // A passive transcript (2026-12-05 owner ruling) is everything said on one channel
  // until the owner speaks on the desktop again — however long the pauses; it sits
  // where its first line happened. Folding is mechanical: nothing summarized or lost.
  const timeline = []
  const openEpisodes = new Map()
  const pushMessage = (message) => {
    if (message.role === 'user') openEpisodes.clear()
    messages.push(message)
    timeline.push({ kind: 'message', ...message })
  }
  const addLine = (line) => {
    let episode = openEpisodes.get(line.channel)
    if (!episode) {
      episode = {
        kind: 'transcript',
        id: `transcript-${line.channel}-${line.ref?.sessionId ?? 'x'}-${line.seq ?? timeline.length}`,
        channel: line.channel,
        startAt: line.at,
        endAt: line.at,
        lines: [],
        ref: line.ref,
      }
      openEpisodes.set(line.channel, episode)
      timeline.push(episode)
    }
    episode.lines.push({ who: line.who, text: line.text, at: line.at })
    episode.lines.sort((a, b) => {
      const ta = Date.parse(a.at)
      const tb = Date.parse(b.at)
      return Number.isFinite(ta) && Number.isFinite(tb) ? ta - tb : 0
    })
    episode.startAt = episode.lines[0]?.at ?? episode.startAt
    episode.endAt = episode.lines[episode.lines.length - 1]?.at ?? episode.endAt
  }
  // Proactive means: this turn carried no words the user typed. A turn
  // can start from a background-job notice, a settled subagent, or her own
  // check material; none of those is him speaking. Injected context that
  // arrives alongside his line is not speech either.
  let turnHasUser = false
  let turnIndex = 0
  let inboundChannel = ''
  let inboundReplyTo = null
  // 她问出口、还没被回答的问题：桌面至少要知道"她在等你"。
  let pendingQuestion = null
  // Same rule as delivery: of a scheduled run the panel shows the final reply only.
  const run = runReplies(events)
  for (const event of events) {
    if (event?.type === 'tool/call' && ['ask_user_question', 'ask_user'].includes(event?.data?.name)) {
      try {
        const args = JSON.parse(String(event?.data?.arguments ?? '{}'))
        const questions = event.data.name === 'ask_user'
          ? [{ id: event.data.callId, question: args.text, options: args.options?.map((label) => ({ label })) }]
          : Array.isArray(args?.questions) ? args.questions : []
        if (questions.length) {
          pendingQuestion = {
            callId: String(event?.data?.callId ?? ''),
            at: new Date(Number(event?.time) || Date.now()).toISOString(),
            questions: questions.slice(0, 4).map((item) => ({
              id: String(item?.id ?? ''),
              question: String(item?.question ?? ''),
              options: Array.isArray(item?.options)
                ? item.options.slice(0, 6).map((option) => String(option?.label ?? ''))
                : [],
            })),
          }
        }
      } catch {
        // 参数不是 JSON 就不提示；宁可不提示，也不要瞎猜
      }
      continue
    }
    if (event?.type === 'tool/result' && pendingQuestion) {
      const callId = String(event?.data?.message?.toolCallId ?? event?.data?.toolCallId ?? '')
      if (!callId || callId === pendingQuestion.callId) pendingQuestion = null
    }
  }
  // Passive channel transcript lines: speech routed through channel_send to off-desktop
  // channels (her side) plus channel-stamped inbound (his side), in stream order.
  // Reconstructed purely from tool-call arguments and source stamps — the stream
  // already contains every word; no state is added anywhere.
  for (const event of events) {
    if (event?.type === 'turn/start') {
      turnHasUser = false
      turnIndex += 1
      continue
    }
    if (event?.type === 'user/message') {
      // The host stamps every inbound with a separate `whale:inbound` marker right
      // before his words; it names the channel he typed in (desktop, pet, feishu).
      if (event?.data?.source?.kind === 'whale:inbound') {
        inboundChannel = String(event.data.source.channel || '')
        inboundReplyTo = event.data.source.replyTo?.excerpt ? event.data.source.replyTo : null
        continue
      }
      const raw = messageText(event)
      // Body-only reminders (2026-12-05): match the body's bracketed channel:event
      // statement, not xml attrs. Legacy attr form kept while old logs age out.
      const bodyMatch = String(raw || '').match(/<system-reminder\b[^>]*\btype="touch"[^>]*\baction="(pet|poke)"/)
        || String(raw || '').match(/<system-reminder\b[^>]*\bevent="(pet|poke)"/)
        || String(raw || '').match(/<system-reminder\b[^>]*>\s*\[channel:event [\w:-]+ (pet|poke)\]/)
        // COMPAT(remove-by: 1.0.0): pre-2026-12-05 reminders carried facts in xml attrs; keep parsing
        // them while session logs from that era can still be resumed. Death condition:
        // when no whale-girl session archive older than this version is ever resumed
        // (or next major version), drop this alternative.
        || String(raw || '').match(/<system-reminder\b[^>]*\bkind="channel:event"[^>]*\bevent="(pet|poke)"/)
        || String(raw || '').match(/\[Event:body_interaction\b[^\]]*kind=(pet|poke)[^\]]*\]/)
      if (bodyMatch) {
        const name = personaName || '蓝莓鲸'
        pushMessage({
          id: canonicalId(event, `seq-${event?.seq ?? messages.length}`),
          role: 'system',
          text: bodyMatch[1] === 'pet' ? `你摸了摸${name}` : `你戳了戳${name}`,
          at: new Date(Number(event?.time) || Date.now()).toISOString(),
          ref: refOf(event),
        })
        continue
      }
      if (event?.data?.source?.kind !== 'user') continue
      // The marker belongs to exactly the next words he typed, shown or not.
      const marked = inboundChannel
      const replyTo = inboundReplyTo
      inboundChannel = ''
      inboundReplyTo = null
      // A quoted message reached her as `> excerpt` + blank line + his words; the marker
      // says which message it quoted, so the replay shows it as the live view did.
      const quotePrefix = replyTo ? formatMarkdownQuote(replyTo.excerpt, '', replyTo.envelopeId) : ''
      const full = cleanTalkText(raw)
      const said = !quotePrefix ? full
        : full === quotePrefix ? ''
          : full.startsWith(`${quotePrefix}\n\n`) ? full.slice(quotePrefix.length + 2) : full
      const images = messageImages(event)
      const attached = messageAttachments(event).map((a) => ({
        kind: a.kind,
        name: a.name,
        ...(a.mediaType ? { mediaType: a.mediaType } : {}),
        path: attachmentPath(a.kind, a.ref),
      })).filter((a) => a.path)
      // `said` may be indented markdown; the sentinel tests want the head.
      const head = said.trimStart()
      // An image with no words is still him speaking, so a turn that
      // carries one is not proactive.
      if ((said || images.length || attached.length) && !isWakeMark(head)) turnHasUser = true
      if (!said && !images.length && !attached.length) continue
      if (isWakeMark(head)) continue
      // Nothing addressed to the machinery, and no harness-injected context.
      if (head.startsWith('（')) continue
      if (/^(Current runtime context|Time sampled|<system-reminder)/.test(head)) continue
      // Channel-origin speech (2026-12-05 owner ruling, passive transcript):
      // a message he sent from feishu or the pet is not desktop speech — it joins
      // the transcript of that channel's parallel conversation instead of posing
      // as a bubble in the here-and-now. The `whale:inbound` marker names the
      // COMPAT(remove-by: 1.0.0): logs from before the marker only carry it in feishu rpcIds
      // ('gw-feishu:'); death condition: no session older than the marker is resumed.
      const rpcId = String(event?.data?.source?.rpcId ?? '')
      const origin = marked || rpcId.match(/^gw-([a-z]+):/)?.[1] || 'desktop'
      const channel = origin === 'desktop:pet' ? 'pet' : origin === 'im:feishu' ? 'feishu' : origin
      if (!isPrimaryTimelineChannel(channel)) {
        addLine({
          channel,
          who: 'owner',
          text: said,
          at: new Date(Number(event?.time) || Date.now()).toISOString(),
          seq: event?.seq ?? 0,
          ref: refOf(event),
        })
        // It still counts as him speaking for proactive attribution.
        continue
      }
      pushMessage({
        id: canonicalId(event, `seq-${event?.seq ?? messages.length}`),
        role: 'user',
        text: said,
        at: new Date(Number(event?.time) || Date.now()).toISOString(),
        proactive: false,
        images,
        ...(attached.length ? { attachments: attached } : {}),
        ...(quotePrefix && full !== said ? { replyTo } : {}),
        ref: refOf(event),
      })
      continue
    }
    if (event?.type === 'tool/result') {
      const rawTool = event?.data?.message?.content
      const rawStr = typeof rawTool === 'string'
        ? rawTool
        : Array.isArray(rawTool)
          ? rawTool.map((p) => p?.text || '').join('')
          : ''
      if (rawStr.includes('"artifact_id"') && rawStr.includes('"path"')) {
        try {
          const parsed = JSON.parse(rawStr)
          if (parsed?.artifact_id && parsed?.path) {
            const title = String(parsed.title || parsed.name || 'artifact')
            const summary = String(parsed.summary || '').trim()
            const eventAt = new Date(Number(event?.time) || Date.now()).toISOString()
            const cardId = `art_${String(parsed.artifact_id).replace(/^art_/, '')}`
            const card = cardStore.get(cardId) ?? buildArtifactCard({
              artifactId: parsed.artifact_id,
              title,
              summary,
              path: parsed.path,
              goalTitle: parsed.goal_title,
              createdAt: eventAt,
            })
            pushMessage({
              id: card.card_id,
              role: 'her',
              text: summary ? `已交付「${title}」：${summary}` : `已交付「${title}」`,
              at: eventAt,
              proactive: !turnHasUser,
              turnId: `t-${turnIndex}`,
              blocks: [{ type: 'file', name: title, pathOrUrl: parsed.path, ...(summary ? { caption: summary } : {}) }],
              card,
              images: [],
              ref: refOf(event),
            })
          }
        } catch {
          // Ignore non-JSON tool results.
        }
      } else if (rawStr.includes('"card_id"')) {
        try {
          const parsed = JSON.parse(rawStr)
          if (parsed?.card_id && parsed?.delivered !== false) {
            const card = cardStore.get(String(parsed.card_id))
            if (card && !messages.some((m) => m.id === card.card_id)) {
              pushMessage({
                id: card.card_id,
                role: 'her',
                text: card.summary || card.title,
                at: card.created_at || new Date(Number(event?.time) || Date.now()).toISOString(),
                proactive: !turnHasUser,
                turnId: `t-${turnIndex}`,
                card,
                images: [],
                ref: refOf(event),
              })
            }
          }
        } catch {
          // Ignore non-JSON tool results.
        }
      }
      continue
    }
    if (event?.type === 'tool/call' && event?.data?.name === 'channel_send') {
      try {
        const args = JSON.parse(String(event?.data?.arguments ?? '{}'))
        const ch = String(args.channel ?? args.channel_id ?? '').trim()
        const text = String(args.text ?? '').trim()
        // Her explicit desktop sends are desktop speech, not a transcript: they were
        // missing from the replay entirely. A quote rides as an excerpt.
        if (text && isPrimaryTimelineChannel(ch)) {
          const quote = typeof args.quote === 'string' ? args.quote.trim() : ''
          pushMessage({
            id: canonicalId(event, `seq-${event?.seq ?? messages.length}`),
            role: 'her',
            text,
            at: new Date(Number(event?.time) || Date.now()).toISOString(),
            proactive: !turnHasUser,
            turnId: `t-${turnIndex}`,
            images: [],
            ...(quote ? { replyTo: { excerpt: quote } } : {}),
            ref: refOf(event),
          })
        } else if (text && ch) {
          addLine({
            channel: ch === 'desktop:pet' ? 'pet' : ch,
            who: 'her',
            text,
            at: new Date(Number(event?.time) || Date.now()).toISOString(),
            seq: event?.seq ?? 0,
            ref: refOf(event),
          })
        }
      } catch {
        // Non-JSON arguments: skip the line, never guess.
      }
      continue
    }
    if (event?.type !== 'assistant/message') continue
    if (run.dropped.has(event.seq) || run.waiting.has(event.seq)) continue
    const text = cleanTalkText(messageText(event))
    if (!text) continue
    if (/^[（(]\s*无事\s*[）)]$/.test(text.trim())) continue
    pushMessage({
      id: canonicalId(event, `seq-${event?.seq ?? messages.length}`),
      role: 'her',
      text,
      at: new Date(Number(event?.time) || Date.now()).toISOString(),
      proactive: !turnHasUser,
      turnId: `t-${turnIndex}`,
      images: messageImages(event),
      ref: refOf(event),
    })
  }
  const pageSize = Math.min(200, Math.max(1, Number(limit) || 50))
  // Stream order across the chain: bare seq restarts in every session, so the chain
  // position is the major key and seq the minor.
  const sessionOrder = new Map(sessionIds.map((sid, idx) => [sid, idx]))
  const before = (ref, cs, cq) => {
    if (!ref || typeof ref.sessionId !== 'string' || !Number.isSafeInteger(ref.seq)) return false
    if (ref.sessionId === cs) return ref.seq < cq
    return (sessionOrder.get(ref.sessionId) ?? -1) < (sessionOrder.get(cs) ?? -1)
  }
  let pool = timeline
  const cursorRaw = String(cursor || '')
  if (cursorRaw) {
    try {
      const cur = JSON.parse(Buffer.from(cursorRaw, 'base64url').toString('utf8'))
      const cs = String(cur?.s ?? '')
      const cq = Number(cur?.q)
      if (cs && Number.isSafeInteger(cq)) pool = timeline.filter((item) => before(item.ref, cs, cq))
    } catch {
      // A mangled cursor means the caller invented it; treat as absent rather than error.
    }
  }
  const page = pool.slice(-pageSize)
  const oldest = page[0]?.ref
  const exhausted = pool.length <= page.length
  const nextCursor = !exhausted && oldest && typeof oldest.sessionId === 'string' && Number.isSafeInteger(oldest.seq)
    ? Buffer.from(JSON.stringify({ s: oldest.sessionId, q: oldest.seq }), 'utf8').toString('base64url')
    : null
  return { items: page, hasMore: Boolean(nextCursor), nextCursor, pendingQuestion }
}
