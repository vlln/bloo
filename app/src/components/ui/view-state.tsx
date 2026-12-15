import * as React from 'react'
import { WifiSlash } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { stateLocale, stateMessages } from '@/lib/state-text'

/**
 * Mutually-exclusive 5-state view gate:
 *   (!connected && empty) -> offline ContentUnavailable (never stuck on "Loading…")
 *   (error && empty)      -> error ContentUnavailable + optional Retry
 *   (loading && empty)    -> calm centered status
 *   (empty)               -> empty ContentUnavailable
 *   else                  -> children
 */
export function ViewStateGate({
  connected = true,
  loading = false,
  error = null,
  empty = false,
  onRetry,
  loadingLabel,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  emptyAction,
  children,
}: {
  connected?: boolean
  loading?: boolean
  error?: string | null
  empty?: boolean
  onRetry?: () => void
  loadingLabel?: React.ReactNode
  emptyIcon?: React.ReactNode
  emptyTitle?: React.ReactNode
  emptyDescription?: React.ReactNode
  emptyAction?: React.ReactNode
  children: React.ReactNode
}) {
  const s = stateMessages[stateLocale()]
  if (!connected && empty) {
    return (
      <ContentUnavailable
        icon={<WifiSlash className="h-8 w-8" />}
        title={s.offlineTitle}
        description={s.offlineDescription}
      />
    )
  }
  if (error && empty) {
    return (
      <ContentUnavailable
        title={error}
        action={
          <div className="flex items-center gap-2">
            {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>{s.retry}</Button>}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => window.dispatchEvent(new CustomEvent('whale:open-feedback', { detail: { errorCode: error } }))}
            >
              {s.feedback}
            </Button>
          </div>
        }
      />
    )
  }
  if (loading && empty) {
    return (
      <p role="status" className="py-16 text-center text-[13px] text-[var(--text-secondary)]">
        {loadingLabel ?? s.loading}
      </p>
    )
  }
  if (empty && emptyTitle) {
    return (
      <ContentUnavailable
        icon={emptyIcon}
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    )
  }
  return <>{children}</>
}

interface ErrorBoundaryState {
  error: Error | null
}

/** Root-level React ErrorBoundary preventing unhandled render errors from white-screening the window. */
export class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  render() {
    if (!this.state.error) return this.props.children
    const s = stateMessages[stateLocale()]
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <ContentUnavailable
          title={s.crashTitle}
          description={this.state.error.message || s.crashDescription}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => window.location.reload()}
            >
              {s.reloadApp}
            </Button>
          }
        />
      </div>
    )
  }
}
