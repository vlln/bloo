import * as React from 'react'
import QRCode from 'qrcode'
import { Button } from '@/components/ui/button'
import { fetchFeishuSetup, openExternalTarget, updateFeishuSetup, workKey, type FeishuSetupStatus } from '@/lib/gateway'

const field = 'min-w-0 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-2 py-1.5 text-sm'
const scanLabel: Record<FeishuSetupStatus['scan']['phase'], string> = {
  idle: '', starting: '正在向飞书申请授权链接…', waiting: '等待在飞书确认授权',
  saving: '授权已确认，正在连接机器人…', authorized: '飞书授权已完成',
  expired: '授权链接已过期，请重新生成', cancelled: '已取消授权',
  denied: '飞书授权未获批准', failed: '未能完成飞书授权，请重试或使用手动接入',
}

export function FeishuSetupPanel({ onSetWorkKey }: { onSetWorkKey: (key: string) => void }) {
  const [state, setState] = React.useState<FeishuSetupStatus>()
  const [loadError, setLoadError] = React.useState('')
  const [error, setError] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [editing, setEditing] = React.useState(false)
  const [existing, setExisting] = React.useState(false)
  const [keyDraft, setKeyDraft] = React.useState('')
  const [key, setKey] = React.useState(workKey)
  const [code, setCode] = React.useState('')
  const [copied, setCopied] = React.useState(false)
  const [qrDataUrl, setQrDataUrl] = React.useState('')
  const [linkCopied, setLinkCopied] = React.useState(false)

  const scanUrl = state?.scan.url ?? ''
  const scanPhase = state?.scan.phase

  React.useEffect(() => {
    if (!scanUrl) {
      setQrDataUrl('')
      setLinkCopied(false)
      return
    }
    let cancelled = false
    void QRCode.toDataURL(scanUrl, { width: 168, margin: 1 })
      .then((url) => { if (!cancelled) setQrDataUrl(url) })
      .catch(() => { if (!cancelled) setQrDataUrl('') })
    return () => { cancelled = true }
  }, [scanUrl])

  React.useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      let delay = 2_000
      try {
        const next = await fetchFeishuSetup(controller.signal)
        if (controller.signal.aborted) return
        setState(next)
        setLoadError('')
        if (next.messageReceived) setCode('')
        if (next.scan.phase === 'starting') delay = 500
      } catch (err) {
        if (!controller.signal.aborted) setLoadError((err as Error).message)
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, delay)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [key, scanPhase === 'starting'])

  async function act(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await fn() } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }

  const live = state?.connection === 'connected'
  const scanActive = state && ['starting', 'waiting', 'saving'].includes(state.scan.phase)
  const startScan = (mode: 'create' | 'existing', appId?: string) =>
    void act(async () => setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'scan', mode, appId })))
  return (
    <section className="px-3.5 py-3 space-y-3 text-[12px] leading-relaxed" aria-label="飞书连接">
      <h3 className="text-[13px] font-medium">飞书连接</h3>
      {(!key || loadError === '工作面板访问密钥无效') ? (
        <form className="flex gap-2" onSubmit={(event) => {
          event.preventDefault()
          if (!keyDraft.trim()) return
          onSetWorkKey(keyDraft)
          setKey(workKey())
          setKeyDraft('')
          setLoadError('')
        }}>
          <input className={field} type="password" aria-label="工作面板访问密钥" placeholder="工作面板访问密钥"
            autoComplete="off" value={keyDraft} onChange={(event) => setKeyDraft(event.target.value)} required />
          <Button size="sm" type="submit">解锁</Button>
        </form>
      ) : !state ? (
        <p role="status">{loadError || '读取连接状态…'}</p>
      ) : (
        <ol className="space-y-3">
          <li>
            <p><strong>1. 用飞书授权</strong></p>
            {state.scan.phase !== 'idle' && <p role="status">{scanLabel[state.scan.phase]}</p>}
            {state.scan.error && <p role="alert" className="text-[var(--status-danger)]">{state.scan.error}</p>}
            {state.scan.url && (
              <div className="mt-2 space-y-2">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt="飞书授权二维码"
                    className="h-36 w-36 rounded-lg border border-[var(--border-hairline)] bg-white p-1.5"
                  />
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void openExternalTarget(state.scan.url!)}
                  >
                    前往飞书确认授权
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void act(async () => {
                      await navigator.clipboard.writeText(state.scan.url!)
                      setLinkCopied(true)
                    })}
                  >
                    {linkCopied ? '已复制链接' : '复制授权链接'}
                  </Button>
                </div>
                {state.scan.expiresAt && (
                  <p className="text-[var(--text-secondary)]">
                    用飞书扫码或打开链接确认，{new Date(state.scan.expiresAt).toLocaleTimeString()} 过期
                  </p>
                )}
              </div>
            )}
            {scanActive && state.scan.phase !== 'saving' && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(async () =>
                setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'cancel_scan' })))}>取消授权</Button>
            )}
            {!scanActive && !state.configured && (
              <div className="space-y-1 mt-1">
                <p>确认后自动取得应用凭证，并申请任务所需的消息和卡片权限。</p>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" disabled={busy} onClick={() => startScan('create')}>授权新建机器人</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setExisting(!existing)}>使用已有应用</Button>
                </div>
                {existing && <form className="flex gap-1" onSubmit={(event) => {
                  event.preventDefault()
                  startScan('existing', String(new FormData(event.currentTarget).get('existingAppId')))
                }}>
                  <input className={field} name="existingAppId" aria-label="已有应用的 App ID" placeholder="App ID" autoComplete="off" required />
                  <Button size="sm" type="submit" disabled={busy}>生成授权链接</Button>
                </form>}
              </div>
            )}
            {!scanActive && state.configured && !state.callbackReceived && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => startScan('existing')}>为当前应用重新授权</Button>
            )}
            {!scanActive && <details>
              <summary className="cursor-pointer">{state.configured ? '查看手动配置选项' : '无法用飞书授权？手动接入'}</summary>
              {state.configured && !editing && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>更新凭证</Button>}
              {(!state.configured || editing) && (
              <form className="space-y-2 mt-1" onSubmit={(event) => {
                event.preventDefault()
                const form = event.currentTarget
                const values = new FormData(form)
                void act(async () => {
                  setState(await updateFeishuSetup<FeishuSetupStatus>({
                    op: 'connect', appId: String(values.get('appId')), appSecret: String(values.get('appSecret')),
                  }))
                  setEditing(false)
                  setCode('')
                })
                form.reset()
              }}>
                <p>在<a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer" className="underline">飞书开发者后台</a>选择自建应用，启用机器人并发布，再填入「凭证与基础信息」里的凭证。凭证保存在本机 Gateway，不会回显。</p>
                <label className="block">App ID <input className={field} name="appId" spellCheck={false} autoComplete="off" required /></label>
                <label className="block">App Secret <input className={field} name="appSecret" type="password" autoComplete="off" required /></label>
                <Button size="sm" type="submit" disabled={busy}>校验并连接</Button>
                {editing && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>取消</Button>}
              </form>
              )}
            </details>}
          </li>
          {state.configured && <li>
            <p><strong>2. 接通飞书</strong> · {live ? '长连接在线' : state.connection === 'failed' ? '连接失败' : '等待长连接'}</p>
            {!live && <Button size="sm" variant="secondary" disabled={busy || state.connecting || scanActive}
              onClick={() => void act(async () => setState(await updateFeishuSetup<FeishuSetupStatus>({ op: 'reconnect' })))}>重新连接</Button>}
            {!state.callbackReceived && <details>
              <summary className="cursor-pointer">收不到消息或卡片？检查飞书后台</summary>
              长连接在线后，在<a href={state.consoleUrl} target="_blank" rel="noreferrer" className="underline">飞书开发者后台</a>确认应用已有
              <code> im:message:send_as_bot</code> 和 <code>im:message.p2p_msg:readonly</code>。
              将自己加入应用的可用范围。「事件配置」选长连接，添加 <code>im.message.receive_v1</code>；
              「回调配置」同样选长连接，添加新版 <code>card.action.trigger</code>，然后发布版本。
            </details>}
          </li>}
          {(live || state.messageReceived) && <li>
            <p><strong>3. 验证私聊</strong> · {state.messageReceived ? '消息已收到，身份已绑定' : '等待飞书消息'}</p>
            <a href={state.botUrl} target="_blank" rel="noreferrer" className="underline">打开飞书机器人</a>
            {!state.messageReceived && state.identityAuthorized && <p>授权已确认身份，不用配对。打开飞书私聊机器人，直接发 /task 加任务内容。</p>}
            {!state.messageReceived && !state.identityAuthorized && <>
              <Button size="sm" variant="secondary" disabled={busy || !live} onClick={() => void act(async () => {
                const result = await updateFeishuSetup<{ code: string; expiresAt: number }>({ op: 'pair' })
                setState((current) => current && { ...current, pairExpiresAt: result.expiresAt })
                setCode(result.code)
                setCopied(false)
              })}>{code || state.pairExpiresAt ? '生成新配对码' : '生成配对码'}</Button>
              {code && state.pairExpiresAt && <div className="mt-1 space-y-1">
                <p>私聊应用机器人，发送下面的命令。配对码十分钟有效，用过即失效。</p>
                <code className="break-all select-all">/bind {code}</code>
                <Button size="sm" variant="ghost" onClick={() => void act(async () => {
                  await navigator.clipboard.writeText(`/bind ${code}`)
                  setCopied(true)
                })}>{copied ? '已复制' : '复制命令'}</Button>
              </div>}
            </>}
          </li>}
          {state.messageReceived && <li>
            <p><strong>4. 验证卡片</strong> · {state.callbackReceived ? '回调已收到' : '等待卡片回调'}</p>
            <p>{state.callbackReceived ? '现在可在飞书私聊用 /task 加任务内容交办。'
              : state.identityAuthorized ? '答复首张任务卡片时会确认回调，也可以先在私聊发 /verify 测试。'
                : '点击飞书卡片里的「确认连接」。找不到卡片时，在原私聊发送 /verify 重新获取。'}</p>
          </li>}
        </ol>
      )}
      {(error || (state && loadError)) && <p role="alert" className="text-[var(--status-danger)]">{error || loadError}</p>}
    </section>
  )
}
