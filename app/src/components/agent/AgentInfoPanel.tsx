import * as React from 'react'
import whaleAvatarUrl from '@/assets/whale-avatar.png'
import { BellOff, BookOpen, ChevronRight, Cpu, FileText, Image as ImageIcon, PanelRight, Pencil, Save, Sparkles, X } from 'lucide-react'
import {
  fetchMemoryCqrs,
  fetchMemoryCqrsFile,
  fetchPersonaFiles,
  saveMemoryCqrsFile,
  savePersonaFile,
  type GatewayStatusSnapshot,
  type MemoryCqrsSnapshot,
  type PersonaFileName,
  type PersonaFilesSnapshot,
} from '@/lib/gateway'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SectionPanel } from '@/components/ui/section-panel'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { StatusBanner } from '@/components/ui/status-banner'
import { Switch } from '@/components/ui/switch'
import { MarkdownText } from '@/components/chat/MarkdownText'

export interface RecentArtifactItem {
  id: string
  name: string
  pathOrUrl: string
  kind: 'file' | 'image'
}

interface AgentInfoPanelProps {
  personaName: string
  connected: boolean
  dnd: boolean
  onToggleDnd: () => void
  onClose: () => void
  workers: GatewayStatusSnapshot['workers']
  recentFiles?: RecentArtifactItem[]
  onOpenFile?: (pathOrUrl: string) => void
  refreshTick?: number
  onToast?: (label: string) => void
}

const PERSONA_TABS: Array<{ value: PersonaFileName; label: string; field: 'identity' | 'world' | 'values' | 'soul' }> = [
  { value: 'IDENTITY.md', label: '身份', field: 'identity' },
  { value: 'WORLD.md', label: '世界', field: 'world' },
  { value: 'VALUES.md', label: '价值', field: 'values' },
  { value: 'SOUL.md', label: '风格', field: 'soul' },
]

function personaContentFor(snap: PersonaFilesSnapshot | null, tab: PersonaFileName): string {
  if (!snap) return ''
  const entry = PERSONA_TABS.find((t) => t.value === tab)
  return entry ? (snap[entry.field] ?? '') : ''
}

interface DocEditorState {
  mode: 'memory' | 'persona'
  path: string
  personaTab?: PersonaFileName
  title: string
  original: string
  draft: string
  editing: boolean
  loading: boolean
  saving: boolean
  error: string | null
  confirmDiscard: boolean
}

