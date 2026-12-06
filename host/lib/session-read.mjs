// Reading DSH sessions through the session controller: the one place that knows how
// a session's durable log is paged, shared by the lifecycle and the worker runtime.

/** Every session the host knows about (`SessionSummary` rows). */
export async function listSessions(controller) {
  const listed = await controller.list({}, new AbortController().signal)
  return Array.isArray(listed) ? listed : listed?.items ?? []
}

/**
 * Read one session's durable events and header.
 *
 * DSH 0.2.2 dropped `sessionController.inspect`; `events()` pages the same log
 * backwards, so walk it to the start and hand back log order. The header comes
 * from `list()`, which is the only remaining place carrying the preset, cwd and
 * delegation identity that `owns()` needs. Older hosts keep the old entry point.
 * Pass `row` when the caller already listed sessions, to skip a second `list()`.
 *
 * @returns {Promise<{ events: any[], meta: any }>} throws when the session is gone.
 */
export async function readSessionLog(controller, sessionId, row) {
  if (typeof controller?.events !== 'function') return controller.inspect(sessionId)
  row ??= (await listSessions(controller)).find((item) => item?.sessionId === sessionId)
  if (!row) throw Object.assign(new Error(`没有这个会话：${sessionId}`), { kind: 'not-found' })
  const address = row.parentSessionId
    ? { kind: 'subagent', parentSessionId: row.parentSessionId, childSessionId: sessionId, mode: 'unknown' }
    : { kind: 'session', sessionId }
  const found = new Map()
  let beforeSeq
  for (;;) {
    const page = await controller.events(
      { address, maxMessages: 200, ...(beforeSeq === undefined ? {} : { beforeSeq }) },
      new AbortController().signal,
    )
    const batch = (page?.records ?? []).map((record) => record?.event).filter(Boolean)
    for (const event of batch) found.set(event.seq, event)
    if (!page?.hasMore || batch.length === 0) break
    const oldest = Math.min(...batch.map((event) => event.seq))
    // A page that does not move would loop forever; stop and keep what we have.
    if (beforeSeq !== undefined && oldest >= beforeSeq) break
    beforeSeq = oldest
  }
  return {
    events: [...found.values()].sort((a, b) => a.seq - b.seq),
    meta: {
      id: sessionId,
      agentPreset: row?.projections?.values?.agentPreset ?? '',
      cwd: row?.cwd ?? '',
      // `blank` is the surviving "nothing typed yet" flag; `isSeeded` named the
      // same idea on the old header.
      isSeeded: row?.blank === true,
      createdAt: row?.updatedAt,
      // A derived session is not hers: one level down is enough to exclude it.
      delegationDepth: row?.parentSessionId || row?.origin === 'subagent' ? 1 : 0,
    },
  }
}
