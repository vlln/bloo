// The desktop's view of her conversation, projected from the HEAD session chain — the
// only record. Pure: given the chain's events (oldest session first) it returns one page
// of messages, the passive transcripts of other channels that overlap it, the cursor for
// the next older page, and the question she is still waiting on.
import { buildArtifactCard } from '../protocol/cards.mjs'
import { runReplies } from '../protocol/run-replies.mjs'
import { cleanTalkText, isWakeMark, messageImages, messageText } from './session-text.mjs'

export function projectTalkHistory({ sessions = [], cardStore, personaName = '', limit = 50, cursor = '' } = {}) {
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
  // COMPAT: events without a session anchor fall back to positional seq- ids
  // (unstable across replays); death condition: all session chains resolve
  // through sessionOf so no event is ever anchorless.
  const canonicalId = (event, fallback) => {
    const ref = refOf(event)
    if (ref) return `uref-${ref.sessionId}-${ref.seq}`
    return fallback
  }
  const messages = []
  // Proactive means: this turn carried no words the user typed. A turn
  // can start from a background-job notice, a settled subagent, or her own
  // check material; none of those is him speaking. Injected context that
  // arrives alongside his line is not speech either.
  let turnHasUser = false
  let turnIndex = 0
  let inboundChannel = ''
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
  // Passive channel transcript: speech routed through channel_send to off-desktop
  // channels (her side) plus channel-stamped inbound (his side), in stream order.
  // Reconstructed purely from tool-call arguments and source stamps — the stream
  // already contains every word; no state is added anywhere.
  const transcript = []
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
        continue
      }
      const raw = messageText(event)
      // Body-only reminders (2026-12-05): match the body's bracketed channel:event
      // statement, not xml attrs. Legacy attr form kept while old logs age out.
      const bodyMatch = String(raw || '').match(/<system-reminder\b[^>]*>\s*\[channel:event [\w:-]+ (pet|poke)\]/)
        // COMPAT: pre-2026-12-05 reminders carried facts in xml attrs; keep parsing
        // them while session logs from that era can still be resumed. Death condition:
        // when no whale-girl session archive older than this version is ever resumed
        // (or next major version), drop this alternative.
        || String(raw || '').match(/<system-reminder\b[^>]*\bkind="channel:event"[^>]*\bevent="(pet|poke)"/)
        || String(raw || '').match(/\[Event:body_interaction\b[^\]]*kind=(pet|poke)[^\]]*\]/)
      if (bodyMatch) {
        const name = personaName || '鲸鱼娘'
        messages.push({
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
      inboundChannel = ''
      const said = cleanTalkText(raw)
      const images = messageImages(event)
      // `said` may be indented markdown; the sentinel tests want the head.
      const head = said.trimStart()
      // An image with no words is still him speaking, so a turn that
      // carries one is not proactive.
      if ((said || images.length) && !isWakeMark(head)) turnHasUser = true
      if (!said && !images.length) continue
      if (isWakeMark(head)) continue
      // Nothing addressed to the machinery, and no harness-injected context.
      if (head.startsWith('（')) continue
      if (/^(Current runtime context|Time sampled|<system-reminder)/.test(head)) continue
      // Channel-origin speech (2026-12-05 owner ruling, passive transcript):
      // a message he sent from feishu or the pet is not desktop speech — it joins
      // the transcript of that channel's parallel conversation instead of posing
      // as a bubble in the here-and-now. The `whale:inbound` marker names the
      // channel. COMPAT: logs from before the marker only carry it in feishu rpcIds
      // ('gw-feishu:'); death condition: no session older than the marker is resumed.
      const rpcId = String(event?.data?.source?.rpcId ?? '')
      const origin = marked || rpcId.match(/^gw-([a-z]+):/)?.[1] || 'desktop'
      const channel = origin === 'desktop:pet' ? 'pet' : origin === 'im:feishu' ? 'feishu' : origin
      if (channel !== 'desktop' && channel !== 'web') {
        transcript.push({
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
      messages.push({
        id: canonicalId(event, `seq-${event?.seq ?? messages.length}`),
        role: 'user',
        text: said,
        at: new Date(Number(event?.time) || Date.now()).toISOString(),
        proactive: false,
        images,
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
            messages.push({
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
              messages.push({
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
        if (text && ch && ch !== 'desktop' && ch !== 'web') {
          transcript.push({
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
    messages.push({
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
  let pool = messages
  const cursorRaw = String(cursor || '')
  if (cursorRaw) {
    try {
      const cur = JSON.parse(Buffer.from(cursorRaw, 'base64url').toString('utf8'))
      const cs = String(cur?.s ?? '')
      const cq = Number(cur?.q)
      if (cs && Number.isSafeInteger(cq)) {
        pool = messages.filter((m) => {
          const r = m?.ref
          if (!r || typeof r.sessionId !== 'string' || !Number.isSafeInteger(r.seq)) return false
          // Before the cursor means: an older session, or the same session below the mark.
          // Session order in `sessionIds` is chronological (oldest first).
          if (r.sessionId === cs) return r.seq < cq
          return sessionIds.indexOf(r.sessionId) < sessionIds.indexOf(cs)
        })
      }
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
  // Episode merging (2026-12-05 owner ruling): everything on one channel between
  // two desktop-mainline events is ONE episode, however long the pauses — the
  // episode ends only when desktop speech resumes. Time gaps do not fragment a
  // parallel conversation; the mainline is the only spine. Folding is purely
  // mechanical — no summarization, nothing added or lost.
  // Cross-session ordering: bare seq restarts inside every session, so sorting by
  // seq alone scrambles time (an old session's seq 300 lands before the new one's
  // seq 50). The chain position is the major key, seq the minor.
  const sessionOrder = new Map(sessionIds.map((sid, idx) => [sid, idx]))
  const orderKey = (line) => {
    const si = sessionOrder.get(line.ref?.sessionId) ?? 0
    return [si, Number.isSafeInteger(line.seq) ? line.seq : 0]
  }
  const sorted = [...transcript].sort((a, b) => {
    const [ai, aq] = orderKey(a)
    const [bi, bq] = orderKey(b)
    return ai - bi || aq - bq
  })
  // Desktop mainline timestamps: an episode breaks when mainline speech falls
  // between two of its lines — that is the moment the owner returned here. Only his
  // own desktop words count: her desktop replies and touch notices are not him
  // coming back, and counting them cut one Feishu exchange or a run of pet bubbles
  // into many folds.
  const mainlineMs = messages.filter((m) => m.role === 'user').map((m) => Date.parse(m.at) || 0).sort((a, b) => a - b)
  const interrupted = (fromMs, toMs) => mainlineMs.some((t) => t > fromMs && t < toMs)
  const segments = []
  for (const line of sorted) {
    const last = segments[segments.length - 1]
    const ms = Date.parse(line.at) || 0
    if (last && last.channel === line.channel && !interrupted(last.endMs, ms)) {
      last.lines.push({ who: line.who, text: line.text, at: line.at })
      last.endMs = ms
      last.endAt = line.at
    } else {
      segments.push({
        id: `transcript-${line.channel}-${line.ref?.sessionId ?? 'x'}-${line.seq ?? segments.length}`,
        channel: line.channel,
        startAt: line.at,
        endAt: line.at,
        endMs: ms,
        lines: [{ who: line.who, text: line.text, at: line.at }],
      })
    }
  }
  for (const seg of segments) delete seg.endMs
  // Every segment belongs to exactly one page: the one whose span — from its first
  // message up to the first message of the next newer page — contains the segment's
  // start. Filtering by overlap with the page's own messages lost segments that fell
  // between two pages and could show one on both.
  const transcripts = (() => {
    if (!page.length) return []
    const lo = exhausted ? -Infinity : (Date.parse(page[0].at) || 0)
    const newer = messages[messages.indexOf(page[page.length - 1]) + 1]
    const hi = newer ? (Date.parse(newer.at) || 0) : Infinity
    return segments.filter((seg) => {
      const st = Date.parse(seg.startAt) || 0
      return st >= lo && st < hi
    })
  })()
  return { messages: page, transcripts, hasMore: Boolean(nextCursor), nextCursor, pendingQuestion }
}
