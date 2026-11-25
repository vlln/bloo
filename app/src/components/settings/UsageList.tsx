import * as React from 'react'
import { CircleAlert, Clock, History, PencilLine, Package, Zap } from 'lucide-react'
import { changeUsage, fetchUsages, type UsageRecord } from '@/lib/gateway'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import {
  describeLastRun, describeWhen, usageLocale, usageMessages, usageState, usageSwitch, type UsageLocale, type UsageState,
} from './usage-list-text'

const subtle = 'text-[var(--text-secondary)]'
const TONE: Record<UsageState, BadgeProps['tone']> = {
  active: 'success', trial: 'accent', disabled: 'neutral', draft: 'neutral', checking: 'warning', blocked: 'warning', rejected: 'danger',
  awaiting: 'warning', revoked: 'neutral', paused: 'warning', invalid: 'danger',
}

export type UsageChange = Parameters<typeof changeUsage>[0]

/** Reads the usage list while `enabled`, keeps next-run times fresh, and applies one change at a time. */
export function useUsages(enabled: boolean) {
  const [usages, setUsages] = React.useState<UsageRecord[] | null>(null)
  const [status, setStatus] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [failure, setFailure] = React.useState<{ id: string; message: string } | null>(null)
  const [tick, setTick] = React.useState(0)
  React.useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const load = () => fetchUsages(controller.signal).then((list) => {
      if (!controller.signal.aborted) { setUsages(list); setStatus(null) }
    }).catch((error) => { if (!controller.signal.aborted) setStatus(error.message) })
    void load()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 15_000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [enabled, tick])
  const usagesRef = React.useRef(usages)
  usagesRef.current = usages
  const change = React.useCallback(async (input: UsageChange) => {
    const isToggle = input.action === 'enable' || input.action === 'disable'
    const snapshot = usagesRef.current
    if (!isToggle) setBusy(input.id)
    setFailure(null)
    if (isToggle) {
      const optimisticState = input.action === 'enable' ? 'active' : 'disabled'
      setUsages((list) =>
        list?.map((usage) =>
          usage.id === input.id
            ? {
                ...usage,
                state: optimisticState,
                trigger: usage.trigger ? { ...usage.trigger, enabled: input.action === 'enable' } : usage.trigger,
              }
            : usage,
        ) ?? list,
      )
    }
    try {
      const next = await changeUsage(input)
      if (next) setUsages((list) => list?.map((usage) => usage.id === next.id ? next : usage) ?? list)
      if (!isToggle) setTick((value) => value + 1)
    } catch (error) {
      if (isToggle && snapshot) setUsages(snapshot)
      setFailure({ id: input.id, message: error instanceof Error ? error.message : String(error) })
    } finally {
      if (!isToggle) setBusy(null)
    }
  }, [])
  return { usages, status, busy, failure, change }
}

