const parse = (text) => {
  try { return JSON.parse(text) } catch { return null }
}

const isAsk = ({ type, data }) => type === 'tool/call' && data?.name === 'ask_user_question'

function toolResult(event, callId) {
  return event.type === 'tool/result' && event.data?.message?.toolCallId === callId
}

function answerBody(message) {
  return parse((message?.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join(''))
}

function matchesAnswer(batch, answer) {
  const actual = batch?.answers?.[0]
  return batch?.answers?.length === 1 && actual?.id === answer.id && actual?.custom === answer.custom
    && JSON.stringify(actual?.selected) === JSON.stringify(answer.selected)
}

export function nativeQuestionBridge(workers) {
  const live = new Map()
  const streams = new Map()
  const key = (sessionId, callId, origin) => JSON.stringify([sessionId, callId, origin])
  let disposed = false

  async function ask({ agent, questions, wait, signal } = {}, next) {
    const session = agent?.session
    if (session?.header?.origin === 'subagent') return next()
    return await capture({ sessionId: session?.header?.id, questions, wait, signal,
      history: () => ({ events: session?.snapshotEvents?.() ?? [] }),
    }) ?? next()
  }

  async function capture({ sessionId, questions, wait, signal, origin, history }) {
    const question = questions?.[0]
    if (typeof sessionId !== 'string' || !sessionId.startsWith('whale-work-') || questions?.length !== 1
      || !question?.id || !question.question || question.intent || question.multiSelect || (!origin && wait?.timed)
      || (question.options?.length ?? 0) > 4 || signal?.aborted) return

    const tasks = workers.tasks
    const findTask = async () => (await tasks?.list({ openOnly: true }))?.find((task) =>
      task.dispatch?.sessionId === sessionId && (!origin || task.dispatch.target === origin))
    let task = await findTask()
    if (!task) return
    const { events, origin: sessionOrigin, parentSessionId } = await history()
    if (signal?.aborted || sessionOrigin === 'subagent' || parentSessionId) return
    const admitted = events.findIndex(({ type, data }) =>
      (type === 'user/message' ? [data] : type === 'agent/inbox/spliced' ? data?.inserted : null)
        ?.some((message) => ['user', 'retry'].includes(message?.source?.kind)
          && message.source.rpcId === task.dispatch.promptRequestId))
    if (admitted === -1) return
    const settled = new Set(events.filter(({ type }) => type === 'tool/result').map(({ data }) => data?.message?.toolCallId))
    const calls = events.slice(admitted + 1).filter((event) => {
      if (!isAsk(event) || settled.has(event.data.callId) || (wait && event.data.callId !== wait.callId)) return false
      const items = parse(event.data.arguments)?.questions
      return items?.length === 1 && items[0]?.id === question.id && items[0]?.question === question.question
    })
    if (calls.length !== 1) return
    if (task.dispatch.phase !== 'indexed') {
      await workers.recoverDispatches()
      task = await findTask()
      if (task?.dispatch.phase !== 'indexed' || signal?.aborted) return
    }
    const callId = calls[0].data.callId
    if (typeof callId !== 'string' || !callId) return
    const waiterKey = key(sessionId, callId, origin)
    const waiting = Promise.withResolvers()
    const abort = () => waiting.resolve(null)
    live.set(waiterKey, waiting)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    try {
      const card = await tasks.publishWorkCard({
        taskId: task.id, runId: task.dispatch.runId, expectedRevision: task.revision ?? 0, kind: 'question',
        sourceId: `dsh-question:${sessionId}:${callId}`,
        nativeQuestion: { callId, questionId: question.id, ...(origin ? { targetOrigin: origin } : {}),
          ...(origin && wait ? { timed: true } : {}) },
        text: question.question, options: question.options?.map(({ label }) => label),
      })
      const answer = card.decision?.nativeAnswer ?? await waiting.promise
      if (!answer && !origin) throw signal?.reason ?? new Error('DSH business question cancelled')
      return answer ? { answers: [answer] } : undefined
    } catch (error) {
      if (origin && (error.statusCode === 404 || error.statusCode === 409)) return
      throw error
    } finally {
      signal?.removeEventListener('abort', abort)
      if (live.get(waiterKey) === waiting) live.delete(waiterKey)
    }
  }

  function watch(remote) {
    if (disposed) return
    const previous = streams.get(remote.origin)
    if (previous?.remote === remote && !previous.stream.stopped) return previous.stream.ready
    previous?.stream.stop()
    const stream = remote.openQuestionEvents(async (sessionId, request, signal) => {
      if (!request || (request.wait !== undefined && typeof request.wait?.callId !== 'string')) return
      return capture({ sessionId, questions: request.questions, wait: request.wait, origin: remote.origin, signal,
        history: () => remote.fetchHistory(sessionId, { signal }),
      })
    })
    streams.set(remote.origin, { remote, stream })
    return stream.ready
  }

  function sync(paired, active) {
    for (const [origin, entry] of streams) {
      if (active.has(origin) && paired.get(origin) === entry.remote) continue
      entry.stream.stop()
      streams.delete(origin)
    }
    for (const origin of active) {
      if (paired.has(origin)) watch(paired.get(origin))
    }
  }

  function stop() {
    disposed = true
    sync(new Map(), new Set())
  }

  async function reply(remote, sessionId, card, { signal } = {}) {
    const { callId, targetOrigin, timed } = card.nativeQuestion
    if (targetOrigin && remote.origin !== targetOrigin) return { accepted: false }
    const answer = card.decision.nativeAnswer
    const waiting = live.get(key(sessionId, callId, targetOrigin))
    if (waiting) {
      waiting.resolve(answer)
      return { accepted: false }
    }
    const { events, running, origin, parentSessionId } = await remote.fetchHistory(sessionId, { signal })
    if (origin === 'subagent' || parentSessionId) return { accepted: false }
    const call = events.find((event) => isAsk(event) && event.data.callId === callId
      && parse(event.data.arguments)?.questions?.some(({ id }) => id === answer.id))
    if (!call) return { accepted: false }
    const result = events.find((event) => toolResult(event, callId))
    const body = answerBody(result?.data.message)
    if (result && result.data.message.isError !== true && !result.data.error) {
      if (body?.pending !== true || body.callId !== callId) return { accepted: matchesAnswer(body, answer) }
    }
    if (targetOrigin) {
      const admitted = events.find(({ type, data }) => type === 'user/message'
        && data?.source?.kind === 'user-question-reply' && data.source.callId === callId)
      if (admitted) return { accepted: matchesAnswer(answerBody(admitted.data), answer) }
      if (result?.data.error?.code !== 'ASK_ABORTED') {
        if (timed) await remote.answerContinuedQuestion(sessionId, callId, { answers: [answer] }, ...(signal ? [{ signal }] : []))
        return { accepted: false }
      }
    } else if (running) {
      return { accepted: false }
    }
    // A cancelled call cannot return a native result; retries reuse the card's prompt ID.
    return remote.send(sessionId, `用户通过任务卡回答了「${card.text}」：\n${card.decision.text}`, {
      requestId: card.decision.requestId, mode: 'queue', ...(signal ? { signal } : {}),
    })
  }
  return { ask, watch, sync, stop, reply }
}
