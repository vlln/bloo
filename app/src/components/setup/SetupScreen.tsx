import * as React from 'react'
import { Check, CircleAlert, Copy, ExternalLink, LoaderCircle, RefreshCw, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  bootStatus,
  openExternalTarget,
  retryBoot,
  saveWorkKey,
  resolveGatewayBaseUrl,
  type BootStage,
  type BootStatus,
} from '@/lib/gateway'
import { cn } from '@/lib/utils'

const STAGES: Array<{ id: BootStage; label: string }> = [
  { id: 'dsh', label: '检查 DeepSeek Harness' },
  { id: 'plugin', label: '准备插件' },
  { id: 'host', label: '启动宿主' },
  { id: 'gateway', label: '启动网关' },
]

const STAGE_ORDER = STAGES.map((s) => s.id)

function stageOf(status: BootStatus | null): BootStage | null {
  return status?.stage && STAGE_ORDER.includes(status.stage) ? status.stage : null
}

type RowState = 'pending' | 'active' | 'done' | 'failed'

function rowState(status: BootStatus | null, stageId: BootStage): RowState {
  const current = stageOf(status)
  if (status?.state === 'error') {
    return current === stageId ? 'failed' : 'pending'
  }
  if (status?.state === 'ready') return 'done'
  if (!current) return 'pending'
  const idx = STAGE_ORDER.indexOf(stageId)
  const cur = STAGE_ORDER.indexOf(current)
  if (idx < cur) return 'done'
  if (idx === cur) return 'active'
  return 'pending'
}

function RowIcon({ state }: { state: RowState }) {
  switch (state) {
    case 'done':
      return <Check className="h-3.5 w-3.5 text-[var(--status-success)]" />
    case 'active':
      return <LoaderCircle className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
    case 'failed':
      return <CircleAlert className="h-3.5 w-3.5 text-[var(--status-danger)]" />
    default:
      return <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)]" />
  }
}

