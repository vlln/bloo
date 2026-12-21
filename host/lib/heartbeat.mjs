// Heartbeat routine (docs/3-architecture/hyperagent-runtime.md §2.3): once HEAD has been idle for
// `idleMs` since its last turn ended, give her one chance to respond. Any HEAD turn — including
// the heartbeat's own — re-arms the countdown, so it never fires while she is busy or twice in a row.

import { HEAD_AGENT_ID } from './agents.mjs'

export const HEARTBEAT_KEY = 'heartbeat'
export const HEARTBEAT_SOURCE_KIND = 'heartbeat'
export const HEARTBEAT_EVENT_TEXT = JSON.stringify({ event: 'heartbeat' })
export const DEFAULT_HEARTBEAT_IDLE_MS = 30 * 60_000

export function createHeartbeat({
  routines,
  deliver,
  idleMs = DEFAULT_HEARTBEAT_IDLE_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let timer = null
  let busy = false
  let disposed = false

  const disarm = () => {
    if (timer) clearTimer(timer)
    timer = null
  }
  const arm = () => {
    disarm()
    if (disposed || busy || !routines.isEnabled(HEARTBEAT_KEY)) return
    timer = setTimer(() => {
      timer = null
      void routines.trigger(HEARTBEAT_KEY, {}, 'idle').then((res) => {
        if (!res?.ok && res?.status !== 'disabled' && res?.status !== 'cancelled') arm()
      })
    }, idleMs)
    timer?.unref?.()
  }

  const unregister = routines.register({
    key: HEARTBEAT_KEY,
    agent: { id: HEAD_AGENT_ID },
    title: '心跳',
    description: '安静半小时后给她一次自主响应的机会',
    deliver: 'self',
    timeoutMs: 30_000,
    async run() {
      const delivered = await deliver(HEARTBEAT_EVENT_TEXT)
      if (!delivered) throw new Error('HEAD session unavailable for heartbeat delivery')
      return { delivered: true }
    },
  })
  const unsubscribe = routines.onToggle((key) => {
    if (key === HEARTBEAT_KEY) arm()
  })

  arm()
  return {
    /** HEAD started a turn: no countdown while she is working. */
    onHeadRunning() {
      busy = true
      disarm()
    },
    /** HEAD finished a turn (any source): restart the idle countdown. */
    onHeadIdle() {
      busy = false
      arm()
    },
    armed: () => timer !== null,
    dispose() {
      disposed = true
      disarm()
      unsubscribe()
      unregister()
    },
  }
}
