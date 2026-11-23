import * as React from 'react'
import {
  Activity, ArrowLeft, CalendarClock, ChevronRight, Cpu, Gauge, Globe, Info, KeyRound,
  Link2, Lock, MessageSquare, Monitor, NotebookPen, Server, ShieldCheck,
} from 'lucide-react'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FeishuSetupPanel } from '@/components/work/FeishuSetupPanel'
import { MemoryEntries } from '@/components/work/MemoryEntries'
import { setConfirmationPreference, workKey, type ConfirmationCategory, type TaskSummary, type WorkModeState, type WorkSettings } from '@/lib/gateway'
import { cn } from '@/lib/utils'
import { UsageStats } from './UsageStats'
import { extensionDetails } from './extension-text'
import { UsageRows, useUsages } from './UsageList'
import { usageLocale, usageMessages } from './usage-list-text'
import { MemoryFiles } from './MemoryFiles'
import { filesLocale, filesMessages } from './memory-files-text'

export type SettingsPage = 'settings' | 'channels' | 'connections' | 'schedules' | 'secrets' | 'memory' | 'limits' | 'statistics' | 'confirmations'

const groups = [
  { label: '接入', pages: [
    { id: 'channels', label: '渠道', detail: '网页、桌面和飞书', icon: MessageSquare },
  ] },
  { label: '工具', pages: [
    { id: 'connections', label: '连接', detail: 'Worker、MCP 和技能', icon: Link2 },
    { id: 'schedules', label: '定时任务', detail: '内置的和她自己写的用法，可停用和回滚', icon: CalendarClock },
    { id: 'secrets', label: '密钥', detail: '工作面板访问密钥', icon: KeyRound },
  ] },
  { label: '行为', pages: [
    { id: 'confirmations', label: '操作确认', detail: '控制哪些不可逆操作每次都要确认', icon: ShieldCheck },
    { id: 'memory', label: '记忆', detail: '事实、文件和夜间整理', icon: NotebookPen },
    { id: 'limits', label: '用量限制', detail: '派发并发和操作超时', icon: Gauge },
    { id: 'statistics', label: '统计', detail: 'Worker 回合和已记录 token', icon: Activity },
  ] },
] as const

const row = 'list-row-surface rounded-[14px] p-3'
const subtle = 'text-[var(--text-secondary)]'
const tile = 'h-7 w-7 shrink-0 rounded-[9px] flex items-center justify-center bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hairline)]'
const groupTitle = 'px-1.5 text-[11px] font-medium tracking-wide text-[var(--text-secondary)]'

interface SettingsPanelProps {
  page: SettingsPage
  navigate: (page: SettingsPage) => void
  state: WorkModeState | null
  tasks: TaskSummary[]
  hostSettings: WorkSettings | null
  hostStatus: string | null
  usageStatus: string | null
  highlightedItemId?: string | null
  memoryRefresh: number
  locate: (taskId: string, cardId?: string) => void
  onSetWorkKey: (key: string) => void
}

