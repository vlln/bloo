// Zero-dependency rule for what a scheduled run says to him. A turn the host started for a trigger
// (a usage on its schedule or event, built-in or self-written) is work, not conversation: only the
// reply that ends the run is delivered, so a quiet run delivers nothing and a line said on the way
// ("我先读一下日记") stays in the session record. If he speaks while a run is going, what she says from
// then on is conversation and is delivered as usual.
const RUN_ID = /^trigger:(.+):\d+$/
const WAKE_HEAD = '\u200b\u200b[wg] '
const parts = (message) => (Array.isArray(message?.content) ? message.content : [])
const textOf = (message) => parts(message).filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('')

/** True for the input the trigger scheduler hands over for a run (not its "switched off" notice). */
export function isRunInput(message) {
  const trigger = RUN_ID.exec(String(message?.source?.rpcId ?? ''))?.[1]
  return message?.source?.kind === 'user' && !!trigger && !trigger.endsWith(':invalid')
}

/**
 * Which `assistant/message` events of a session are not for him, by event seq.
 *  - `dropped`: said during a finished run before its last reply (or the run ended on a tool call).
 *  - `waiting`: said in a run that has not ended yet; nothing of it may leave until it has.
 */
export function runReplies(events) {
  const dropped = new Set()
  const waiting = new Set()
  let turn = null
  const close = (ended) => {
    if (turn?.run) {
      const last = turn.replies.at(-1)
      for (const reply of turn.replies) {
        if (!ended) waiting.add(reply.seq)
        else if (reply !== last || reply.calls) dropped.add(reply.seq)
      }
    }
    turn = null
  }
  // He spoke: the run's lines so far were work, and the turn goes on as a conversation.
  const talk = () => {
    for (const reply of turn.replies) dropped.add(reply.seq)
    turn.run = false
    turn.replies = []
    turn.talk = true
  }
  for (const event of events ?? []) {
    if (event?.type === 'turn/start') {
      close(true)
      turn = { run: false, talk: false, replies: [] }
    } else if (!turn) continue
    else if (event.type === 'turn/end') close(true)
    else if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
      if (isRunInput(event.data)) turn.run = !turn.talk
      else if (turn.run && !textOf(event.data).trimStart().startsWith(WAKE_HEAD)) talk()
      else if (!textOf(event.data).trimStart().startsWith(WAKE_HEAD)) turn.talk = true
    } else if (event.type === 'assistant/message' && turn.run) {
      turn.replies.push({ seq: event.seq, calls: parts(event.data?.message).some((part) => part?.type === 'tool-call') })
    }
  }
  close(false)
  return { dropped, waiting }
}
