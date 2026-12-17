import * as React from 'react'
import {
  Brain,
  ChatCircle,
  CheckCircle,
  Cpu,
  Files,
  FileText,
  FolderSimple,
  GearSix,
  Lightning,
  MagnifyingGlass,
  PaperPlaneTilt,
  Sparkle,
  Target,
  X,
} from '@phosphor-icons/react'
import { Input } from '@/components/ui/input'
import { Sheet } from '@/components/ui/sheet'
import { fetchMatters, type Matter } from '@/lib/matters-api'
import type { ArtifactRecord, GatewayStatusSnapshot } from '@/lib/gateway'
import type { PrimaryView } from '@/components/nav/PrimaryNav'
import type { ColorMode } from '@/components/settings/SettingsView'
import { cn } from '@/lib/utils'
import { commandLocale, commandMessages } from './command-text'
import { filterCommandItems, type CommandGroup, type CommandItem } from './command-search'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  connected: boolean
  notesMounted: boolean
  dnd: boolean
  colorMode: ColorMode
  gatewayStatus: GatewayStatusSnapshot | null
  artifacts: ArtifactRecord[]
  onSelectView: (view: PrimaryView) => void
  onNavigateUri: (uri: string) => void
  onChangeColorMode: (mode: ColorMode) => void
  onToggleDnd: () => void
  onToggleInspector: () => void
  onOpenSkill: (name: string) => void
  onOpenFeedback: () => void
  onSendMessage: (text: string) => void
}

const GROUP_ORDER: CommandGroup[] = ['nav', 'matters', 'files', 'skills', 'actions']

function splitKw(raw: string): string[] {
  return raw.split(/\s+/).filter(Boolean)
}

function ItemIcon({ item, active }: { item: CommandItem; active: boolean }) {
  const base = 'h-[16px] w-[16px] shrink-0 transition-colors'
  const color = active
    ? 'text-[var(--text-primary)]'
    : item.id === 'nav:chat' || item.id === 'action:send'
      ? 'text-[var(--accent-primary)]'
      : item.group === 'matters' || item.id === 'nav:goals'
        ? 'text-[var(--status-success)]'
        : 'text-[var(--text-secondary)]'
  const cls = cn(base, color)
  const weight = active ? 'fill' : 'regular'

  if (item.id === 'action:send') return <PaperPlaneTilt className={cls} weight={weight} />
  if (item.id === 'nav:feed') return <Sparkle className={cls} weight={weight} />
  if (item.id === 'nav:goals') return <Target className={cls} weight={weight} />
  if (item.id === 'nav:files') return <Files className={cls} weight={weight} />
  if (item.id === 'nav:notes') return <FolderSimple className={cls} weight={weight} />
  if (item.id.startsWith('nav:settings')) return <GearSix className={cls} weight={weight} />
  if (item.id === 'nav:memory' || item.id.startsWith('mem:')) return <Brain className={cls} weight={weight} />
  if (item.id === 'nav:agents') return <Cpu className={cls} weight={weight} />
  if (item.group === 'matters') return <CheckCircle className={cls} weight={weight} />
  if (item.group === 'files') return <FileText className={cls} weight={weight} />
  if (item.group === 'skills') return <Sparkle className={cls} weight={weight} />
  if (item.group === 'actions') return <Lightning className={cls} weight={weight} />
  return <ChatCircle className={cls} weight={weight} />
}

