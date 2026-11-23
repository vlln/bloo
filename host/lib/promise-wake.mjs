export function startPromiseWakes({
  tasks, canWake, enqueue, onError, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  retryMs = 15_000, deferredMs = 60_000, cooldownMs = 60_000,
}) {
  let timer
  let stopped = false
  let running = false
  let dirty = false

  function arm(delay) {
    if (stopped) return
    clearTimer(timer)
    timer = setTimer(tick, Math.min(Math.max(0, delay), 2_147_483_647))
    timer?.unref?.()
  }

  function refresh() {
    if (running) dirty = true
    else arm(0)
  }

  async function tick() {
    if (stopped || running) return
    running = true
    let retry = false
    try {
      clearTimer(timer)
      const deadline = await tasks.nextPromiseWakeAt()
      if (deadline === null || stopped) return
      if (deadline > now()) return arm(deadline - now())
      if (!(await canWake(new Date(now())))) return arm(deferredMs)
      if (stopped) return
      const batch = await tasks.beginPromiseWake(now())
      if (batch && !stopped) {
        if (!(await enqueue(batch))) throw new Error('Promise wake not confirmed')
        await tasks.finishPromiseWake(batch.id, now(), cooldownMs)
      }
      if (!stopped) arm(0)
    } catch (error) {
      retry = true
      onError?.(error)
      arm(retryMs)
    } finally {
      running = false
      if (dirty && !retry) arm(0)
      dirty = false
    }
  }

  const unsubscribe = tasks.onPromiseChange(refresh)
  refresh()
  return () => {
    stopped = true
    unsubscribe()
    clearTimer(timer)
  }
}