export function UsageRows({ usages, busy = null, failure = null, onChange, locale = usageLocale(), now }: {
  usages: UsageRecord[]
  busy?: string | null
  failure?: { id: string; message: string } | null
  onChange: (input: UsageChange) => void
  locale?: UsageLocale
  now?: Date
}) {
  const [choosing, setChoosing] = React.useState<string | null>(null)
  const words = usageMessages[locale]
  return (
    <ul className="divide-y divide-[var(--border-hairline)]">
      {usages.map((usage) => {
        const name = usage.name || usage.id
        const state = usageState(usage)
        const toggle = usageSwitch(usage)
        const when = describeWhen(usage, locale, now)
        const builtIn = usage.source === 'built-in'
        const versions = [...(usage.rollbackTo ?? [])].sort((a, b) => b - a)
        const previous = usage.version ? versions.find((version) => version < usage.version!) : undefined
        const gate = usage.acceptance?.gate
        // The last check that did not let a version in, in the host's own words: it failed, or it could not run.
        const check = usage.acceptance?.lastEval
        const reason = gate?.state === 'blocked' ? { label: words.blocked, version: gate.version, text: gate.reason }
          : !gate && check?.passed === false ? { label: words.rejected, version: check.version, text: check.report?.summary } : null
        const working = busy === usage.id
        const Source = builtIn ? Package : PencilLine
        const When = usage.trigger?.schedule ? Clock : Zap
        return (
          <li key={usage.id} data-usage={usage.id} className="px-3.5 py-2.5 text-xs break-words">
            <div className="flex items-start gap-2.5">
              <div className="min-w-0 flex-1 space-y-1.5">
                <strong className="block text-[13px] font-medium leading-snug text-[var(--text-primary)]">{name}</strong>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={builtIn ? 'neutral' : 'accent'}><Source aria-hidden="true" className="h-3 w-3" />{builtIn ? words.builtIn : words.self}</Badge>
                  <Badge tone={TONE[state]}>{words[state]}</Badge>
                </div>
              </div>
              <Switch className="mt-0.5" checked={toggle === 'disable'} disabled={!toggle || working}
                aria-label={toggle === 'enable' ? words.enable(name) : toggle === 'disable' ? words.disable(name) : words.cannotSwitch}
                onCheckedChange={() => toggle && onChange({ id: usage.id, action: toggle })} />
            </div>
            <dl className={cn('mt-2 space-y-1 leading-relaxed', subtle)}>
              <div className="flex items-start gap-1.5">
                <When aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <dt className="sr-only">{words.next}</dt>
                <dd className="min-w-0">
                  {when.next
                    ? <><span className="text-[var(--text-primary)]">{words.next} <time dateTime={usage.trigger?.nextRunAt}>{when.next}</time></span>{' · '}{when.trigger}</>
                    : usage.trigger && !when.fires ? <>{when.trigger}{' · '}{words.notScheduled}</> : when.trigger}
                </dd>
              </div>
              <div className="flex items-start gap-1.5">
                <History aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <dt className="sr-only">{words.version}</dt>
                <dd className="min-w-0">
                  {usage.version ? `v${usage.version}` : words.draft}
                  {gate && gate.version !== usage.version && ` · v${gate.version} ${words.pendingVersion}`}
                  {usage.trigger?.lastRun && ` · ${words.lastRun} ${describeLastRun(usage.trigger.lastRun, locale, now)}`}
                </dd>
              </div>
              {reason && (
                <div className="flex items-start gap-1.5">
                  <CircleAlert aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  <dt className="sr-only">{reason.label}</dt>
                  <dd className="min-w-0 [overflow-wrap:anywhere]">
                    {reason.version ? `v${reason.version} ` : ''}{reason.label}{reason.text && `${locale === 'zh' ? '：' : ': '}${reason.text}`}
                  </dd>
                </div>
              )}
            </dl>
            {versions.length > 0 && (choosing === usage.id ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={words.rollbackPrompt}>
                <span className={cn('w-full', subtle)}>{words.rollbackPrompt}</span>
                {versions.map((version) => (
                  <Button key={version} size="sm" variant="secondary" disabled={!!busy}
                    onClick={() => { setChoosing(null); onChange({ id: usage.id, action: 'rollback', version }) }}>
                    {words.rollbackTo(version)}
                  </Button>
                ))}
                <Button size="sm" variant="ghost" onClick={() => setChoosing(null)}>{words.cancel}</Button>
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {/* One click undoes her latest version: back to the one that was in effect before it. */}
                {previous !== undefined && (
                  <Button size="sm" variant="secondary" data-undo disabled={!!busy}
                    onClick={() => onChange({ id: usage.id, action: 'rollback', version: previous })}>
                    {words.undoTo(previous)}
                  </Button>
                )}
                {(previous === undefined || versions.length > 1) && (
                  <Button size="sm" variant={previous === undefined ? 'secondary' : 'ghost'} disabled={!!busy} aria-expanded={false} onClick={() => setChoosing(usage.id)}>
                    {previous === undefined ? words.rollback : words.otherVersions}
                  </Button>
                )}
                {working && <span className={subtle} role="status">{words.working}</span>}
              </div>
            ))}
            {!versions.length && working && <p className={cn('mt-2', subtle)} role="status">{words.working}</p>}
            {failure?.id === usage.id && <p role="alert" className="mt-2 text-[var(--status-danger)]">{words.failed}{locale === 'zh' ? '：' : ': '}{failure.message}</p>}
          </li>
        )
      })}
    </ul>
  )
}