export function SetupScreen({ onReady }: { onReady?: () => void }) {
  const [status, setStatus] = React.useState<BootStatus | null>(null)
  const [probeFailed, setProbeFailed] = React.useState(false)
  const [retrying, setRetrying] = React.useState(false)
  const [copiedCmd, setCopiedCmd] = React.useState(false)
  const missedPolls = React.useRef(0)
  const mounted = React.useRef(true)
  const onReadyRef = React.useRef(onReady)
  onReadyRef.current = onReady

  const applyStatus = React.useCallback((next: BootStatus | null) => {
    if (!mounted.current) return
    if (!next) {
      missedPolls.current += 1
      if (missedPolls.current >= 3) setProbeFailed(true)
      return
    }
    missedPolls.current = 0
    setProbeFailed(false)
    setStatus(next)
    const gatewayUrl = next.gatewayUrl?.replace(/\/+$/, '')
    if (next.workKey && gatewayUrl && resolveGatewayBaseUrl() === gatewayUrl) {
      saveWorkKey(next.workKey)
    }
  }, [])

  React.useEffect(() => {
    mounted.current = true
    let cancelled = false
    const poll = async () => {
      try {
        const next = await bootStatus()
        if (!cancelled) applyStatus(next)
      } catch {
        if (!cancelled) applyStatus(null)
      }
    }
    void poll()
    const timer = window.setInterval(poll, 1_000)
    return () => {
      cancelled = true
      mounted.current = false
      window.clearInterval(timer)
    }
  }, [applyStatus])

  const readyRef = React.useRef(false)
  React.useEffect(() => {
    if (status?.state !== 'ready') {
      readyRef.current = false
      return
    }
    if (!readyRef.current) {
      readyRef.current = true
      const timer = window.setTimeout(() => onReadyRef.current?.(), 900)
      return () => window.clearTimeout(timer)
    }
    // Already announced: keep nudging a reconnect while ready persists — the
    // parent only swaps us out once the stream actually connects.
    const timer = window.setInterval(() => onReadyRef.current?.(), 5_000)
    return () => window.clearInterval(timer)
  }, [status])

  const handleRetry = async () => {
    setRetrying(true)
    try {
      const next = await retryBoot()
      applyStatus(next)
      if (!next) {
        // retry_boot itself unreachable; a status poll still tells us more.
        try {
          applyStatus(await bootStatus())
        } catch {
          applyStatus(null)
        }
      }
    } catch {
      applyStatus(null)
    } finally {
      if (mounted.current) setRetrying(false)
    }
  }

  const errorText = status?.error?.trim() || ''
  const dshMissing = status?.state === 'error' && (
    status.stage === 'dsh'
    || /未找到|找不到|not\s*found|no such|dsh/i.test(errorText)
  )

  return (
    <div data-tauri-drag-region="deep" className="relative h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div className="flex-1 overflow-y-auto scroll-hover">
        <div className="min-h-full flex items-center justify-center px-6 py-10">
          <div className="w-full max-w-[380px] animate-fade-up">
            <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">正在准备鲸鱼娘</h1>
            <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
              首次启动需要拉起本地宿主与网关，稍等片刻。
            </p>

            <div className="mt-5 rounded-2xl glass-surface px-4 py-3">
              {STAGES.map((stage) => {
                const state = rowState(status, stage.id)
                return (
                  <div key={stage.id} className="flex items-center gap-2.5 py-1.5">
                    <span className="w-4 h-4 flex items-center justify-center shrink-0">
                      <RowIcon state={state} />
                    </span>
                    <span
                      className={cn(
                        'text-[13px] transition-colors',
                        state === 'pending' && 'text-[var(--text-muted)]',
                        state === 'active' && 'text-[var(--text-primary)]',
                        state === 'done' && 'text-[var(--text-secondary)]',
                        state === 'failed' && 'text-[var(--status-danger)]',
                      )}
                    >
                      {stage.label}
                    </span>
                  </div>
                )
              })}
            </div>

            {status?.state === 'ready' && (
              <div className="mt-3 flex items-center gap-2 text-[12px] text-[var(--status-success)] animate-fade-up">
                <Check className="h-3.5 w-3.5" />
                已就绪，正在进入…
              </div>
            )}

            {status?.state === 'error' && (
              <div className="mt-3 rounded-2xl px-4 py-3 text-[12px] leading-relaxed animate-fade-up
                bg-[var(--status-danger-soft)] text-[var(--status-danger)]">
                {errorText || '启动失败'}
              </div>
            )}

            {dshMissing && (
              <div className="mt-3 rounded-2xl glass-surface px-4 py-3 animate-fade-up">
                <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
                  <Terminal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  需要先安装 DeepSeek Harness CLI
                </div>
                <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
                  在终端中运行以下命令完成安装：
                </p>
                <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-pill)] px-3 py-2">
                  <code className="font-mono text-[12px] text-[var(--text-primary)] select-all truncate">
                    npm install -g @deepseek-ai/dsh
                  </code>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="复制命令"
                    title="复制命令"
                    onClick={() => {
                      void navigator.clipboard?.writeText('npm install -g @deepseek-ai/dsh').then(() => {
                        setCopiedCmd(true)
                        window.setTimeout(() => setCopiedCmd(false), 1500)
                      }).catch(() => {})
                    }}
                  >
                    {copiedCmd ? <Check className="h-3.5 w-3.5 text-[var(--status-success)]" /> : <Copy className="h-3.5 w-3.5" />}
                  </Button>
                </div>
              </div>
            )}

            {(status?.state === 'error' || probeFailed) && (
              <div className="mt-4 flex items-center gap-2 animate-fade-up">
                <Button
                  variant="primary"
                  size="md"
                  disabled={retrying}
                  onClick={() => void handleRetry()}
                >
                  {retrying
                    ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    : <RefreshCw className="h-3.5 w-3.5" />}
                  {dshMissing ? '我已安装，重试' : '重试'}
                </Button>
                {probeFailed && status?.state !== 'error' && (
                  <span className="text-[12px] text-[var(--text-muted)]">
                    暂时读不到启动状态，仍在等待后端就绪。
                  </span>
                )}
              </div>
            )}

            {(status?.hostUrl || status?.hostOrigin) && (
              <div className="mt-6 text-[12px] text-[var(--text-muted)] animate-fade-up">
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--accent-primary)] transition-colors cursor-pointer"
                  onClick={() => void openExternalTarget(status.hostUrl || status.hostOrigin!)}
                >
                  打开宿主后台（配置模型 API Key）
                  <ExternalLink className="h-3 w-3" />
                </button>
                <span className="ml-1">— 首次使用需要在后台配置大模型 Key。</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
