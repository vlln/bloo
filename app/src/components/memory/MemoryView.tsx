import * as React from 'react'
import {
  BookOpen,
  Brain,
  Check,
  CaretLeft as ChevronLeft,
  Copy,
  FileText,
  PencilSimple as Pencil,
  Quotes as Quote,
  FloppyDisk as Save,
  Shield,
  Sparkle as Sparkles,
} from '@phosphor-icons/react'
import {
  fetchMemoryCqrs,
  fetchMemoryCqrsFile,
  fetchPersonaFiles,
  saveMemoryCqrsFile,
  savePersonaFile,
  type MemoryCqrsSnapshot,
  type PersonaFileName,
  type PersonaFilesSnapshot,
  type SkillSummary,
} from '@/lib/gateway'
import {
  fetchSelfMemoryIndex,
  readSelfMemoryFile,
  writeSelfMemoryFile,
  type SelfMemoryIndex,
} from '@/lib/growth-api'
import type { WhaleAddress } from '@/lib/whale-nav'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ListRow } from '@/components/ui/list-row'
import { PageShell } from '@/components/ui/page-shell'
import { ContextMenu, PopoverMenuItem } from '@/components/ui/popover-menu'
import { ReadingModal } from '@/components/ui/reading-modal'
import { SectionHeader } from '@/components/ui/section-header'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { TopSegmentedTabs } from '@/components/ui/view-top-bar'
import { memoryLocale, memoryMessages } from './memory-text'
import { humanizeError, isRetryableError } from '@/lib/humanize-error'

const MAX_AUTO_RETRIES = 5
const FOLDER_PREVIEW_LIMIT = 7

/**
 * Unsaved memory drafts survive L1 view switches; keyed by path. The saved `hash`
 * is the version the edit started from, so saving still detects concurrent updates.
 */
const draftCache = new Map<string, { original: string; draft: string; hash: string }>()

export const DEFAULT_MEMORY_PATH = 'MEMORY.md'
export const SELF_MEMORY_PATH = 'self/SELF.md'

type MemoryTab = 'knowledge' | 'logs' | 'persona'
type LogFolder = 'notes' | 'dreams'

const PERSONA_FILES: PersonaFileName[] = ['IDENTITY.md', 'WORLD.md', 'VALUES.md', 'SOUL.md']
const isSelfPath = (path: string) => path.startsWith('self/')
const stripSelfPrefix = (path: string) => path.slice('self/'.length)
const isPersonaPath = (path: string): path is `persona/${PersonaFileName}` =>
  path.startsWith('persona/') && PERSONA_FILES.includes(path.slice('persona/'.length) as PersonaFileName)
const stripPersonaPrefix = (path: string) => path.slice('persona/'.length) as PersonaFileName

/** `whale://memory[/<path>]` → the memory file it names; anything else is not a memory address. */
export function memoryAddressToPath(address: WhaleAddress): string | null {
  if (address.kind !== 'memory') return null
  return [address.id, ...address.path].filter(Boolean).join('/') || DEFAULT_MEMORY_PATH
}

/** Deterministic fallback (docs/2-design/conversation-and-views.md): a missing file falls back to core memory. */
export function resolveMemoryPath(
  path: string | null,
  memory: Pick<MemoryCqrsSnapshot, 'notes' | 'topics'> | null,
): string {
  if (!path || path === DEFAULT_MEMORY_PATH) return DEFAULT_MEMORY_PATH
  if (path === SELF_MEMORY_PATH) return SELF_MEMORY_PATH
  if (isSelfPath(path) || isPersonaPath(path)) return path
  const known = [
    ...(memory?.notes ?? []).map((n) => `notes/${n.name}`),
    ...(memory?.topics ?? []).map((t) => `topics/${t.name}`),
  ]
  return known.includes(path) ? path : DEFAULT_MEMORY_PATH
}

interface MemoryDoc {
  path: string
  title: string
  subtitle?: string
  original: string
  draft: string
  hash: string
  editing: boolean
  loading: boolean
  saving: boolean
  error: string | null
}

function tabForPath(path: string): MemoryTab {
  if (path.startsWith('topics/')) return 'knowledge'
  if (path.startsWith('notes/') || path.startsWith('self/dreams/')) return 'logs'
  if (path === DEFAULT_MEMORY_PATH || path === SELF_MEMORY_PATH || isPersonaPath(path)) return 'persona'
  return 'knowledge'
}