export function SettingsPanel({
  page, navigate, state, tasks, hostSettings, hostStatus, usageStatus, highlightedItemId, memoryRefresh, locate, onSetWorkKey,
}: SettingsPanelProps) {
  const routines = useUsages(page === 'schedules' && !hostStatus)
  const usageWords = usageMessages[usageLocale()]
  const group = groups.find(({ pages }) => pages.some(({ id }) => id === page))
  const active = group?.pages.find(({ id }) => id === page)
  if (!active) return (
    <nav aria-label="设置分组" className="space-y-5">
      {groups.map(({ label, pages }) => (
        <section key={label} aria-label={label} className="space-y-1.5">
          <h2 className={groupTitle}>{label}</h2>
          <div className="list-row-surface rounded-[14px] overflow-hidden divide-y divide-[var(--border-hairline)]">
            {pages.map(({ id, label: title, detail, icon: Icon }) => (
              <button type="button" key={id} onClick={() => navigate(id)}
                className="group w-full flex items-center gap-3 px-3 py-2.5 text-left cursor-pointer transition-colors duration-[var(--duration-press)] hover:bg-[var(--bg-surface-hover)] focus-visible:outline-none focus-visible:bg-[var(--bg-surface-hover)]">
                <span className={tile}><Icon aria-hidden="true" className="h-3.5 w-3.5" /></span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] font-medium text-[var(--text-primary)]">{title}</span>
                  <span className={cn('block text-[11px] leading-snug truncate', subtle)}>{detail}</span>
                </span>
                <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5" />
              </button>
            ))}
          </div>
        </section>
      ))}
    </nav>
  )

  const availableSettings = hostStatus ? null : hostSettings
  const workerLimits = availableSettings?.workerLimits
  const extensions = [...new Map(
    [...(state?.extensions ?? []), ...(availableSettings?.extensions ?? [])].map((entry) => [entry.id, entry]),
  ).values()]
  const connections = extensions.filter(({ kind }) => kind !== 'trigger')
  // A trigger that belongs to a usage is shown once, in the usage list; only the rest stay in the read-only list.
  const owned = new Set((routines.usages ?? []).map((usage) => usage.trigger?.id))
  const otherTriggers = extensions.filter(({ kind, id }) => kind === 'trigger' && !owned.has(id))
  return (
    <section aria-label={active.label} className="space-y-3">
      <Button variant="ghost" size="sm" className="gap-1.5 px-2 -ml-1" onClick={() => navigate('settings')}>
        <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />全部设置
      </Button>
      <header className="flex items-center gap-2.5 px-1 pb-1">
        <span className={cn(tile, 'h-9 w-9 rounded-[11px]')}><active.icon aria-hidden="true" className="h-4 w-4" /></span>
        <div className="min-w-0">
          <p className={cn('text-[11px] leading-tight', subtle)}>{group?.label}</p>
          <h2 className="text-[15px] font-semibold leading-snug text-[var(--text-primary)]">{active.label}</h2>
        </div>
      </header>
      {page === 'channels' && (
        <>
          <FeishuSetupPanel onSetWorkKey={onSetWorkKey} />
          {(state?.runtime.surfaces ?? []).filter(({ id }) => id !== 'im:feishu').map((surface) => {
            const Icon = surface.kind === 'im' ? MessageSquare : surface.kind === 'web' ? Globe : Monitor
            return <div key={surface.id} className={cn(row, 'flex items-center gap-2.5 text-xs')}>
              <span className={tile}><Icon className="h-3.5 w-3.5" /></span>
              <span className="flex-1 text-[13px] font-medium">{surface.name || surface.id}</span>
              <Badge tone={surface.current ? 'accent' : surface.status === 'online' ? 'success' : 'neutral'}>
                {surface.current ? '当前' : surface.status === 'online' ? '在线' : surface.status === 'idle' ? '空闲' : '离线'}</Badge>
            </div>
          })}
        </>
      )}
      {page === 'connections' && (
        <>
          <p className={cn('flex items-start gap-1.5 px-1 text-xs leading-relaxed', subtle)}>
            <Lock aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
            <span>这些连接由宿主管理，这里只读。新的授权请求会以确认卡片出现在对话里，在那里确认或拒绝。</span>
          </p>
          {hostStatus && <SettingsNote>{hostStatus}</SettingsNote>}
          {!!(availableSettings?.drivers.length || availableSettings?.pairedHosts.length) && (
            <dl className={cn(row, 'flex items-start gap-2.5 text-xs')}>
              <span className={tile}><Server aria-hidden="true" className="h-3.5 w-3.5" /></span>
              <div className="min-w-0 flex-1 space-y-1">
                {!!availableSettings.drivers.length && <div className="flex gap-2">
                  <dt className={cn('shrink-0', subtle)}>已注册 Worker 驱动</dt><dd className="min-w-0 break-words font-medium">{availableSettings.drivers.join('、')}</dd></div>}
                {!!availableSettings.pairedHosts.length && <div className="flex gap-2">
                  <dt className={cn('shrink-0', subtle)}>已配对 DSH 宿主</dt><dd className="min-w-0 break-words font-medium">{availableSettings.pairedHosts.join('、')}</dd></div>}
              </div>
            </dl>
          )}
          {!!state?.runtime.workers?.length && <h3 className={groupTitle}>Worker</h3>}
          {(state?.runtime.workers ?? []).map((worker) => (
            <div key={worker.id} className={cn(row, 'flex items-center gap-2.5', highlightedItemId === worker.id && 'ring-1 ring-[var(--accent-primary)]')}>
              <span className={tile}><Cpu className="h-3.5 w-3.5" /></span>
              <div className="min-w-0 flex-1 break-words text-xs">
                <strong className="text-[13px] font-medium">{worker.name || worker.id}</strong>
                <p className={cn('truncate', subtle)}>{worker.isDefault && '默认 · '}{worker.currentTask || worker.kind}</p>
              </div>
              <Badge tone={!worker.enabled ? 'neutral' : worker.status === 'busy' ? 'accent' : worker.status === 'idle' ? 'success' : 'neutral'} className="shrink-0">
                {!worker.enabled ? '停用' : worker.status === 'busy' ? '工作中' : worker.status === 'idle' ? '空闲' : '离线'}
              </Badge>
            </div>
          ))}
          {!!connections.length && <h3 className={groupTitle}>能力与授权</h3>}
          <ExtensionList entries={connections} highlightedItemId={highlightedItemId} />
          {availableSettings && !(state?.runtime.workers?.length || connections.length ||
            availableSettings.drivers.length || availableSettings.pairedHosts.length) && <SettingsNote>暂无已配置的连接</SettingsNote>}
        </>
      )}
      {page === 'schedules' && (
        <>
          <p className={cn('px-1 text-xs leading-relaxed', subtle)}>{usageWords.intro}</p>
          {hostStatus ? <SettingsNote>{hostStatus}</SettingsNote>
            : routines.status ? <SettingsNote>{routines.status}</SettingsNote>
            : !routines.usages ? <SettingsNote>{usageWords.loading}</SettingsNote>
            : routines.usages.length ? <UsageRows usages={routines.usages} busy={routines.busy} failure={routines.failure} onChange={routines.change} />
            : <SettingsNote>{usageWords.empty}</SettingsNote>}
          {(hostStatus || routines.status || routines.usages) && otherTriggers.length > 0 && (
            <>
              <h3 className={groupTitle}>{usageWords.otherTriggers}</h3>
              <p className={cn('px-1 text-xs leading-relaxed', subtle)}>{usageWords.otherTriggersNote}</p>
              <ExtensionList entries={otherTriggers} />
            </>
          )}
        </>
      )}
      {page === 'secrets' && <AccessKey onSetWorkKey={onSetWorkKey} />}
      {page === 'memory' && <MemorySettings dreams={state?.dreams} refresh={memoryRefresh} locate={locate} />}
      {page === 'confirmations' && (availableSettings?.confirmations
        ? <ConfirmationPreferences settings={availableSettings.confirmations} />
        : <SettingsNote>{hostStatus || '宿主没有提供确认设置'}</SettingsNote>)}
      {page === 'limits' && (
        <>
          {!workerLimits ? <SettingsNote>{hostStatus || '宿主没有提供派发限制'}</SettingsNote> : (
            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div className={row}><dt className={subtle}>未完成工单派发上限</dt><dd className="mt-1 text-[18px] font-semibold tabular-nums">{workerLimits.maxConcurrent} 个</dd></div>
              <div className={row}><dt className={subtle}>单次远端操作超时</dt><dd className="mt-1 text-[18px] font-semibold tabular-nums">{workerLimits.dispatchTimeoutMs.toLocaleString()} ms</dd></div>
            </dl>
          )}
          <p className={cn('px-1 text-xs leading-relaxed', subtle)}>超出并发上限的工单排队。限制由宿主配置；目前没有自动 token 或费用预算。</p>
        </>
      )}
      {page === 'statistics' && (usageStatus
        ? <SettingsNote>{usageStatus}</SettingsNote>
        : <UsageStats tasks={tasks} />)}
    </section>
  )
}

