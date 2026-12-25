import * as React from 'react'
import { Cpu, Trash as Trash2 } from '@phosphor-icons/react'
import {
  approveWorkerDriver,
  probeWorkerDriver,
  removeWorkerDriver,
  saveWorkerDriver,
  setWorkerDriverModel,
  toggleWorkerDriver,
  type WorkerDriverRecord,
  type WorkerProbeResult,
} from '@/shared/api/extensions'
import { Button, IconAction } from '@/components/ui/button'
import { IconTile } from '@/components/ui/icon-tile'
import { Input } from '@/components/ui/input'
import { PanelRow, SectionPanel } from '@/components/ui/section-panel'
import { Select } from '@/components/ui/select'
import { StatusDot } from '@/components/ui/status-dot'
import { Switch } from '@/components/ui/switch'
import { UI_ROW_PLACEHOLDER } from '@/components/ui/typography'
import { AgentModelRow } from './AgentModelRows'
import { agentsLocale, agentsMessages } from './agents-text'

type Words = (typeof agentsMessages)[keyof typeof agentsMessages]

export function workerStatus(driver: WorkerDriverRecord | undefined, w: Words): { tone: 'success' | 'warning' | 'danger' | 'neutral'; label: string } {
  if (!driver) return { tone: 'success', label: w.workerReady }
  if (driver.tampered) return { tone: 'warning', label: w.workerChanged }
  if (driver.error || driver.status === 'error') return { tone: 'danger', label: driver.error || w.workerError }
  if (!driver.approved) return { tone: 'warning', label: w.workerPending }
  if (!driver.enabled) return { tone: 'neutral', label: w.workerOff }
  if (driver.status === 'unavailable') return { tone: 'neutral', label: w.workerMissing }
  return { tone: 'success', label: w.workerReady }
}