function personaContentFromSnapshot(snap: PersonaFilesSnapshot | null, file: PersonaFileName): string {
  if (!snap) return ''
  switch (file) {
    case 'IDENTITY.md': return snap.identity ?? ''
    case 'WORLD.md': return snap.world ?? ''
    case 'VALUES.md': return snap.values ?? ''
    case 'SOUL.md': return snap.soul ?? ''
  }
}

interface MemoryViewProps {
  connected: boolean
  path: string
  onSelectPath: (path: string) => void
  skills?: SkillSummary[]
  onOpenSkill?: (name: string) => void
  onQuoteMemory?: (item: { path: string; title: string }) => void
  refreshTick?: number
  onToast?: (label: string) => void
}

/**
 * L1 「记忆」: uniform folder-to-list mapping across 3 tabs:
 * - 知识 (Knowledge): topics/ + skills/
 * - 日志 (Logs): notes/ + dreams/ (click heading > to drill in when > 7)
 * - 人格 (Persona): 记忆 (MEMORY.md, SELF.md) + 三观 (IDENTITY, WORLD, VALUES, SOUL)
 */
export function MemoryView({
  connected,
  path: selectedPath,
  onSelectPath,
  skills = [],
  onOpenSkill,
  onQuoteMemory,
  refreshTick,
  onToast,
}: MemoryViewProps) {
  const words = memoryMessages[memoryLocale()]
  const [tab, setTab] = React.useState<MemoryTab>('knowledge')
  const [memory, setMemory] = React.useState<MemoryCqrsSnapshot | null>(null)
  const [selfIndex, setSelfIndex] = React.useState<SelfMemoryIndex | null>(null)
  const [persona, setPersona] = React.useState<PersonaFilesSnapshot | null>(null)
  const [loaded, setLoaded] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const retryCountRef = React.useRef(0)
  const retryableRef = React.useRef(false)

  const [selectedRowKey, setSelectedRowKey] = React.useState<string | null>(null)
  const [openLogFolder, setOpenLogFolder] = React.useState<LogFolder | null>(null)
  const [modalDoc, setModalDoc] = React.useState<MemoryDoc | null>(null)
  const [discardTarget, setDiscardTarget] = React.useState<'close' | null>(null)
  const [copiedModal, setCopiedModal] = React.useState(false)
  const [ctxMenu, setCtxMenu] = React.useState<{
    x: number
    y: number
    kind: 'doc' | 'skill'
    path: string
    title: string
    subtitle?: string
    skillName?: string
    quotable?: boolean
  } | null>(null)

  const personaLabel = React.useCallback((file: PersonaFileName) => {
    switch (file) {
      case 'IDENTITY.md': return words.personaIdentity
      case 'WORLD.md': return words.personaWorld
      case 'VALUES.md': return words.personaValues
      case 'SOUL.md': return words.personaSoul
    }
  }, [words])

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void Promise.allSettled([
      fetchMemoryCqrs(controller.signal),
      fetchSelfMemoryIndex(controller.signal),
      fetchPersonaFiles(controller.signal),
    ]).then(([memRes, selfRes, personaRes]) => {
      if (controller.signal.aborted) return
      if (memRes.status === 'fulfilled') {
        setMemory(memRes.value)
        setError(null)
      } else {
        retryableRef.current = isRetryableError(memRes.reason)
        setError(humanizeError(memRes.reason))
      }
      if (selfRes.status === 'fulfilled') setSelfIndex(selfRes.value)
      if (personaRes.status === 'fulfilled') setPersona(personaRes.value)
      setLoaded(true)
    })
    return () => controller.abort()
  }, [connected, refreshTick, reloadTick])

  React.useEffect(() => {
    if (!error) {
      retryCountRef.current = 0
      retryableRef.current = false
      return
    }
    if (!retryableRef.current || retryCountRef.current >= MAX_AUTO_RETRIES) return
    const delayMs = 2000 * (2 ** retryCountRef.current)
    const timer = window.setTimeout(() => {
      retryCountRef.current += 1
      setReloadTick((n) => n + 1)
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [error])

  const openDoc = React.useCallback(async (opts: {
    path: string
    title: string
    subtitle?: string
    startEditing?: boolean
  }) => {
    const { path, title, subtitle, startEditing = false } = opts
    const cached = draftCache.get(path)
    setCopiedModal(false)
    setDiscardTarget(null)

    if (isPersonaPath(path)) {
      const file = stripPersonaPrefix(path)
      let content = personaContentFromSnapshot(persona, file)
      if (!persona) {
        setModalDoc({
          path, title, subtitle, original: '', draft: '', hash: '',
          editing: startEditing, loading: true, saving: false, error: null,
        })
        try {
          const snap = await fetchPersonaFiles()
          setPersona(snap)
          content = personaContentFromSnapshot(snap, file)
        } catch (err) {
          setModalDoc((d) => (d && d.path === path ? { ...d, loading: false, error: humanizeError(err) } : d))
          return
        }
      }
      setModalDoc({
        path,
        title,
        subtitle,
        original: content,
        draft: cached ? cached.draft : content,
        hash: '',
        editing: Boolean(cached) || startEditing,
        loading: false,
        saving: false,
        error: null,
      })
      return
    }

    setModalDoc({
      path,
      title,
      subtitle,
      original: cached?.original ?? '',
      draft: cached?.draft ?? '',
      hash: cached?.hash ?? '',
      editing: Boolean(cached) || startEditing,
      loading: true,
      saving: false,
      error: null,
    })

    try {
      const res = isSelfPath(path)
        ? await readSelfMemoryFile(stripSelfPrefix(path))
        : await fetchMemoryCqrsFile(path)
      setModalDoc((cur) => {
        if (!cur || cur.path !== path) return cur
        const latestDraft = draftCache.get(path)
        return {
          ...cur,
          original: res.content,
          draft: latestDraft ? latestDraft.draft : res.content,
          hash: latestDraft ? latestDraft.hash : res.hash,
          editing: Boolean(latestDraft) || cur.editing,
          loading: false,
          error: null,
        }
      })
    } catch (err) {
      setModalDoc((cur) => (cur && cur.path === path
        ? { ...cur, loading: false, error: humanizeError(err) || words.notFound }
        : cur))
    }
  }, [persona, words.notFound])

  // Honor external `whale://memory/<path>` navigation.
  const lastExternalPathRef = React.useRef(selectedPath)
  React.useEffect(() => {
    if (selectedPath === lastExternalPathRef.current) return
    lastExternalPathRef.current = selectedPath
    const resolved = resolveMemoryPath(selectedPath, memory)
    setTab(tabForPath(resolved))
    setOpenLogFolder(null)
    const name = resolved.split('/').pop() || resolved
    const title = resolved === DEFAULT_MEMORY_PATH
      ? words.sectionYou
      : resolved === SELF_MEMORY_PATH
        ? words.sectionHer
        : name.replace(/\.md$/i, '')
    void openDoc({ path: resolved, title, subtitle: name })
  }, [selectedPath, memory, openDoc, words.sectionYou, words.sectionHer])

  const modalDirty = Boolean(modalDoc && modalDoc.editing && modalDoc.draft !== modalDoc.original)

  const requestCloseModal = React.useCallback(() => {
    if (modalDirty) {
      setDiscardTarget('close')
      return
    }
    setModalDoc(null)
    setDiscardTarget(null)
  }, [modalDirty])

  const confirmDiscard = React.useCallback(() => {
    if (modalDoc) draftCache.delete(modalDoc.path)
    setModalDoc(null)
    setDiscardTarget(null)
  }, [modalDoc])

  const updateDraft = React.useCallback((next: string) => {
    setModalDoc((d) => {
      if (!d) return d
      if (next === d.original) draftCache.delete(d.path)
      else draftCache.set(d.path, { original: d.original, draft: next, hash: d.hash })
      return { ...d, draft: next, error: null }
    })
  }, [])

  const handleSaveModal = React.useCallback(async () => {
    if (!modalDoc || modalDoc.saving) return
    const targetPath = modalDoc.path
    setModalDoc((d) => (d ? { ...d, saving: true, error: null } : d))
    try {
      if (isPersonaPath(targetPath)) {
        const file = stripPersonaPrefix(targetPath)
        const res = await savePersonaFile(file, modalDoc.draft)
        draftCache.delete(targetPath)
        setPersona((prev) => {
          const base: PersonaFilesSnapshot = prev ?? { ok: true, identity: '', soul: '', summary: '' }
          const key = file.replace(/\.md$/i, '').toLowerCase() as 'identity' | 'world' | 'values' | 'soul'
          return { ...base, [key]: res.content }
        })
        setModalDoc((d) => (d && d.path === targetPath
          ? { ...d, original: res.content, draft: res.content, editing: false, saving: false }
          : d))
        onToast?.(words.saved)
        return
      }

      const res = isSelfPath(targetPath)
        ? await writeSelfMemoryFile(stripSelfPrefix(targetPath), modalDoc.draft, modalDoc.hash)
        : await saveMemoryCqrsFile(targetPath, modalDoc.draft, modalDoc.hash)

      draftCache.delete(targetPath)
      setModalDoc((d) => (d && d.path === targetPath
        ? { ...d, original: d.draft, hash: res.hash, editing: false, saving: false }
        : d))
      if (targetPath === DEFAULT_MEMORY_PATH) {
        setMemory((prev) => (prev ? { ...prev, hot: { ...prev.hot, content: modalDoc.draft, hash: res.hash } } : prev))
      } else if (targetPath === SELF_MEMORY_PATH) {
        setSelfIndex((prev) => (prev ? { ...prev, selfContent: modalDoc.draft, selfHash: res.hash } : prev))
      }
      onToast?.(words.saved)
    } catch (err) {
      const status = (err as Error & { status?: number })?.status
      if (status === 409) {
        try {
          const fresh = isSelfPath(targetPath)
            ? await readSelfMemoryFile(stripSelfPrefix(targetPath))
            : await fetchMemoryCqrsFile(targetPath)
          draftCache.delete(targetPath)
          setModalDoc((d) => (d && d.path === targetPath
            ? { ...d, original: fresh.content, draft: fresh.content, hash: fresh.hash, saving: false, error: words.conflict }
            : d))
          return
        } catch {
          // fall through to generic save error
        }
      }
      setModalDoc((d) => (d && d.path === targetPath
        ? { ...d, saving: false, error: humanizeError(err) || words.saveFailed }
        : d))
    }
  }, [modalDoc, onToast, words.conflict, words.saved, words.saveFailed])

  const copyText = React.useCallback((text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      onToast?.(words.copied)
    }).catch(() => {})
  }, [onToast, words.copied])

  const topics = memory?.topics ?? []
  const dailyNotes = React.useMemo(
    () => [...(memory?.notes ?? [])].sort((a, b) => b.name.localeCompare(a.name)),
    [memory?.notes],
  )
  const dreamNotes = React.useMemo(
    () => [...(selfIndex?.dreams ?? [])].sort((a, b) => (b.date || b.name).localeCompare(a.date || a.name)),
    [selfIndex?.dreams],
  )

  const tabOptions = React.useMemo(() => [
    { value: 'knowledge' as MemoryTab, label: words.tabKnowledge },
    { value: 'logs' as MemoryTab, label: words.tabLogs },
    { value: 'persona' as MemoryTab, label: words.tabPersona },
  ], [words.tabKnowledge, words.tabLogs, words.tabPersona])

  const inLogDrillIn = tab === 'logs' && openLogFolder !== null
  const pageTitle = inLogDrillIn
    ? (openLogFolder === 'notes' ? words.logsDaily : words.logsDreams)
    : words.title

  const renderDocRow = (opts: {
    rowKey: string
    path: string
    title: string
    meta?: string
    subtitle?: string
    icon: React.ReactNode
    quotable?: boolean
    tabular?: boolean
  }) => {
    const { rowKey, path, title, meta, subtitle, icon, quotable = false, tabular = false } = opts
    return (
      <ListRow
        key={rowKey}
        selected={selectedRowKey === rowKey}
        onClick={() => setSelectedRowKey(rowKey)}
        onDoubleClick={() => {
          onSelectPath(path)
          void openDoc({ path, title, subtitle: subtitle ?? meta })
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          setSelectedRowKey(rowKey)
          setCtxMenu({
            x: e.clientX,
            y: e.clientY,
            kind: 'doc',
            path,
            title,
            subtitle: subtitle ?? meta,
            quotable,
          })
        }}
      >
        {icon}
        <span className={cn('min-w-0 flex-1 truncate text-[14px] leading-snug text-[var(--text-primary)]', tabular && 'tabular-nums')}>
          {title}
        </span>
        {meta && (
          <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-muted)]">
            {meta}
          </span>
        )}
      </ListRow>
    )
  }

  return (
    <PageShell
      title={pageTitle}
      icon={<Brain className="h-[22px] w-[22px]" weight="duotone" />}
      iconColor="var(--nav-memory)"
      size="reading"
      leading={
        inLogDrillIn ? (
          <Button
            variant="chrome"
            onClick={() => setOpenLogFolder(null)}
            aria-label={words.back}
            tooltip={words.back}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
        ) : undefined
      }
      center={
        <TopSegmentedTabs
          value={tab}
          onChange={(next) => {
            setTab(next)
            setOpenLogFolder(null)
            setSelectedRowKey(null)
          }}
          options={tabOptions}
        />
      }
      overlay={
        <>
          {ctxMenu && (
            <ContextMenu x={ctxMenu.x} y={ctxMenu.y} onClose={() => setCtxMenu(null)}>
              <PopoverMenuItem
                onClick={() => {
                  const target = ctxMenu
                  setCtxMenu(null)
                  if (target.kind === 'skill' && target.skillName) {
                    onOpenSkill?.(target.skillName)
                  } else {
                    onSelectPath(target.path)
                    void openDoc({ path: target.path, title: target.title, subtitle: target.subtitle })
                  }
                }}
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <span>{words.open}</span>
              </PopoverMenuItem>
              {ctxMenu.kind === 'doc' && (
                <PopoverMenuItem
                  onClick={() => {
                    const target = ctxMenu
                    setCtxMenu(null)
                    onSelectPath(target.path)
                    void openDoc({ path: target.path, title: target.title, subtitle: target.subtitle, startEditing: true })
                  }}
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span>{words.edit}</span>
                </PopoverMenuItem>
              )}
              {ctxMenu.kind === 'doc' && ctxMenu.quotable && onQuoteMemory && (
                <PopoverMenuItem
                  onClick={() => {
                    const target = ctxMenu
                    setCtxMenu(null)
                    onQuoteMemory({ path: target.path, title: target.title })
                  }}
                >
                  <Quote className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span>{words.quote}</span>
                </PopoverMenuItem>
              )}
              <PopoverMenuItem
                onClick={() => {
                  const target = ctxMenu
                  setCtxMenu(null)
                  if (target.kind === 'skill' && target.skillName) {
                    copyText(target.skillName)
                  } else if (isPersonaPath(target.path)) {
                    copyText(personaContentFromSnapshot(persona, stripPersonaPrefix(target.path)))
                  } else {
                    const fetcher = isSelfPath(target.path)
                      ? readSelfMemoryFile(stripSelfPrefix(target.path))
                      : fetchMemoryCqrsFile(target.path)
                    void fetcher.then((res) => copyText(res.content)).catch(() => {})
                  }
                }}
              >
                <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <span>{words.copy}</span>
              </PopoverMenuItem>
            </ContextMenu>
          )}

          {modalDoc && (
            <ReadingModal
              title={modalDoc.title}
              subtitle={modalDoc.editing && modalDirty ? words.unsaved : modalDoc.subtitle}
              icon={
                isPersonaPath(modalDoc.path)
                  ? <Shield className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                  : <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
              }
              loading={modalDoc.loading}
              loadingText={words.loading}
              error={!modalDoc.editing ? modalDoc.error : null}
              content={!modalDoc.editing ? modalDoc.original : undefined}
              markdown={!modalDoc.editing}
              emptyText={words.emptyDoc}
              onClose={requestCloseModal}
              actions={
                modalDoc.editing ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={modalDoc.saving}
                      onClick={() => {
                        if (modalDirty) {
                          setDiscardTarget('close')
                        } else {
                          setModalDoc((d) => (d ? { ...d, editing: false, error: null } : d))
                        }
                      }}
                    >
                      {words.cancel}
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={modalDoc.saving || !modalDirty}
                      onClick={() => void handleSaveModal()}
                    >
                      <Save className="h-3.5 w-3.5" />
                      {modalDoc.saving ? words.saving : words.save}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!modalDoc.original}
                      onClick={() => {
                        copyText(modalDoc.original)
                        setCopiedModal(true)
                        window.setTimeout(() => setCopiedModal(false), 1400)
                      }}
                    >
                      {copiedModal ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedModal ? words.copied : words.copy}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={modalDoc.loading}
                      onClick={() => setModalDoc((d) => (d ? { ...d, editing: true, error: null } : d))}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      {words.edit}
                    </Button>
                  </>
                )
              }
              body={
                modalDoc.editing ? (
                  <div className="flex flex-col gap-3 min-h-[60vh]">
                    {discardTarget === 'close' && (
                      <div className="flex items-center justify-between gap-3 rounded-[10px] bg-[var(--bg-inset)] px-3 py-2 text-[12px] text-[var(--text-primary)]">
                        <span>{words.discardPrompt}</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button variant="ghost" size="sm" onClick={() => setDiscardTarget(null)}>
                            {words.keepEditing}
                          </Button>
                          <Button variant="destructive" size="sm" onClick={confirmDiscard}>
                            {words.discard}
                          </Button>
                        </div>
                      </div>
                    )}
                    {modalDoc.error && (
                      <p className="text-[12px] text-[var(--status-danger)]">{modalDoc.error}</p>
                    )}
                    <textarea
                      aria-label={modalDoc.title}
                      value={modalDoc.draft}
                      onChange={(e) => updateDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                          e.preventDefault()
                          void handleSaveModal()
                        }
                      }}
                      autoFocus
                      className={cn(
                        'w-full flex-1 min-h-[56vh] resize-none bg-transparent border-0 focus:outline-none',
                        'text-[13.5px] leading-relaxed text-[var(--text-primary)] font-mono scroll-hover',
                      )}
                    />
                  </div>
                ) : undefined
              }
            />
          )}
        </>
      }
    >
      {error && !memory ? (
        <ContentUnavailable
          title={error}
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                retryCountRef.current = 0
                setReloadTick((n) => n + 1)
              }}
            >
              {words.retry}
            </Button>
          }
        />
      ) : (
        <>

      {/* Tab 1: 知识 (folders -> headings, files -> rows) */}
      {tab === 'knowledge' && (
        <div className="space-y-8">
          {topics.length === 0 && skills.length === 0 ? (
            loaded ? (
              <ContentUnavailable
                icon={<Brain className="h-8 w-8" />}
                title={words.emptyKnowledge}
              />
            ) : (
              <p role="status" className="py-16 text-center text-[13px] text-[var(--text-secondary)]">
                {words.loading}
              </p>
            )
          ) : (
            <>
              {topics.length > 0 && (
                <section>
                  <SectionHeader title={words.topics} />
                  <div className="space-y-0.5">
                    {topics.map((topic) =>
                      renderDocRow({
                        rowKey: `topic:${topic.name}`,
                        path: `topics/${topic.name}`,
                        title: topic.slug || topic.name.replace(/\.md$/i, ''),
                        subtitle: words.topics,
                        icon: <BookOpen className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />,
                        quotable: true,
                      }),
                    )}
                  </div>
                </section>
              )}

              {skills.length > 0 && (
                <section>
                  <SectionHeader title={words.skills} />
                  <div className="space-y-0.5">
                    {skills.map((sk) => {
                      const rowKey = `skill:${sk.id}`
                      return (
                        <ListRow
                          key={rowKey}
                          selected={selectedRowKey === rowKey}
                          onClick={() => setSelectedRowKey(rowKey)}
                          onDoubleClick={() => {
                            if (sk.path && onOpenSkill) onOpenSkill(sk.name)
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault()
                            setSelectedRowKey(rowKey)
                            setCtxMenu({
                              x: e.clientX,
                              y: e.clientY,
                              kind: 'skill',
                              path: sk.path ?? '',
                              title: sk.name,
                              skillName: sk.name,
                            })
                          }}
                        >
                          <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[14px] leading-snug text-[var(--text-primary)]">{sk.name}</div>
                            {sk.description && (
                              <div className="mt-0.5 truncate text-[12px] leading-tight text-[var(--text-muted)]">{sk.description}</div>
                            )}
                          </div>
                        </ListRow>
                      )
                    })}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      )}

      {/* Tab 2: 日志 (folders -> headings, files -> rows) */}
      {tab === 'logs' && (
        <div className="space-y-8">
          {dailyNotes.length === 0 && dreamNotes.length === 0 ? (
            loaded ? (
              <ContentUnavailable
                icon={<FileText className="h-8 w-8" />}
                title={words.emptyLogs}
              />
            ) : (
              <p role="status" className="py-16 text-center text-[13px] text-[var(--text-secondary)]">
                {words.loading}
              </p>
            )
          ) : openLogFolder === 'notes' ? (
            <div className="space-y-0.5">
              {dailyNotes.map((n) =>
                renderDocRow({
                  rowKey: `note:${n.name}`,
                  path: `notes/${n.name}`,
                  title: n.name.replace(/\.md$/i, ''),
                  subtitle: words.logsDaily,
                  icon: <FileText className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />,
                  quotable: true,
                  tabular: true,
                }),
              )}
            </div>
          ) : openLogFolder === 'dreams' ? (
            <div className="space-y-0.5">
              {dreamNotes.map((d) =>
                renderDocRow({
                  rowKey: `dream:${d.name}`,
                  path: `self/${d.path}`,
                  title: d.date || d.name.replace(/\.md$/i, ''),
                  subtitle: words.logsDreams,
                  icon: <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />,
                  tabular: true,
                }),
              )}
            </div>
          ) : (
            <>
              {dailyNotes.length > 0 && (
                <section>
                  <SectionHeader
                    title={words.logsDaily}
                    onClick={
                      dailyNotes.length > FOLDER_PREVIEW_LIMIT
                        ? () => setOpenLogFolder('notes')
                        : undefined
                    }
                  />
                  <div className="space-y-0.5">
                    {dailyNotes.slice(0, FOLDER_PREVIEW_LIMIT).map((n) =>
                      renderDocRow({
                        rowKey: `note:${n.name}`,
                        path: `notes/${n.name}`,
                        title: n.name.replace(/\.md$/i, ''),
                        subtitle: words.logsDaily,
                        icon: <FileText className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />,
                        quotable: true,
                        tabular: true,
                      }),
                    )}
                  </div>
                </section>
              )}

              {dreamNotes.length > 0 && (
                <section>
                  <SectionHeader
                    title={words.logsDreams}
                    onClick={
                      dreamNotes.length > FOLDER_PREVIEW_LIMIT
                        ? () => setOpenLogFolder('dreams')
                        : undefined
                    }
                  />
                  <div className="space-y-0.5">
                    {dreamNotes.slice(0, FOLDER_PREVIEW_LIMIT).map((d) =>
                      renderDocRow({
                        rowKey: `dream:${d.name}`,
                        path: `self/${d.path}`,
                        title: d.date || d.name.replace(/\.md$/i, ''),
                        subtitle: words.logsDreams,
                        icon: <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />,
                        tabular: true,
                      }),
                    )}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      )}

      {/* Tab 3: 人格 (记忆 + 三观) */}
      {tab === 'persona' && (
        <div className="space-y-8">
          <section>
            <SectionHeader title={words.personaMemory} />
            <div className="space-y-0.5">
              {renderDocRow({
                rowKey: 'core:memory',
                path: DEFAULT_MEMORY_PATH,
                title: words.sectionYou,
                meta: 'MEMORY.md',
                icon: <FileText className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />,
                quotable: true,
              })}
              {renderDocRow({
                rowKey: 'core:self',
                path: SELF_MEMORY_PATH,
                title: words.sectionHer,
                meta: 'SELF.md',
                icon: <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />,
              })}
            </div>
          </section>

          <section>
            <SectionHeader title={words.personaValuesGroup} />
            <div className="space-y-0.5">
              {PERSONA_FILES.map((file) =>
                renderDocRow({
                  rowKey: `persona:${file}`,
                  path: `persona/${file}`,
                  title: personaLabel(file),
                  meta: file,
                  icon: <Shield className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />,
                }),
              )}
            </div>
          </section>
        </div>
      )}
        </>
      )}
    </PageShell>
  )
}
