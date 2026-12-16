import * as React from 'react'
import { fetchAgents, type AgentItem, type WorkerPresetItem } from './gateway'

/** The host's 「后台」 list: HEAD, system Agents, and registered Worker presets. */
export function useAgents(connected: boolean, refreshKey: string | number) {
  const [agents, setAgents] = React.useState<AgentItem[]>([])
  const [workerPresets, setWorkerPresets] = React.useState<WorkerPresetItem[]>([])
  const [error, setError] = React.useState<unknown>(null)
  const [loaded, setLoaded] = React.useState(false)
  const [reloadTick, setReloadTick] = React.useState(0)
  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void fetchAgents(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setAgents(res.agents ?? [])
        setWorkerPresets(Array.isArray(res.workerPresets) ? res.workerPresets : [])
        setError(null)
        setLoaded(true)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err)
      })
    return () => controller.abort()
  }, [connected, refreshKey, reloadTick])
  const reload = React.useCallback(() => setReloadTick((t) => t + 1), [])
  return { agents, workerPresets, error, loaded, reload }
}
