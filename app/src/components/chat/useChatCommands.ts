import * as React from 'react'
import {
  fetchAgents,
  fetchHeadContext,
  fetchLibraryList,
  fetchMemoryCqrs,
  searchLibrary,
  type GatewayStatusSnapshot,
  type LibraryFileEntry,
} from '@/shared/api'
import type { RecentArtifactItem } from '@/components/agent/AgentInfoPanel'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'
import { buildMentionCandidates, libraryHitCandidates, useMentionSources } from '@/components/chat/mention-candidates'
import type { MentionRef } from '@/components/chat/PromptComposer'
import { activityPanel, contextPanel, memoryPanel, skillsPanel, usagePanel, type LocalPanel } from '@/components/chat/slash-commands'

export function useChatCommands(params: {
  booted: boolean
  connected: boolean
  inspectorOpen: boolean
  dataSyncTick: number
  gatewayStatus: GatewayStatusSnapshot | null
  personaName: string
  pushLocalPanel: (panel: LocalPanel) => void
  pushToast: (msg: string) => void
}) {
  const {
    booted,
    connected,
    inspectorOpen,
    dataSyncTick,
    gatewayStatus,
    personaName,
    pushLocalPanel,
    pushToast,
  } = params

  const chatWords = chatMessages[chatLocale()]
  const mentionSources = useMentionSources(connected, dataSyncTick, gatewayStatus)
  const [recentFiles, setRecentFiles] = React.useState<RecentArtifactItem[]>([])

  // L3 「近期文件」 shares the exact same file sources as L1 「文件」 (deliverables + attachments).
  const fileSourceIds = mentionSources.sources
    .filter((src) => src.section === 'files')
    .map((src) => src.id)
    .join(',')

  React.useEffect(() => {
    if (!booted || !connected || !inspectorOpen || !fileSourceIds) return
    const controller = new AbortController()
    void Promise.all(
      fileSourceIds.split(',').map(async (source) =>
        (await fetchLibraryList(source, '', controller.signal)).map((e) => ({ ...(e as LibraryFileEntry), source })),
      ),
    )
      .then((lists) => {
        if (controller.signal.aborted) return
        const merged = lists
          .flat()
          .sort((a, b) => String(b.addedAt ?? b.mtime).localeCompare(String(a.addedAt ?? a.mtime)))
          .slice(0, 5)
          .map<RecentArtifactItem>((e) => ({
            source: e.source,
            id: e.path,
            name: e.title || e.name,
            kind: e.type === 'image' ? 'image' : 'file',
          }))
        setRecentFiles(merged)
      })
      .catch(() => {
        // Best-effort recent files preview in right rail.
      })
    return () => controller.abort()
  }, [booted, connected, inspectorOpen, fileSourceIds, dataSyncTick])

  // Note-library files are looked up only while `@` is being typed: no index, no preload.
  const [libraryHits, setLibraryHits] = React.useState<MentionRef[]>([])
  const hasLibrary = mentionSources.sources.length > 0
  const mentionQueryTimer = React.useRef<number | null>(null)

  const handleMentionQuery = React.useCallback((query: string) => {
    if (mentionQueryTimer.current) window.clearTimeout(mentionQueryTimer.current)
    if (!query || !hasLibrary) {
      setLibraryHits([])
      return
    }
    mentionQueryTimer.current = window.setTimeout(() => {
      void searchLibrary(query)
        .then((hits) => setLibraryHits(libraryHitCandidates(hits, mentionSources.sources)))
        .catch((err) => {
          console.warn('library search failed', err)
          setLibraryHits([])
        })
    }, 150)
  }, [hasLibrary, mentionSources.sources])

  const mentionCandidates = React.useMemo(
    () => [...buildMentionCandidates(mentionSources, chatWords.hotMemory), ...libraryHits],
    [mentionSources, chatWords.hotMemory, libraryHits],
  )

  const slashCandidates: MentionRef[] = React.useMemo(() => [
    {
      id: 'activity',
      kind: 'command',
      label: 'activity',
      detail: chatWords.slashActivity,
      onExecute: () => {
        void fetchAgents()
          .then((res) => pushLocalPanel(activityPanel(chatWords, res.agents ?? [], personaName || chatWords.defaultPersonaName)))
          .catch(() => pushToast(chatWords.slashFailed))
      },
    },
    {
      id: 'memory',
      kind: 'command',
      label: 'memory',
      detail: chatWords.slashMemory,
      onExecute: () => {
        void fetchMemoryCqrs()
          .then((memory) => pushLocalPanel(memoryPanel(chatWords, gatewayStatus, memory)))
          .catch(() => pushToast(chatWords.slashFailed))
      },
    },
    {
      id: 'usage',
      kind: 'command',
      label: 'usage',
      detail: chatWords.slashUsage,
      onExecute: () => {
        void fetchHeadContext()
          .then((ctx) => pushLocalPanel(usagePanel(chatWords, ctx)))
          .catch(() => pushToast(chatWords.slashFailed))
      },
    },
    {
      id: 'context',
      kind: 'command',
      label: 'context',
      detail: chatWords.slashContext,
      onExecute: () => {
        void fetchHeadContext()
          .then((ctx) => pushLocalPanel(contextPanel(chatWords, ctx)))
          .catch(() => pushToast(chatWords.slashFailed))
      },
    },
    {
      id: 'skills',
      kind: 'command',
      label: 'skills',
      detail: chatWords.slashSkills,
      onExecute: () => pushLocalPanel(skillsPanel(chatWords, gatewayStatus)),
    },
  ], [chatWords, gatewayStatus, personaName, pushLocalPanel, pushToast])

  return {
    mentionSources,
    recentFiles,
    handleMentionQuery,
    mentionCandidates,
    slashCandidates,
  }
}
