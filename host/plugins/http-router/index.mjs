// Standalone Cordis plugin: `ctx.whaleHttp`, the Host HTTP route self-registration service.
// Domain plugins register their own `/whale/<plugin>/*` handlers here and dispose them on unload,
// so `host/life.mjs` does not need to inject or wire every plugin's HTTP endpoints.

export const name = 'whale-http-router'
export const manifestMeta = { internal: true }

export function createWhaleHttpRouter() {
  const handlers = new Set()
  return {
    /** Register an HTTP handler `(req, res, url, { readBody }) => Promise<boolean>|boolean`. */
    register(handler) {
      if (typeof handler !== 'function') {
        throw new TypeError('whaleHttp.register requires a handler function')
      }
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    /** Dispatch a `/whale/*` request to registered plugin handlers; returns true if handled. */
    async dispatch(req, res, url, helpers) {
      for (const handler of [...handlers]) {
        if (await handler(req, res, url, helpers)) return true
      }
      return false
    },
  }
}

export function apply(ctx) {
  const router = createWhaleHttpRouter()
  if (typeof ctx.provide === 'function') ctx.provide('whaleHttp', router)
  else ctx.whaleHttp = router
  return router
}
