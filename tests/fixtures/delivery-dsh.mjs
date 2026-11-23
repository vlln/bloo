export const name = 'whale-delivery-fixture'
export const inject = ['webServer', 'workers', 'tasks']

export function apply(ctx) {
  return ctx.webServer.register({ kind: 'prefix', path: '/delivery-fixture', async handler(req, res) {
    if (!process.env.WGB_DELIVERY_TEST_KEY || req.method !== 'POST' || req.headers['x-fixture-key'] !== process.env.WGB_DELIVERY_TEST_KEY) {
      res.writeHead(403).end()
      return
    }
    try {
      const { action, taskId, payload } = JSON.parse((await Array.fromAsync(req)).join(''))
      const task = taskId && await ctx.tasks.get(taskId)
      const run = task && (await ctx.workers.store.list()).find(({ id }) => id === task.dispatch.runId)
      let result
      if (action === 'start') result = await ctx.workers.dispatch({ ...payload, requireDurable: true })
      else if (action === 'read') result = await ctx.workers.readNew(run)
      else if (action === 'deliver') result = await ctx.workers.publishWorkCard({ ...payload, taskId, runId: run.id,
        expectedRevision: task.revision, endSeq: run.lastReadFinalSeq, requireRead: true })
      else if (action === 'flush') await ctx.workers.flushDeliveryGate()
      else if (action === 'events') result = await ctx.tasks.readWork(payload?.after)
      else if (action === 'run') result = { task, run, runs: (await ctx.workers.store.list()).filter((item) => item.taskId === taskId).length }
      else if (action === 'roots') result = (await ctx.tasks.list()).filter(({ parentTaskId }) => parentTaskId === taskId)
      else throw new Error('Unexpected fixture action')
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ result }))
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: error.message }))
    }
  } })
}
