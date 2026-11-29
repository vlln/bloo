import * as React from 'react'
import { BellOff, BookOpen, Cpu, FileText, Image as ImageIcon, Pencil, RefreshCw, Save, Sparkles, X } from 'lucide-react'
import {
  fetchMemoryCqrs,
  fetchMemoryCqrsFile,
  fetchPersonaFiles,
  saveMemoryCqrsFile,
  savePersonaFile,
  type GatewayStatusSnapshot,
  type MemoryCqrsSnapshot,
  type PersonaFilesSnapshot,
} from '@/lib/gateway'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { StatusBanner } from '@/components/ui/status-banner'
import { Switch } from '@/components/ui/switch'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { cn } from '@/lib/utils'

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

interface DocEditorState {
  mode: 'memory' | 'persona'
  path: string
  personaTab?: 'IDENTITY.md' | 'SOUL.md'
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
  const [memLoading, setMemLoading] = React.useState(false)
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

  const openPersonaDoc = async (tab: 'IDENTITY.md' | 'SOUL.md' = 'IDENTITY.md') => {
    const existing = persona
    if (existing) {
      const text = tab === 'IDENTITY.md' ? existing.identity : existing.soul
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
      const text = tab === 'IDENTITY.md' ? snap.identity : snap.soul
      setEditor((cur) => (cur && cur.mode === 'persona'
        ? { ...cur, original: text, draft: text, loading: false, error: null }
        : cur))
    } catch (err) {
      setEditor((cur) => (cur && cur.mode === 'persona'
        ? { ...cur, loading: false, error: err instanceof Error ? err.message : '读取人设失败' }
        : cur))
    }
  }