const confirmationLabels: Record<ConfirmationCategory, string> = {
  work_stop: '停止 Worker 执行',
  send_message: '发送外部消息',
  'promise.withdraw': '撤回承诺',
  'remember.revoke': '撤回用户提供的记忆',
}

const confirmationHints: Record<ConfirmationCategory, string> = {
  work_stop: '终止正在执行任务的 Worker',
  send_message: '向钉钉等外部渠道发出消息',
  'promise.withdraw': '撤回已经对你做出的交付承诺',
  'remember.revoke': '撤回你亲口确认过的记忆',
}

function ConfirmationPreferences({ settings }: { settings: Record<ConfirmationCategory, boolean> }) {
  const [values, setValues] = React.useState(settings)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState('')
  return (
    <div className="space-y-2 text-xs">
      <p className={cn('px-1 leading-relaxed', subtle)}>打开开关的操作以后会直接执行，不再出确认卡。能力授权始终需要在对话里确认，不能在这里关闭。</p>
      <div className="list-row-surface rounded-[14px] overflow-hidden divide-y divide-[var(--border-hairline)]">
        {(Object.keys(confirmationLabels) as ConfirmationCategory[]).map((category) => (
          <label key={category} className="flex items-center gap-3 px-3 py-2.5 cursor-pointer">
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium text-[var(--text-primary)]">{confirmationLabels[category]}</span>
              <span className={cn('block text-[11px] leading-snug', subtle)}>{confirmationHints[category]} · {values[category] ? '以后不用确认' : '每次都确认'}</span>
            </span>
            <input type="checkbox" role="switch" aria-label={`${confirmationLabels[category]}：以后不用确认`} className="peer sr-only"
              checked={values[category]} disabled={saving} onChange={(event) => {
                setSaving(true)
                setError('')
                void setConfirmationPreference(category, event.target.checked)
                  .then(({ confirmations }) => setValues(confirmations))
                  .catch((error) => setError(error.message))
                  .finally(() => setSaving(false))
              }} />
            <span aria-hidden="true" className={cn(
              'relative h-5 w-9 shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-track)] transition-colors duration-150',
              'after:absolute after:left-0.5 after:top-1/2 after:h-4 after:w-4 after:-translate-y-1/2 after:rounded-full after:bg-white after:shadow-[var(--shadow-control)] after:transition-transform after:duration-150',
              'peer-checked:bg-[var(--accent-primary)] peer-checked:after:translate-x-[15px] peer-disabled:opacity-50',
              'peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent-soft)]',
            )} />
          </label>
        ))}
      </div>
      {error && <p role="alert" className="px-1 text-[var(--status-danger)]">{error}</p>}
    </div>
  )
}