export function AgentInfoPanel({
  personaName,
  connected,
  dnd,
  onToggleDnd,
  onClose,
  workers,
  recentFiles = [],
  onOpenFile,
  refreshTick = 0,
  onToast,
}: AgentInfoPanelProps) {
  const [memory, setMemory] = React.useState<MemoryCqrsSnapshot | null>(null)
  const [persona, setPersona] = React.useState<PersonaFilesSnapshot | null>(null)
  const [, setMemLoading] = React.useState(false)
  const [memError, setMemError] = React.useState<string | null>(null)
  const [reloadTick, setReloadTick] = React.useState(0)
  const [editor, setEditor] = React.useState<DocEditorState | null>(null)

  const runningWorkers = React.useMemo(
    () => (workers ?? []).filter((w) => w.status === 'busy' || w.status === 'running'),
    [workers],
  )

  React.useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    setMemLoading(true)
    void Promise.all([
      fetchMemoryCqrs(controller.signal).then((snap) => {
        if (!controller.signal.aborted) {
          setMemory(snap)
          setMemError(null)
        }
      }).catch((err) => {
        if (!controller.signal.aborted) setMemError(err instanceof Error ? err.message : '记忆暂不可用')
      }),
      fetchPersonaFiles(controller.signal).then((snap) => {
        if (!controller.signal.aborted) setPersona(snap)
      }).catch(() => {
        // Persona snapshot is best-effort.
      }),
    ]).finally(() => {
      if (!controller.signal.aborted) setMemLoading(false)
    })
    return () => controller.abort()
  }, [connected, refreshTick, reloadTick])

  const openMemoryDoc = async (relPath: string, title: string, startEditing = false) => {
    setEditor({
      mode: 'memory',
      path: relPath,
      title,
      original: '',
      draft: '',
      editing: startEditing,
      loading: true,
      saving: false,
      error: null,
      confirmDiscard: false,
    })
    try {
      const res = await fetchMemoryCqrsFile(relPath)
      setEditor((cur) => (cur && cur.mode === 'memory' && cur.path === relPath
        ? { ...cur, original: res.content, draft: res.content, loading: false, error: null }
        : cur))
    } catch (err) {
      setEditor((cur) => (cur && cur.mode === 'memory' && cur.path === relPath
        ? { ...cur, loading: false, error: err instanceof Error ? err.message : '读取失败' }
        : cur))
    }
  }

  const openPersonaDoc = async (tab: PersonaFileName = 'IDENTITY.md') => {
    const existing = persona
    if (existing) {
      const text = personaContentFor(existing, tab)
      setEditor({
        mode: 'persona',
        path: tab,
        personaTab: tab,
        title: `人设 · ${tab}`,
        original: text,
        draft: text,
        editing: false,
        loading: false,
        saving: false,
        error: null,
        confirmDiscard: false,
      })
      return
    }
    setEditor({
      mode: 'persona',
      path: tab,
      personaTab: tab,
      title: `人设 · ${tab}`,
      original: '',
      draft: '',
      editing: false,
      loading: true,
      saving: false,
      error: null,
      confirmDiscard: false,
    })
    try {
      const snap = await fetchPersonaFiles()
      setPersona(snap)
      const text = personaContentFor(snap, tab)
      setEditor((cur) => (cur && cur.mode === 'persona'
        ? { ...cur, original: text, draft: text, loading: false, error: null }
        : cur))
    } catch (err) {
      setEditor((cur) => (cur && cur.mode === 'persona'
        ? { ...cur, loading: false, error: err instanceof Error ? err.message : '读取人设失败' }
        : cur))
    }
  }

  const switchPersonaTab = (nextTab: PersonaFileName) => {
    if (!editor || editor.mode !== 'persona' || editor.personaTab === nextTab) return
    const text = personaContentFor(persona, nextTab)
    setEditor({
      ...editor,
      path: nextTab,
      personaTab: nextTab,
      title: `人设 · ${nextTab}`,
      original: text,
      draft: text,
      editing: false,
      confirmDiscard: false,
      error: null,
    })
  }

  const handleSaveEditor = React.useCallback(async () => {
    if (!editor || editor.saving) return
    setEditor((cur) => (cur ? { ...cur, saving: true, error: null } : cur))
    try {
      if (editor.mode === 'persona') {
        const targetFile: PersonaFileName = editor.personaTab || 'IDENTITY.md'
        const saved = await savePersonaFile(targetFile, editor.draft)
        const field = PERSONA_TABS.find((t) => t.value === targetFile)?.field ?? 'identity'
        setPersona((prev) => (prev ? { ...prev, [field]: saved.content } : prev))
        setEditor((cur) => (cur
          ? { ...cur, original: saved.content, draft: saved.content, saving: false, editing: false, confirmDiscard: false }
          : cur))
        setReloadTick((t) => t + 1)
        onToast?.('已保存人设')
      } else {
        const saved = await saveMemoryCqrsFile(editor.path, editor.draft)
        setEditor((cur) => (cur
          ? { ...cur, original: saved.content, draft: saved.content, saving: false, editing: false, confirmDiscard: false }
          : cur))
        setReloadTick((t) => t + 1)
        onToast?.('已保存记忆')
      }
    } catch (err) {
      setEditor((cur) => (cur
        ? { ...cur, saving: false, error: err instanceof Error ? err.message : '保存失败' }
        : cur))
    }
  }, [editor, onToast])

  const requestCloseEditor = React.useCallback(() => {
    if (!editor) return
    if (editor.editing && editor.draft !== editor.original && !editor.confirmDiscard) {
      setEditor((cur) => (cur ? { ...cur, confirmDiscard: true } : cur))
      return
    }
    setEditor(null)
  }, [editor])

  React.useEffect(() => {
    if (!editor) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (editor.editing) {
          e.preventDefault()
          void handleSaveEditor()
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        requestCloseEditor()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editor, handleSaveEditor, requestCloseEditor])

  const hotPreview = React.useMemo(() => {
    const raw = memory?.hot?.content?.trim()
    if (!raw) return ''
    const joined = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => line
        .replace(/^[-*]\s+/, '')
        .replace(/^\[(rule|fact|pref|preference)\]\s*/i, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/`/g, ''))
      .filter(Boolean)
      .slice(0, 3)
      .join('\n')
    return joined.length > 130 ? `${joined.slice(0, 130).trimEnd()}…` : joined
  }, [memory?.hot?.content])

  const memoryItems = React.useMemo(() => {
    const raw = memory?.hot?.content || ''
    if (!raw.trim()) return []
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- ') || line.startsWith('* '))
      .map((line) =>
        line
          .replace(/^[-*]\s+/, '')
          .replace(/^\[(?:pref|fact|decision|rule|note)\]\s*/i, '')
          .replace(/\s*\((?:src|来源):[^)]*\)\s*$/i, '')
          .replace(/\s*\[src:[^\]]*\]\s*/gi, ' ')
          .trim(),
      )
      .filter((line) => line && !line.startsWith('`topics/') && !line.startsWith('`notes/'))
      .slice(0, 8)
  }, [memory?.hot?.content])

  const isDirty = Boolean(editor && editor.editing && editor.draft !== editor.original)

  return (
    <>
      <aside className="elevated-panel-side flex-1 h-full flex flex-col overflow-hidden">
        <div
          data-tauri-drag-region="deep"
          className="h-12 shrink-0 px-4 flex items-center justify-between gap-2 select-none"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">助手信息</span>
            {!connected && <Badge tone="warning">离线</Badge>}
          </div>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="收起助手信息" title="收起 (⌘.)">
              <PanelRight className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="scroll-hover flex-1 overflow-y-auto p-4 space-y-5">
          {memError && (
            <StatusBanner
              message={memError}
              action={<Button size="sm" variant="ghost" onClick={() => setReloadTick((t) => t + 1)}>重试</Button>}
            />
          )}

          {/* 对象头（Hero）：独立成块，不与开关/列表拼在同一张卡 */}
          <div className="px-1 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span
                aria-hidden="true"
                className="h-10 w-10 rounded-full bg-[var(--accent-soft)] border border-[var(--border-hairline)] overflow-hidden flex items-center justify-center shrink-0"
              >
                <img src={whaleAvatarUrl} alt="" className="h-full w-full object-cover" />
              </span>
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-[var(--text-primary)] truncate">{personaName}</div>
                <div className="text-[12px] text-[var(--text-secondary)] truncate">
                  {persona?.summary || '常驻个人助手'}
                </div>
              </div>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void openPersonaDoc('IDENTITY.md')}>
              <Sparkles className="h-3.5 w-3.5" />
              人设
            </Button>
          </div>

          {/* 勿扰开关独立卡片（无多余分组名） */}
          <SectionPanel>
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <BellOff className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">勿扰模式</div>
                  <div className="text-[12px] text-[var(--text-secondary)] truncate">暂停主动提醒与桌宠气泡</div>
                </div>
              </div>
              <Switch checked={dnd} aria-label="勿扰模式" onCheckedChange={onToggleDnd} />
            </div>
          </SectionPanel>

          {/* 分组 2：正在执行（按需出现） */}
          {runningWorkers.length > 0 && (
            <SectionPanel title="正在执行">
              {runningWorkers.map((worker) => (
                <div key={worker.id} className="px-4 py-3 flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <Cpu className="h-4 w-4 text-[var(--accent-primary)] mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                        {worker.name || worker.id}
                      </div>
                      {worker.currentTask && (
                        <div className="text-[12px] text-[var(--text-secondary)] line-clamp-2 mt-0.5">
                          {worker.currentTask}
                        </div>
                      )}
                    </div>
                  </div>
                  <Badge tone="accent">运行中</Badge>
                </div>
              ))}
            </SectionPanel>
          )}

          {/* 记忆（干净自然语言短句，Markdown 渲染；专题 Wiki 与每日笔记统一收进双栏记忆库浮层） */}
          <SectionPanel title="记忆">
            <button
              type="button"
              onClick={() => void openMemoryDoc('MEMORY.md', '核心记忆', false)}
              className="w-full p-3.5 text-left hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer space-y-2"
            >
              {memoryItems.length > 0 ? (
                <ul className="space-y-2">
                  {memoryItems.map((item, idx) => (
                    <li key={idx} className="text-[12.5px] leading-relaxed text-[var(--text-body)] [&_p]:m-0">
                      <MarkdownText text={item} />
                    </li>
                  ))}
                </ul>
              ) : hotPreview ? (
                <div className="text-[12.5px] leading-relaxed text-[var(--text-body)] [&_p]:m-0">
                  <MarkdownText text={hotPreview} />
                </div>
              ) : (
                <p className="text-[12px] text-[var(--text-muted)]">
                  对话中的重要偏好与资料会沉淀在这里
                </p>
              )}
              <div className="pt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1">
                  <BookOpen className="h-3 w-3 shrink-0" />
                  <span>查看记忆库</span>
                </span>
                <ChevronRight className="h-3.5 w-3.5" />
              </div>
            </button>
          </SectionPanel>

          {/* 近期文件（按需出现） */}
          {recentFiles.length > 0 && (
            <SectionPanel title="近期文件">
              {recentFiles.slice(0, 5).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onOpenFile?.(item.pathOrUrl)}
                  title={item.pathOrUrl}
                  className="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-pill)]/50 transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    {item.kind === 'image'
                      ? <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                      : <FileText className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />}
                    <span className="text-[13px] text-[var(--text-primary)] truncate">{item.name}</span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                </button>
              ))}
            </SectionPanel>
          )}
        </div>
      </aside>

      {/* 居中记忆库（左右双栏） / 人设（4 Tab）阅读与编辑浮层 */}
      {editor && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editor.title}
          onClick={requestCloseEditor}
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-5 animate-fade-up"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${editor.mode === 'memory' ? 'max-w-[780px] h-[78vh]' : 'max-w-[680px] max-h-[78vh]'} glass-elevated rounded-[14px] flex flex-col overflow-hidden`}
          >
            <div className="h-12 shrink-0 px-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                {editor.mode === 'persona'
                  ? <Sparkles className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                  : <BookOpen className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />}
                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {editor.mode === 'persona' ? '助手人设' : editor.title}
                </span>
                {editor.mode === 'persona' && editor.personaTab && (
                  <SegmentedControl
                    aria-label="人设文件"
                    value={editor.personaTab}
                    options={PERSONA_TABS.map(({ value, label }) => ({ value, label }))}
                    onValueChange={(next) => switchPersonaTab(next as PersonaFileName)}
                  />
                )}
                {isDirty && (
                  <span aria-label="未保存" className="h-2 w-2 rounded-full bg-[var(--accent-primary)] shrink-0" />
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {editor.editing ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={editor.saving}
                      onClick={() => setEditor((cur) => (cur ? { ...cur, draft: cur.original, editing: false, confirmDiscard: false } : cur))}
                    >
                      取消
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={editor.saving || editor.loading}
                      onClick={() => void handleSaveEditor()}
                    >
                      <Save className="h-3.5 w-3.5" />
                      {editor.saving ? '保存中' : '保存'}
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={editor.loading || !editor.path}
                    onClick={() => setEditor((cur) => (cur ? { ...cur, editing: true } : cur))}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    编辑
                  </Button>
                )}
                <Button variant="ghost" size="icon" onClick={requestCloseEditor} aria-label="关闭">
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {editor.confirmDiscard && (
              <div className="px-4 py-2.5 bg-[var(--status-warning-soft)] border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--text-primary)]">有尚未保存的修改，确定放弃？</span>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setEditor((cur) => (cur ? { ...cur, confirmDiscard: false } : cur))}>
                    继续编辑
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => setEditor(null)}>
                    放弃修改
                  </Button>
                </div>
              </div>
            )}

            {editor.error && (
              <div role="alert" className="px-4 py-2 text-[12px] text-[var(--status-danger)] border-b border-[var(--border-hairline)]">
                {editor.error}
              </div>
            )}

            <div className="flex-1 min-h-0 flex">
              {editor.mode === 'memory' && (
                <nav
                  aria-label="记忆库目录"
                  className="w-[196px] shrink-0 border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)]/60 scroll-hover overflow-y-auto p-2.5 space-y-4"
                >
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => void openMemoryDoc('MEMORY.md', '核心记忆')}
                      className={`w-full px-2.5 py-2 rounded-[8px] flex items-center gap-2 text-left text-[12.5px] transition-colors cursor-pointer ${
                        editor.path === 'MEMORY.md'
                          ? 'bg-[var(--bg-surface-solid)] text-[var(--accent-primary)] font-medium shadow-[var(--shadow-control)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                      }`}
                    >
                      <BookOpen className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">核心记忆</span>
                    </button>
                  </div>

                  {(memory?.topics ?? []).length > 0 && (
                    <div className="space-y-1">
                      <div className="px-2.5 text-[11px] font-medium text-[var(--text-muted)]">专题</div>
                      <div className="space-y-0.5">
                        {(memory?.topics ?? []).map((topic) => {
                          const target = `topics/${topic.name}`
                          const label = topic.name.replace(/\.md$/i, '')
                          const active = editor.path === target
                          return (
                            <button
                              key={topic.slug}
                              type="button"
                              onClick={() => void openMemoryDoc(target, label)}
                              title={label}
                              className={`w-full px-2.5 py-1.5 rounded-[8px] flex items-center gap-2 text-left text-[12.5px] transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[var(--bg-surface-solid)] text-[var(--accent-primary)] font-medium shadow-[var(--shadow-control)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                              }`}
                            >
                              <FileText className="h-3.5 w-3.5 shrink-0 opacity-70" />
                              <span className="truncate">{label}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {(memory?.notes ?? []).length > 0 && (
                    <div className="space-y-1">
                      <div className="px-2.5 text-[11px] font-medium text-[var(--text-muted)]">每日笔记</div>
                      <div className="space-y-0.5">
                        {(memory?.notes ?? []).map((note) => {
                          const target = `notes/${note.name}`
                          const label = note.name.replace(/\.md$/i, '')
                          const active = editor.path === target
                          return (
                            <button
                              key={note.name}
                              type="button"
                              onClick={() => void openMemoryDoc(target, label)}
                              className={`w-full px-2.5 py-1.5 rounded-[8px] flex items-center gap-2 text-left font-mono text-[12px] transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[var(--bg-surface-solid)] text-[var(--accent-primary)] font-medium shadow-[var(--shadow-control)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                              }`}
                            >
                              <span className="truncate">{label}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </nav>
              )}

              <div className="scroll-hover flex-1 min-w-0 overflow-y-auto p-5">
                {editor.loading ? (
                  <div className="py-12 text-center text-[12px] text-[var(--text-secondary)]">正在读取…</div>
                ) : editor.editing ? (
                  <textarea
                    value={editor.draft}
                    onChange={(e) => setEditor((cur) => (cur ? { ...cur, draft: e.target.value, confirmDiscard: false } : cur))}
                    rows={18}
                    aria-label={editor.title}
                    className="w-full min-h-[360px] rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)]/80 p-3 font-mono text-[13px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] resize-y"
                  />
                ) : editor.original.trim() ? (
                  <div className="text-[14px] leading-relaxed text-[var(--text-primary)]">
                    <MarkdownText text={editor.original} />
                  </div>
                ) : (
                  <div className="py-12 text-center text-[12px] text-[var(--text-muted)]">内容为空</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
