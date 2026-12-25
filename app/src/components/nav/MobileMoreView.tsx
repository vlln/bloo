import {
  BookOpen,
  Brain,
  Files,
  Pulse,
  GearSix as Settings,
} from '@phosphor-icons/react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { Avatar } from '@/components/ui/avatar'
import { IconTile } from '@/components/ui/icon-tile'
import { PageShell } from '@/components/ui/page-shell'
import { PanelRow, SectionPanel } from '@/components/ui/section-panel'
import { StatusDot } from '@/components/ui/status-dot'
import { Switch } from '@/components/ui/switch'
import type { PrimaryView } from './PrimaryNav'
import { navLocale, navMessages } from './nav-text'

interface MobileMoreViewProps {
  personaName: string
  connected: boolean
  hasNotes: boolean
  hasRunningAgents: boolean
  dnd: boolean
  onToggleDnd: () => void
  onOpenView: (view: PrimaryView) => void
}

export function MobileMoreView({
  personaName,
  connected,
  hasNotes,
  hasRunningAgents,
  dnd,
  onToggleDnd,
  onOpenView,
}: MobileMoreViewProps) {
  const t = navMessages[navLocale()]

  return (
    <PageShell
      title={t.more}
      contentClassName="space-y-6 pb-8"
    >
      <div className="flex items-center gap-3 px-1">
        <Avatar src={whaleAvatarUrl} size="md" alt={personaName} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[16px] font-semibold text-[var(--text-primary)]">{personaName}</div>
          <StatusDot tone={connected ? 'success' : 'warning'}>
            {connected ? t.online : t.offline}
          </StatusDot>
        </div>
      </div>

      <SectionPanel>
        <PanelRow
          title={t.dndLabel}
          className="min-h-[48px]"
          control={
            <Switch
              checked={dnd}
              aria-label={t.dndLabel}
              onCheckedChange={onToggleDnd}
            />
          }
        />
      </SectionPanel>

      <SectionPanel>
        <PanelRow
          icon={<IconTile tone="green"><Brain /></IconTile>}
          title={t.memory}
          className="min-h-[48px]"
          onClick={() => onOpenView('memory')}
        />
        <PanelRow
          icon={<IconTile tone="neutral"><Pulse /></IconTile>}
          title={t.agents}
          subtitle={hasRunningAgents ? <StatusDot tone="accent">{t.online}</StatusDot> : undefined}
          className="min-h-[48px]"
          onClick={() => onOpenView('agents')}
        />
        <PanelRow
          icon={<IconTile tone="teal"><Files /></IconTile>}
          title={t.files}
          className="min-h-[48px]"
          onClick={() => onOpenView('files')}
        />
        {hasNotes && (
          <PanelRow
            icon={<IconTile tone="neutral"><BookOpen /></IconTile>}
            title={t.notes}
            className="min-h-[48px]"
            onClick={() => onOpenView('notes')}
          />
        )}
        <PanelRow
          icon={<IconTile tone="blue"><Settings /></IconTile>}
          title={t.settings}
          className="min-h-[48px]"
          onClick={() => onOpenView('settings')}
        />
      </SectionPanel>
    </PageShell>
  )
}