function SettingsNote({ children }: { children: React.ReactNode }) {
  return (
    <p className={cn(row, 'flex items-start gap-2 text-xs leading-relaxed', subtle)}>
      <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" /><span className="min-w-0">{children}</span>
    </p>
  )
}

const STATUS_TONE: Record<string, BadgeProps['tone']> = { proposed: 'warning', approved: 'accent', active: 'success' }

/** Read-only by design: grants are approved, rejected and revoked through host confirmations, never from this list. */
function ExtensionList({ entries, highlightedItemId }: { entries: WorkModeState['extensions']; highlightedItemId?: string | null }) {
  if (!entries.length) return null
  const locale = typeof navigator !== 'undefined' && navigator.language.startsWith('en') ? 'en' : 'zh'
  return (
    <ul className="space-y-1.5">
      {entries.map((entry) => {
        const [[, status], ...details] = extensionDetails(entry, locale)
        const trigger = entry.kind === 'trigger'
        const summary = [entry.schedule || entry.rule, entry.eventType, entry.description, entry.lastRun].filter(Boolean).join(' · ')
        return (
          <li key={entry.id} className={cn(row, 'text-xs break-words', highlightedItemId === entry.id && 'ring-1 ring-[var(--accent-primary)]')}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <strong className="text-[13px] font-medium text-[var(--text-primary)]">{entry.name || entry.id}</strong>
                <span className={cn('ml-2 text-[11px]', subtle)}>{trigger
                  ? entry.schedule ? '定时' : entry.eventType ? '事件' : '触发器'
                  : entry.kind === 'skill' ? '技能' : entry.kind === 'mcp' || entry.transport === 'mcp' ? 'MCP' : entry.kind}</span>
                {entry.enabled === false && <span className={cn('ml-2', subtle)}>停用</span>}
              </div>
              {!trigger && <Badge tone={STATUS_TONE[entry.status ?? ''] ?? 'neutral'} className="shrink-0">{status}</Badge>}
            </div>
            {summary && <p className={cn('mt-0.5 leading-relaxed', subtle)}>{summary}</p>}
            {!trigger && (
              <dl className="mt-2 pt-2 border-t border-[var(--border-hairline)] grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-3 text-[11px]">
                {details.map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-[var(--text-muted)]">{label}</dt><dd className="min-w-0 break-words text-[var(--text-primary)]">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function AccessKey({ onSetWorkKey }: Pick<SettingsPanelProps, 'onSetWorkKey'>) {
  const [configured, setConfigured] = React.useState(() => Boolean(workKey()))
  const [draft, setDraft] = React.useState('')
  return (
    <div className={cn(row, 'space-y-2.5 text-xs')}>
      <p className="text-[13px] font-medium">工作面板访问密钥</p>
      <p role="status" className={subtle}>{configured ? '本标签页已保存，不回显' : '本标签页未保存密钥'}</p>
      <form className="flex items-center gap-2" onSubmit={(event) => {
        event.preventDefault()
        if (!draft.trim()) return
        onSetWorkKey(draft)
        setConfigured(true)
        setDraft('')
      }}>
        <input type="password" aria-label="工作面板访问密钥" autoComplete="off" required value={draft}
          className="min-w-0 flex-1 h-8 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2.5 text-[12px] outline-none focus:border-[var(--accent-primary)]"
          onChange={(event) => setDraft(event.target.value)} />
        <Button type="submit" variant="primary">{configured ? '更换' : '保存'}</Button>
      </form>
      {configured && <Button size="sm" variant="ghost" onClick={() => {
        onSetWorkKey('')
        setDraft('')
        setConfigured(false)
      }}>移除此标签页的密钥</Button>}
      <p className={subtle}>飞书应用凭证仍在「接入 → 渠道」管理，不会显示在这里。</p>
    </div>
  )
}

function MemorySettings({ dreams, refresh, locate }: { dreams?: string[]; refresh: number; locate: SettingsPanelProps['locate'] }) {
  const [view, setView] = React.useState<'facts' | 'files' | 'dreams'>('facts')
  // A file edit changes the facts list, so that list is read again when he goes back to it.
  const [edits, setEdits] = React.useState(0)
  const words = filesMessages[filesLocale()]
  return (
    <div className="space-y-3">
      <div className="inline-flex p-1 rounded-[9px] bg-[var(--bg-track)]">
        {([['事实', 'facts'], [words.tab, 'files'], ['夜间整理', 'dreams']] as const).map(([label, selected]) => (
          <button key={selected} type="button" aria-pressed={view === selected} onClick={() => setView(selected)}
            className={cn('px-3 h-6 rounded-[6px] text-xs cursor-pointer', view === selected ? 'control-white-surface' : subtle)}>
            {label}
          </button>
        ))}
      </div>
      {view === 'facts' ? <MemoryEntries refresh={refresh + edits} locate={locate} />
        : view === 'files' ? <MemoryFiles refresh={refresh} onSaved={() => setEdits((value) => value + 1)} />
        : dreams?.length
          ? <ul className="space-y-2">{dreams.map((line, index) => <li key={index} className={cn(row, 'text-xs')}>{line}</li>)}</ul>
          : <SettingsNote>暂无夜间整理摘要</SettingsNote>}
    </div>
  )
}
