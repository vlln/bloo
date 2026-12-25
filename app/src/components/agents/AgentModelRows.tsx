import * as React from 'react'
import { fetchModelAuth, updateModelAuth, type ModelAuthSnapshot } from '@/lib/gateway'
import { PanelRow } from '@/components/ui/section-panel'
import { Select } from '@/components/ui/select'
import { agentsLocale, agentsMessages } from './agents-text'

/** HEAD's model: the one the host currently answers with, picked from every connected provider. */
export function HeadModelRow({ connected, onToast }: { connected: boolean; onToast: (label: string) => void }) {
  const w = agentsMessages[agentsLocale()]
  const [snapshot, setSnapshot] = React.useState<ModelAuthSnapshot | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void fetchModelAuth(controller.signal)
      .then((next) => { if (!controller.signal.aborted) setSnapshot(next) })
      .catch(() => {})
    return () => controller.abort()
  }, [connected])

  const models = snapshot?.models ?? []
  const value = snapshot?.selection?.provider && snapshot.selection.model
    ? `${snapshot.selection.provider}::${snapshot.selection.model}`
    : ''

  return (
    <PanelRow
      title={w.rowModel}
      subtitle={models.length === 0 && snapshot ? w.modelNone : undefined}
      control={
        models.length > 0 ? (
          <Select
            variant="inline"
            aria-label={w.rowModel}
            disabled={busy}
            value={value}
            options={models.map((m) => ({ value: `${m.provider}::${m.id}`, label: m.label || m.id }))}
            onValueChange={(next) => {
              const sep = next.indexOf('::')
              if (sep <= 0) return
              setBusy(true)
              void updateModelAuth({ action: 'select_model', provider: next.slice(0, sep), model: next.slice(sep + 2) })
                .then((res) => setSnapshot(res))
                .catch((err) => onToast(err instanceof Error ? err.message : String(err)))
                .finally(() => setBusy(false))
            }}
          />
        ) : undefined
      }
    />
  )
}

/** Independent model override for a local built-in Worker preset or background routine agent. */
export function AgentModelRow({
  agentId,
  connected,
  onToast,
}: {
  agentId: string
  connected: boolean
  onToast: (label: string) => void
}) {
  const w = agentsMessages[agentsLocale()]
  const [snapshot, setSnapshot] = React.useState<ModelAuthSnapshot | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void fetchModelAuth(controller.signal)
      .then((next) => { if (!controller.signal.aborted) setSnapshot(next) })
      .catch(() => {})
    return () => controller.abort()
  }, [connected, agentId])

  const override = snapshot?.agentModels?.[agentId] ?? null
  const value = override?.provider && override?.model ? `${override.provider}::${override.model}` : ''
  const options: Array<{ value: string; label: string }> = [{ value: '', label: w.modelFollowHead }]
  for (const m of snapshot?.models ?? []) {
    options.push({ value: `${m.provider}::${m.id}`, label: m.label || m.id })
  }
  if (value && !options.some((o) => o.value === value)) {
    options.push({ value, label: override!.model })
  }

  return (
    <PanelRow
      title={w.rowModel}
      subtitle={snapshot && (snapshot.models?.length ?? 0) === 0 ? w.modelNone : undefined}
      control={
        <Select
          variant="inline"
          aria-label={w.rowModel}
          disabled={!connected || !snapshot || busy}
          value={value}
          options={options}
          onValueChange={(next) => {
            setBusy(true)
            const sep = next.indexOf('::')
            const payload = sep > 0
              ? { action: 'select_agent_model' as const, agentId, provider: next.slice(0, sep), model: next.slice(sep + 2) }
              : { action: 'select_agent_model' as const, agentId, provider: '', model: '' }
            void updateModelAuth(payload)
              .then((res) => {
                setSnapshot(res)
                onToast(w.modelSaved)
              })
              .catch((err) => onToast(err instanceof Error ? err.message : String(err)))
              .finally(() => setBusy(false))
          }}
        />
      }
    />
  )
}
