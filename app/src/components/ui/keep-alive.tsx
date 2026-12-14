import * as React from 'react'

/**
 * Lazy-mount + keep-alive panel switcher for L2 tabs and in-page views.
 * Each panel mounts on first visit and stays mounted with `hidden` thereafter,
 * eliminating remount/refetch flicker on tab switches without eager-fetching unvisited tabs.
 */
export function KeepAliveSwitch<T extends string>({
  active,
  panels,
  panelClassName,
}: {
  active: T
  panels: Array<{ id: T; render: () => React.ReactNode }>
  panelClassName?: string
}) {
  const [visited, setVisited] = React.useState<Set<T>>(() => new Set([active]))

  React.useEffect(() => {
    setVisited((prev) => {
      if (prev.has(active)) return prev
      const next = new Set(prev)
      next.add(active)
      return next
    })
  }, [active])

  return (
    <>
      {panels.map(({ id, render }) => {
        if (id !== active && !visited.has(id)) return null
        return (
          <div key={id} className={id === active ? panelClassName : 'hidden'}>
            {render()}
          </div>
        )
      })}
    </>
  )
}
