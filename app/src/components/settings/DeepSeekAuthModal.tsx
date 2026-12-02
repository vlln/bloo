import * as React from 'react'
import { CheckCircle2, ExternalLink, KeyRound, LogIn, LogOut, X } from 'lucide-react'
import whaleLogoMarkUrl from '@/assets/whale-logo-mark.png'
import {
  fetchModelAuth,
  openExternalTarget,
  updateModelAuth,
  type ModelAuthSnapshot,
} from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select } from '@/components/ui/select'

interface DeepSeekAuthModalProps {
  snapshot: ModelAuthSnapshot | null
  onUpdated: (next: ModelAuthSnapshot) => void
  onClose: () => void
  onToast?: (label: string) => void
}

type AuthTab = 'account' | 'apikey'

export function DeepSeekAuthModal({
  snapshot,
  onUpdated,
  onClose,
  onToast,
}: DeepSeekAuthModalProps) {
  const initialTab: AuthTab = snapshot?.apiKey.configured && snapshot?.account.status !== 'credential-stored'
    ? 'apikey'
    : snapshot?.account.available === false
      ? 'apikey'
      : 'account'
  const [tab, setTab] = React.useState<AuthTab>(initialTab)
  const [apiKeyInput, setApiKeyInput] = React.useState('')
  const [selectedModel, setSelectedModel] = React.useState(snapshot?.selection.model || 'deepseek-chat')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (snapshot?.selection.model) setSelectedModel(snapshot.selection.model)
  }, [snapshot?.selection.model])

  const attempt = snapshot?.account.attempt
  const waitingBrowser = Boolean(
    attempt && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(attempt.phase),
  )

  // Poll while waiting for browser OAuth completion.
  React.useEffect(() => {
    if (!waitingBrowser) return
    let cancelled = false
    const timer = window.setInterval(() => {
      void fetchModelAuth().then((next) => {
        if (cancelled) return
        onUpdated(next)
        if (next.account.status === 'credential-stored') {
          onToast?.('已登录 DeepSeek 账号')
          onClose()
        }
      }).catch(() => {
        // Keep polling transiently.
      })
    }, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [waitingBrowser, onUpdated, onClose, onToast])

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const modelOptions = React.useMemo(() => {
    const list = snapshot?.models?.length
      ? snapshot.models
      : [
          { id: 'deepseek-chat', label: 'DeepSeek Chat', provider: 'deepseek-official' },
          { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', provider: 'deepseek-official' },
        ]
    return list.map((m) => ({ value: m.id, label: m.label || m.id }))
  }, [snapshot?.models])

  const handleStartSignIn = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'sign_in' })
      onUpdated(next)
      if (next.account.attempt?.authorizeUrl) {
        void openExternalTarget(next.account.attempt.authorizeUrl)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '发起登录失败')
    } finally {
      setBusy(false)
    }
  }

  const handleCancelSignIn = async () => {
    if (!attempt?.id) return
    setBusy(true)
    try {
      const next = await updateModelAuth({ action: 'cancel_sign_in', attemptId: attempt.id })
      onUpdated(next)
    } finally {
      setBusy(false)
    }
  }

  const handleSignOut = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'sign_out' })
      onUpdated(next)
      onToast?.('已退出 DeepSeek 账号')
    } catch (err) {
      setError(err instanceof Error ? err.message : '退出失败')
    } finally {
      setBusy(false)
    }
  }

  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault()
    const key = apiKeyInput.trim()
    if (!key) return
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'set_api_key', apiKey: key, model: selectedModel })
      onUpdated(next)
      setApiKeyInput('')
      onToast?.('已保存 DeepSeek API Key')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const handleClearApiKey = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await updateModelAuth({ action: 'clear_api_key' })
      onUpdated(next)
      onToast?.('已清除 API Key')
    } catch (err) {
      setError(err instanceof Error ? err.message : '清除失败')
    } finally {
      setBusy(false)
    }
  }

  const handleModelChange = async (model: string) => {
    setSelectedModel(model)
    if (!snapshot?.ready) return
    const provider = snapshot.account.status === 'credential-stored' ? 'deepseek-account' : 'deepseek-official'
    try {
      const next = await updateModelAuth({ action: 'select_model', provider, model })
      onUpdated(next)
      onToast?.(`已切换模型：${model}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换模型失败')
    }
  }

  const signedIn = snapshot?.account.status === 'credential-stored'
  const hasApiKey = Boolean(snapshot?.apiKey.configured)

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="DeepSeek 模型接入"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-5 animate-fade-up"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[440px] glass-elevated rounded-[16px] overflow-hidden"
      >
        <div className="px-5 pt-5 pb-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img src={whaleLogoMarkUrl} alt="鲸鱼娘" className="h-10 w-10 rounded-[10px] object-contain shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                {snapshot?.ready ? 'DeepSeek 模型接入' : '接入 DeepSeek 开始使用'}
              </h2>
              <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
                登录 DeepSeek 账号或填写 API Key，配置完成后即可对话
              </p>
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="px-5 pb-5 space-y-4">
          <SegmentedControl
            aria-label="接入方式"
            value={tab}
            options={[
              { value: 'account', label: '登录 DeepSeek' },
              { value: 'apikey', label: '填写 API Key' },
            ]}
            onValueChange={(v) => {
              setTab(v as AuthTab)
              setError(null)
            }}
          />

          {error && (
            <div role="alert" className="px-3 py-2 rounded-[8px] bg-[var(--status-danger-soft)] text-[12px] text-[var(--status-danger)]">
              {error}
            </div>
          )}

          {tab === 'account' ? (
            <div className="space-y-3.5">
              {signedIn ? (
                <div className="p-3.5 rounded-[10px] bg-[var(--bg-surface-solid)] border border-[var(--border-subtle)] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 className="h-4 w-4 text-[var(--status-success)] shrink-0" />
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">已登录 DeepSeek 账号</span>
                  </div>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleSignOut()}>
                    <LogOut className="h-3.5 w-3.5" />
                    退出
                  </Button>
                </div>
              ) : waitingBrowser ? (
                <div className="p-3.5 rounded-[10px] bg-[var(--bg-surface-solid)] border border-[var(--border-subtle)] space-y-2.5">
                  <p className="text-[13px] text-[var(--text-primary)]">正在等待浏览器完成 DeepSeek 授权…</p>
                  <div className="flex items-center gap-2">
                    {attempt?.authorizeUrl && (
                      <Button size="sm" variant="secondary" onClick={() => void openExternalTarget(attempt.authorizeUrl!)}>
                        <ExternalLink className="h-3.5 w-3.5" />
                        重新打开授权页
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleCancelSignIn()}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  variant="primary"
                  className="w-full"
                  disabled={busy || snapshot?.account.available === false}
                  onClick={() => void handleStartSignIn()}
                >
                  <LogIn className="h-4 w-4" />
                  {snapshot?.account.available === false ? '当前环境暂不支持账号登录，请使用 API Key' : '在浏览器中登录 DeepSeek'}
                </Button>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-[12.5px] text-[var(--text-secondary)]">默认模型</span>
                <Select
                  aria-label="默认模型"
                  value={selectedModel}
                  options={modelOptions}
                  onValueChange={(v) => void handleModelChange(v)}
                />
              </div>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSaveApiKey(e)} className="space-y-3.5">
              {hasApiKey && (
                <div className="px-3 py-2 rounded-[9px] bg-[var(--bg-surface-solid)] border border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-[var(--text-secondary)] truncate">
                    当前已配置：{snapshot?.apiKey.preview || '已保存（脱敏）'}
                  </span>
                  <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void handleClearApiKey()}>
                    清除
                  </Button>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-[12px] text-[var(--text-secondary)] block">
                  DeepSeek API Key
                </label>
                <Input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={hasApiKey ? '输入新密钥以替换' : 'sk-...'}
                  autoComplete="off"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-[12.5px] text-[var(--text-secondary)]">默认模型</span>
                <Select
                  aria-label="默认模型"
                  value={selectedModel}
                  options={modelOptions}
                  onValueChange={(v) => void handleModelChange(v)}
                />
              </div>

              <Button type="submit" variant="primary" className="w-full" disabled={busy || !apiKeyInput.trim()}>
                <KeyRound className="h-4 w-4" />
                {busy ? '保存中…' : '保存并启用'}
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