/** Worker types the owner has registered, plus the inline form that registers another one. */
export function WorkerAddRow({ connected, onSaved }: { connected: boolean; onSaved: () => void }) {
  const w = agentsMessages[agentsLocale()]
  const [adding, setAdding] = React.useState(false)
  const [id, setId] = React.useState('')
  const [name, setName] = React.useState('')
  const [cmdLine, setCmdLine] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  if (!adding) {
    return (
      <PanelRow
        title={<span className={UI_ROW_PLACEHOLDER}>{w.workerAdd}</span>}
        control={<Button size="sm" variant="secondary" disabled={!connected} onClick={() => setAdding(true)}>{w.workerAddButton}</Button>}
      />
    )
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const parts = cmdLine.trim().split(/\s+/).filter(Boolean)
    if (!id.trim() || parts.length === 0) return
    setBusy(true)
    setError(null)
    try {
      await saveWorkerDriver({ id: id.trim(), name: name.trim() || id.trim(), command: parts[0], args: parts.slice(1) })
      setAdding(false)
      setId('')
      setName('')
      setCmdLine('')
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="divide-y divide-[var(--border-hairline)]">
      <PanelRow title={w.workerIdPlaceholder} control={<Input variant="inline" value={id} onChange={(e) => setId(e.target.value)} placeholder={w.workerIdPlaceholder} className="w-52" />} />
      <PanelRow title={w.workerNamePlaceholder} control={<Input variant="inline" value={name} onChange={(e) => setName(e.target.value)} placeholder={w.workerNamePlaceholder} className="w-52" />} />
      <PanelRow title={w.workerCmdPlaceholder} control={<Input variant="inline" value={cmdLine} onChange={(e) => setCmdLine(e.target.value)} placeholder={w.workerCmdPlaceholder} className="w-64" />} />
      {error && <div className="px-4 py-2 text-[12px] text-[var(--status-danger)]">{error}</div>}
      <div className="flex items-center justify-end gap-2 px-3.5 py-2.5">
        <Button size="sm" variant="ghost" type="button" onClick={() => setAdding(false)}>{w.cancel}</Button>
        <Button size="sm" variant="primary" type="submit" disabled={busy || !id.trim() || !cmdLine.trim()}>{w.save}</Button>
      </div>
    </form>
  )
}

/** One Worker type: its state, preferred model (declared properties) and, for added ones, approval and removal. */
export function WorkerTypeDetail({ typeId, driver, connected, onChanged, onRemoved, onToast }: {
  typeId: string
  driver: WorkerDriverRecord | undefined
  connected: boolean
  onChanged: () => void
  onRemoved: () => void
  onToast: (label: string) => void
}) {
  const w = agentsMessages[agentsLocale()]
  const [probe, setProbe] = React.useState<WorkerProbeResult | null>(null)
  const [probing, setProbing] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const status = workerStatus(driver, w)
  const usable = Boolean(driver?.approved && driver.enabled && driver.binPath)

  const runProbe = React.useCallback(async () => {
    if (!driver) return
    setProbing(true)
    try {
      const res = await probeWorkerDriver(driver.id)
      setProbe(res.result ?? { ok: false, error: w.workerError })
    } catch (err) {
      setProbe({ ok: false, error: err instanceof Error ? err.message : String(err) })
    } finally {
      setProbing(false)
    }
  }, [driver?.id, w.workerError]) // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (usable && connected) void runProbe()
  }, [usable, connected, runProbe])

  const act = (job: Promise<unknown>) => {
    setBusy(true)
    return job.then(onChanged).catch((err) => onToast(err instanceof Error ? err.message : String(err))).finally(() => setBusy(false))
  }

  const current = driver?.defaultModel ?? ''
  const options = [{ value: '', label: w.modelDefault }]
  for (const m of probe?.models ?? []) options.push({ value: m.value, label: m.name })
  if (current && !options.some((o) => o.value === current)) options.push({ value: current, label: current })

  return (
    <div className="space-y-6">
      <SectionPanel title={w.sectionStatus}>
        <PanelRow
          icon={<IconTile tone="purple"><Cpu /></IconTile>}
          title={driver?.name || typeId}
          subtitle={<StatusDot tone={status.tone} pulse={probing}>{status.label}</StatusDot>}
          control={
            driver && !driver.builtin && !driver.approved && !driver.error ? (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(approveWorkerDriver(driver.id, true))}>{w.workerApprove}</Button>
            ) : driver?.approved ? (
              <Button size="sm" variant="secondary" disabled={probing || !driver.binPath} onClick={() => void runProbe()}>{w.workerTest}</Button>
            ) : undefined
          }
        />
        {probe && !probe.ok && probe.error && <div className="px-4 py-2 text-[12px] text-[var(--status-danger)]">{probe.error}</div>}
        {probe?.ok && probe.agentInfo?.name && (
          <PanelRow title={w.rowVersion} trailingText={`${probe.agentInfo.name}${probe.agentInfo.version ? ` ${probe.agentInfo.version}` : ''}`} />
        )}
        {driver && !driver.builtin && driver.approved && (
          <PanelRow
            title={w.workerEnabled}
            control={<Switch checked={driver.enabled} aria-label={driver.name || driver.id} onCheckedChange={(checked) => void act(toggleWorkerDriver(driver.id, checked))} />}
          />
        )}
      </SectionPanel>

      <SectionPanel title={w.rowModel}>
        {driver ? (
          <PanelRow
            title={w.rowModel}
            subtitle={usable && !probe && probing ? w.modelLoading : undefined}
            control={
              <Select
                variant="inline"
                aria-label={w.rowModel}
                disabled={busy || !usable}
                value={current}
                options={options}
                onValueChange={(next) => void act(setWorkerDriverModel(driver.id, next)).then(() => onToast(w.modelSaved))}
              />
            }
          />
        ) : (
          <AgentModelRow agentId={typeId} connected={connected} onToast={onToast} />
        )}
      </SectionPanel>

      {driver && !driver.builtin && (
        <SectionPanel>
          <PanelRow
            title={w.workerRemove}
            control={
              <IconAction size="md" tone="danger" label={w.workerRemove} disabled={busy} onClick={() => void removeWorkerDriver(driver.id).then(onRemoved).catch((err) => onToast(err instanceof Error ? err.message : String(err)))}>
                <Trash2 className="h-3.5 w-3.5" />
              </IconAction>
            }
          />
        </SectionPanel>
      )}
    </div>
  )
}