  const switchPersonaTab = (nextTab: 'IDENTITY.md' | 'SOUL.md') => {
    if (!editor || editor.mode !== 'persona' || editor.personaTab === nextTab) return
    const text = nextTab === 'IDENTITY.md' ? (persona?.identity ?? '') : (persona?.soul ?? '')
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
        const targetFile = editor.personaTab || 'IDENTITY.md'
        const saved = await savePersonaFile(targetFile, editor.draft)
        setPersona((prev) => prev
          ? { ...prev, ...(targetFile === 'IDENTITY.md' ? { identity: saved.content } : { soul: saved.content }) }
          : prev)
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
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => line
        .replace(/^[-*]\s+/, '')
        .replace(/^\[(rule|fact|pref|preference)\]\s*/i, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/`/g, ''))
      .filter(Boolean)
      .slice(0, 4)
      .join('\n')
  }, [memory?.hot?.content])

  const isDirty = Boolean(editor && editor.editing && editor.draft !== editor.original)
  const initial = (personaName || '鲸').trim().slice(0, 1)

  return (
    <>
      <aside className="flex-1 h-full border-l border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 backdrop-blur-xl flex flex-col overflow-hidden">
        <div
          data-tauri-drag-region="deep"
          className="h-12 shrink-0 px-4 border-b border-[var(--border-hairline)]/60 flex items-center justify-between gap-2 select-none"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">助手信息</span>
            <Badge tone={connected ? 'success' : 'neutral'}>{connected ? '在线' : '离线'}</Badge>
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setReloadTick((t) => t + 1)}
              aria-label="刷新"
              title="刷新"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', memLoading && 'animate-spin')} />
            </Button>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="收起" title="收起 (⌘.)">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="scroll-hover flex-1 overflow-y-auto p-4 space-y-4">
          {memError && (
            <StatusBanner
              message={memError}
              action={<Button size="sm" variant="ghost" onClick={() => setReloadTick((t) => t + 1)}>重试</Button>}
            />
          )}

          {/* 1. 身份与人设 + 勿扰 */}
          <div className="glass-surface rounded-[14px] divide-y divide-[var(--border-hairline)] overflow-hidden">
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  aria-hidden="true"
                  className="h-8 w-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent-primary)] border border-[var(--border-hairline)] flex items-center justify-center text-[13px] font-semibold shrink-0"
                >
                  {initial}
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">{personaName}</div>
                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                    {persona?.summary || '常驻个人助手'}
                  </div>
                </div>
              </div>
              <Button size="sm" variant="secondary" onClick={() => void openPersonaDoc('IDENTITY.md')}>
                <Sparkles className="h-3.5 w-3.5" />
                人设
              </Button>
            </div>

            <div className="px-4 py-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <BellOff className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">勿扰模式</div>
                  <div className="text-[11px] text-[var(--text-secondary)] truncate">暂停主动提醒与桌宠气泡</div>
                </div>
              </div>
              <Switch checked={dnd} aria-label="勿扰模式" onCheckedChange={onToggleDnd} />
            </div>
          </div>

          {/* 2. 实时执行区：仅存在运行中 Worker 时渲染 */}
          {runningWorkers.length > 0 && (
            <section className="space-y-2">
              <h2 className="px-1 text-[11px] font-medium text-[var(--text-secondary)]">正在执行</h2>
              <div className="glass-surface rounded-[14px] divide-y divide-[var(--border-hairline)] overflow-hidden">
                {runningWorkers.map((worker) => (
                  <div key={worker.id} className="px-4 py-3 flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <Cpu className="h-4 w-4 text-[var(--accent-primary)] mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                          {worker.name || worker.id}
                        </div>
                        {worker.currentTask && (
                          <div className="text-[11px] text-[var(--text-secondary)] line-clamp-2 mt-0.5">
                            {worker.currentTask}
                          </div>
                        )}
                      </div>
                    </div>
                    <Badge tone="accent">运行中</Badge>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 3. 记忆区 */}
          <section className="space-y-2">
            <div className="px-1 flex items-center justify-between">
              <h2 className="text-[11px] font-medium text-[var(--text-secondary)]">记忆</h2>
              {memory?.hot && (
                <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  {memory.hot.lines} 行
                </span>
              )}
            </div>

            <div className="glass-surface rounded-[14px] divide-y divide-[var(--border-hairline)] overflow-hidden">
              <div className="p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]">
                    <BookOpen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    <span>核心记忆</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void openMemoryDoc('MEMORY.md', '核心记忆 · MEMORY.md', false)}
                    >
                      查看
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void openMemoryDoc('MEMORY.md', '核心记忆 · MEMORY.md', true)}
                    >
                      编辑
                    </Button>
                  </div>
                </div>
                {hotPreview ? (
                  <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-line line-clamp-4">
                    {hotPreview}
                  </p>
                ) : (
                  <p className="text-[12px] text-[var(--text-muted)]">
                    对话中的重要偏好与资料会沉淀在这里
                  </p>
                )}
              </div>

              {(memory?.topics ?? []).length > 0 && (
                <div className="px-4 py-2.5 space-y-1">
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mb-1">专题资料</div>
                  {(memory?.topics ?? []).map((topic) => (
                    <button
                      key={topic.slug}
                      type="button"
                      onClick={() => void openMemoryDoc(`topics/${topic.name}`, topic.name)}
                      className="w-full flex items-center gap-2 py-1.5 px-2 -mx-2 rounded-[9px] text-left hover:bg-[var(--bg-pill)] transition-colors cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                      <span className="text-[12px] text-[var(--text-primary)] truncate">{topic.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {(memory?.notes ?? []).length > 0 && (
                <div className="px-4 py-2.5 space-y-1">
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mb-1">近期笔记</div>
                  {(memory?.notes ?? []).map((note) => (
                    <button
                      key={note.name}
                      type="button"
                      onClick={() => void openMemoryDoc(`notes/${note.name}`, note.name)}
                      className="w-full flex items-center gap-2 py-1.5 px-2 -mx-2 rounded-[9px] text-left hover:bg-[var(--bg-pill)] transition-colors cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
                      <span className="text-[12px] text-[var(--text-primary)] truncate font-mono">{note.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* 4. 近期文件与产物（按需出现） */}
          {recentFiles.length > 0 && (
            <section className="space-y-2">
              <h2 className="px-1 text-[11px] font-medium text-[var(--text-secondary)]">近期文件</h2>
              <div className="glass-surface rounded-[14px] px-4 py-2.5 space-y-1 overflow-hidden">
                {recentFiles.slice(0, 5).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenFile?.(item.pathOrUrl)}
                    title={item.pathOrUrl}
                    className="w-full flex items-center gap-2 py-1.5 px-2 -mx-2 rounded-[9px] text-left hover:bg-[var(--bg-pill)] transition-colors cursor-pointer"
                  >
                    {item.kind === 'image'
                      ? <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                      : <FileText className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />}
                    <span className="text-[12px] text-[var(--text-primary)] truncate">{item.name}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </aside>

      {/* 居中 680px 记忆 / 人设阅读与编辑浮层 */}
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
            className="w-full max-w-[680px] max-h-[78vh] glass-elevated rounded-[14px] flex flex-col overflow-hidden"
          >
            <div className="h-12 shrink-0 px-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                {editor.mode === 'persona'
                  ? <Sparkles className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                  : <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />}
                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {editor.mode === 'persona' ? '助手人设' : editor.title}
                </span>
                {editor.mode === 'persona' && editor.personaTab && (
                  <SegmentedControl
                    aria-label="人设文件"
                    value={editor.personaTab}
                    options={[
                      { value: 'IDENTITY.md', label: '身份' },
                      { value: 'SOUL.md', label: '性格' },
                    ]}
                    onValueChange={(next) => switchPersonaTab(next as 'IDENTITY.md' | 'SOUL.md')}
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
                    disabled={editor.loading}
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

            <div className="scroll-hover flex-1 overflow-y-auto p-5">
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
      )}
    </>
  )
}
