import * as React from 'react'
import { fetchActivities, type ActivityItem } from './gateway'

/** The host's single background-activity list (routines, goal schedules, workers). */
export function useActivities(connected: boolean, refreshTick: number) {
  const [activities, setActivities] = React.useState<ActivityItem[]>([])
  const [error, setError] = React.useState<unknown>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void fetchActivities(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setActivities(res.activities ?? [])
        setError(null)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err)
      })
    return () => controller.abort()
  }, [connected, refreshTick, reloadTick])
  const reload = React.useCallback(() => setReloadTick((t) => t + 1), [])
  return { activities, error, reload }
}
