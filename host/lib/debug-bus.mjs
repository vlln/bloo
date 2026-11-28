// In-memory Ring Buffer + SSE hub for unified Host / Gateway / Client debug events.
// Purely observational (never writes to disk or mutates product state).

export function createDebugEventBus({ maxEvents = 500 } = {}) {
  const limit = Math.max(20, Number(maxEvents) || 500)
  const events = []
  const subscribers = new Set()
  let seq = 0

  function push({ source = 'host', domain = 'system', event = 'info', level = 'info', summary = '', data = null, at } = {}) {
    const entry = {
      seq: ++seq,
      at: at || new Date().toISOString(),
      source: String(source || 'host'),
      domain: String(domain || 'system'),
      event: String(event || 'info'),
      level: ['info', 'warn', 'error'].includes(level) ? level : 'info',
      summary: String(summary || ''),
      ...(data !== null && data !== undefined ? { data } : {}),
    }
    events.push(entry)
    if (events.length > limit) events.splice(0, events.length - limit)
    for (const listener of [...subscribers]) {
      try {
        listener(entry)
      } catch {
        // Never allow a broken SSE subscriber to disrupt the event bus.
      }
    }
    return entry
  }

  function snapshot(tail = limit) {
    const count = Math.max(0, Math.min(events.length, Number(tail) || limit))
    return count === events.length ? [...events] : events.slice(events.length - count)
  }

  function clear() {
    events.length = 0
  }

  function subscribe(listener) {
    subscribers.add(listener)
    return () => {
      subscribers.delete(listener)
    }
  }

  return {
    push,
    snapshot,
    clear,
    subscribe,
    get size() {
      return events.length
    },
  }
}

export function isLoopbackAddress(addr) {
  const raw = String(addr || '').trim()
  return raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1'
}

export function isDebugMutationAllowed(req, uiSecret) {
  if (!isLoopbackAddress(req?.socket?.remoteAddress)) return false
  if (req?.headers?.['x-whale-debug'] === '1') return true
  if (uiSecret && req?.headers?.['x-whale-secret'] === uiSecret) return true
  return false
}