export function CommandPalette({
  open,
  onClose,
  connected,
  notesMounted,
  dnd,
  colorMode,
  gatewayStatus,
  artifacts,
  onSelectView,
  onNavigateUri,
  onChangeColorMode,
  onToggleDnd,
  onToggleInspector,
  onOpenSkill,
  onOpenFeedback,
  onSendMessage,
}: CommandPaletteProps) {
  const t = commandMessages[commandLocale()]
  const [query, setQuery] = React.useState('')
  const [activeIndex, setActiveIndex] = React.useState(0)
  const [matters, setMatters] = React.useState<Matter[]>([])
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const listRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIndex(0)
    requestAnimationFrame(() => inputRef.current?.focus())
    if (!connected) return
    let cancelled = false
    void fetchMatters()
      .then((res) => {
        if (!cancelled) setMatters(res.matters.filter((m) => m.status === 'active'))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, connected])

  const allItems = React.useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      { id: 'nav:chat', group: 'nav', title: t.navChat, shortcut: '⌘1', keywords: splitKw(t.kwChat), run: () => onSelectView('chat') },
      { id: 'nav:feed', group: 'nav', title: t.navFeed, shortcut: '⌘2', keywords: splitKw(t.kwFeed), run: () => onSelectView('feed') },
      { id: 'nav:goals', group: 'nav', title: t.navMatters, shortcut: '⌘3', keywords: splitKw(t.kwMatters), run: () => onSelectView('goals') },
      { id: 'nav:files', group: 'nav', title: t.navFiles, shortcut: '⌘4', keywords: splitKw(t.kwFiles), run: () => onSelectView('files') },
    ]
    if (notesMounted) {
      items.push({ id: 'nav:notes', group: 'nav', title: t.navNotes, keywords: splitKw(t.kwNotes), run: () => onSelectView('notes') })
    }
    items.push(
      { id: 'nav:memory', group: 'nav', title: t.navMemory, shortcut: '⌘5', keywords: splitKw(t.kwMemory), run: () => onSelectView('memory') },
      { id: 'nav:agents', group: 'nav', title: t.navAgents, shortcut: '⌘6', keywords: splitKw(t.kwAgents), run: () => onSelectView('agents') },
      { id: 'nav:settings', group: 'nav', title: t.navSettings, shortcut: '⌘,', keywords: splitKw(t.kwSettings), run: () => onSelectView('settings') },
    )
    const settingsSubItems: CommandItem[] = [
      { id: 'nav:settings:pet', group: 'actions', title: t.navSettingsPet, subtitle: t.navSettings, keywords: splitKw(t.kwPet), run: () => onNavigateUri('whale://settings/channels/pet') },
      { id: 'nav:settings:feishu', group: 'actions', title: t.navSettingsFeishu, subtitle: t.navSettings, keywords: splitKw(t.kwFeishu), run: () => onNavigateUri('whale://settings/channels/feishu') },
      { id: 'nav:settings:model', group: 'actions', title: t.navSettingsModel, subtitle: t.navSettings, keywords: splitKw(t.kwModel), run: () => onNavigateUri('whale://settings/capabilities/model') },
    ]

    for (const m of matters.slice(0, 40)) {
      items.push({
        id: `matter:${m.id}`,
        group: 'matters',
        title: m.title,
        subtitle: m.areas[0] || undefined,
        keywords: m.areas.filter(Boolean),
        run: () => onNavigateUri(`whale://matter/${m.id}`),
      })
    }

    items.push(
      { id: 'mem:MEMORY.md', group: 'files', title: t.memoryHome, keywords: ['memory', 'MEMORY.md'], run: () => onNavigateUri('whale://memory/MEMORY.md') },
      { id: 'mem:self/SELF.md', group: 'files', title: t.memorySelf, keywords: ['self', 'SELF.md'], run: () => onNavigateUri('whale://memory/self/SELF.md') },
    )
    for (const art of artifacts.slice(0, 30)) {
      const name = art.title || art.name || art.path.split('/').pop() || art.path
      items.push({
        id: `file:${art.artifact_id}`,
        group: 'files',
        title: name,
        subtitle: art.path,
        keywords: [art.path],
        run: () => onNavigateUri(`whale://files/artifact/${art.artifact_id}`),
      })
    }

    for (const sk of gatewayStatus?.skills ?? []) {
      items.push({
        id: `skill:${sk.name}`,
        group: 'skills',
        title: sk.name,
        subtitle: sk.description || undefined,
        keywords: [sk.description || ''].filter(Boolean),
        run: () => onOpenSkill(sk.name),
      })
    }

    if (colorMode !== 'light') {
      items.push({ id: 'action:theme:light', group: 'actions', title: t.actionThemeLight, keywords: splitKw(t.kwLight), run: () => onChangeColorMode('light') })
    }
    if (colorMode !== 'dark') {
      items.push({ id: 'action:theme:dark', group: 'actions', title: t.actionThemeDark, keywords: splitKw(t.kwDark), run: () => onChangeColorMode('dark') })
    }
    if (colorMode !== 'system') {
      items.push({ id: 'action:theme:system', group: 'actions', title: t.actionThemeSystem, keywords: splitKw(t.kwSystem), run: () => onChangeColorMode('system') })
    }
    items.push(
      { id: 'action:dnd', group: 'actions', title: dnd ? t.actionToggleDndOff : t.actionToggleDndOn, keywords: splitKw(t.kwDnd), run: onToggleDnd },
      { id: 'action:inspector', group: 'actions', title: t.actionToggleInspector, shortcut: '⌘.', keywords: splitKw(t.kwInspector), run: onToggleInspector },
      { id: 'action:feedback', group: 'actions', title: t.actionFeedback, keywords: splitKw(t.kwFeedback), run: onOpenFeedback },
      ...settingsSubItems,
    )

    return items
  }, [
    artifacts,
    colorMode,
    dnd,
    gatewayStatus?.skills,
    matters,
    notesMounted,
    onChangeColorMode,
    onNavigateUri,
    onOpenFeedback,
    onOpenSkill,
    onSelectView,
    onToggleDnd,
    onToggleInspector,
    t,
  ])

  const filtered = React.useMemo(() => {
    const base = filterCommandItems(allItems, query)
    const trimmed = query.trim()
    if (trimmed) {
      base.push({
        id: 'action:send',
        group: 'actions',
        title: t.actionSendToBloo(trimmed),
        shortcut: '↵',
        run: () => {
          onSelectView('chat')
          onSendMessage(trimmed)
        },
      })
    }
    return base
  }, [allItems, onSelectView, onSendMessage, query, t])

  React.useEffect(() => {
    setActiveIndex(0)
  }, [query])

  const clampedIndex = filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1)

  React.useEffect(() => {
    if (!open || !listRef.current) return
    const el = listRef.current.querySelector<HTMLElement>(`[data-cmd-idx="${clampedIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [clampedIndex, open])

  const execute = React.useCallback(
    (item: CommandItem) => {
      onClose()
      item.run()
    },
    [onClose],
  )

  const onKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (filtered.length > 0) setActiveIndex((i) => (i + 1) % filtered.length)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (filtered.length > 0) setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const target = filtered[clampedIndex]
        if (target) execute(target)
      }
    },
    [clampedIndex, execute, filtered],
  )

  if (!open) return null

  const groupLabel: Record<CommandGroup, string> = {
    nav: t.groupNav,
    matters: t.groupMatters,
    files: t.groupFiles,
    skills: t.groupSkills,
    actions: t.groupActions,
  }

  const searching = query.trim().length > 0
  let runningIdx = 0
  let renderedGroupCount = 0

  return (
    <Sheet
      title={t.dialogTitle}
      ariaLabel={t.dialogTitle}
      size="sm"
      placement="top"
      onClose={onClose}
      header={
        <div className="px-2.5 pt-2.5 pb-1.5">
          <div className="flex items-center gap-2 rounded-[10px] bg-[var(--bg-pill)] px-3 py-1.5">
            <MagnifyingGlass className="h-[15px] w-[15px] shrink-0 text-[var(--text-muted)]" />
            <Input
              ref={inputRef}
              variant="inline"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={t.placeholder}
              aria-label={t.placeholder}
              className="h-6 flex-1 text-left text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            {searching && (
              <button
                type="button"
                aria-label={t.clear}
                onClick={() => {
                  setQuery('')
                  inputRef.current?.focus()
                }}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-2.5 w-2.5" weight="bold" />
              </button>
            )}
          </div>
        </div>
      }
    >
      <div ref={listRef} className="max-h-[328px] overflow-y-auto px-2 pb-2 scroll-none">
        {filtered.length === 0 ? (
          <div className="px-4 py-8 text-center text-[13px] text-[var(--text-muted)]">
            {t.empty}
          </div>
        ) : searching ? (
          <div className="space-y-0.5">
            {filtered.map((item, idx) => (
              <CommandRow
                key={item.id}
                item={item}
                idx={idx}
                active={idx === clampedIndex}
                onHover={() => setActiveIndex(idx)}
                onSelect={() => execute(item)}
              />
            ))}
          </div>
        ) : (
          GROUP_ORDER.map((group) => {
            const bucket = filtered.filter((it) => it.group === group)
            if (bucket.length === 0) return null
            const isFirst = renderedGroupCount++ === 0
            return (
              <div key={group} className={cn(!isFirst && 'mt-1.5 border-t border-[var(--border-hairline)] pt-1.5')}>
                {!isFirst && (
                  <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                    {groupLabel[group]}
                  </div>
                )}
                <div className="space-y-0.5">
                  {bucket.map((item) => {
                    const idx = runningIdx++
                    return (
                      <CommandRow
                        key={item.id}
                        item={item}
                        idx={idx}
                        active={idx === clampedIndex}
                        onHover={() => setActiveIndex(idx)}
                        onSelect={() => execute(item)}
                      />
                    )
                  })}
                </div>
              </div>
            )
          })
        )}
      </div>
    </Sheet>
  )
}

function CommandRow({
  item,
  idx,
  active,
  onHover,
  onSelect,
}: {
  item: CommandItem
  idx: number
  active: boolean
  onHover: () => void
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      data-cmd-idx={idx}
      onMouseEnter={onHover}
      onClick={onSelect}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors duration-75 cursor-pointer text-[var(--text-primary)]',
        active
          ? 'bg-[var(--bg-hover)] ring-1 ring-inset ring-[var(--border-subtle)]'
          : 'hover:bg-[var(--bg-hover)]',
      )}
    >
      <ItemIcon item={item} active={active} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium leading-snug">{item.title}</div>
        {item.subtitle && (
          <div className="truncate text-[11px] leading-snug text-[var(--text-muted)]">
            {item.subtitle}
          </div>
        )}
      </div>
      {item.shortcut && (
        <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
          {item.shortcut}
        </span>
      )}
    </button>
  )
}
