import {
  activeAuthToken,
  apiUrl,
  clearDeviceToken,
  clearRelaySession,
  computeKeyFingerprint,
  deviceToken,
  extractPairTokenFromInput,
  getDiscoveredGatewayBaseUrl,
  getGatewayTransport,
  getRawHttpTransport,
  getRelayConnectionStatus,
  getRelaySession,
  hasRelaySession,
  isAllowedGatewayUrl,
  onInboxFlushed,
  ownerHeaders,
  pairWithEncodedToken,
  resolveGatewayBaseUrl,
  saveDeviceToken,
  saveWorkKey,
  setDiscoveredGatewayBaseUrl,
  subscribeRelayStatus,
  workKey,
} from './transport'

export {
  activeAuthToken,
  apiUrl,
  clearDeviceToken,
  clearRelaySession,
  computeKeyFingerprint,
  deviceToken,
  extractPairTokenFromInput,
  getGatewayTransport,
  getRelayConnectionStatus,
  getRelaySession,
  hasRelaySession,
  isAllowedGatewayUrl,
  onInboxFlushed,
  ownerHeaders,
  pairWithEncodedToken,
  resolveGatewayBaseUrl,
  saveDeviceToken,
  saveWorkKey,
  subscribeRelayStatus,
  workKey,
}

export const HOST_INVALID_KEY_ERROR = '工作面板访问密钥无效'

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: unknown }
  }).__TAURI_INTERNALS__
  return typeof tauri?.invoke === 'function'
}

export function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  const tauri = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
  }).__TAURI_INTERNALS__
  if (typeof tauri?.invoke !== 'function') return Promise.resolve(null)
  return tauri.invoke(cmd, args) as Promise<T | null>
}

export type BootStage = 'dsh' | 'plugin' | 'host' | 'gateway'

export interface BootStatus {
  state: 'not_started' | 'starting' | 'ready' | 'error'
  stage: BootStage | null
  gatewayUrl: string | null
  workKey: string | null
  hostOrigin: string | null
  /** endpoints.json host.url: the bare origin plus its auth token — the link to open in a browser. */
  hostUrl: string | null
  error: string | null
  dshPath: string | null
}

export function bootStatus(): Promise<BootStatus | null> {
  return tauriInvoke<BootStatus>('boot_status')
}

export function syncTrayDnd(dnd: boolean): Promise<void> {
  return tauriInvoke<void>('set_tray_dnd', { dnd }).then(() => undefined, () => undefined)
}

export function retryBoot(): Promise<BootStatus | null> {
  return tauriInvoke<BootStatus>('retry_boot')
}

export async function installDsh(): Promise<string> {
  if (typeof window === 'undefined' || !isTauriRuntime()) {
    throw new Error('仅桌面客户端支持一键安装')
  }
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<string>('install_dsh')
}

export async function initGatewayDiscovery(): Promise<string> {
  if (typeof window === 'undefined') return ''
  // Auto-redeem E2EE pairing link (`#pair=bloo1_...` or `?pair=bloo1_...`) or legacy LAN code,
  // then scrub the pairing secret from the address bar immediately.
  const win = window as unknown as { __blooPairError?: string }
  const params = new URLSearchParams(window.location.search)
  const rawHash = window.location.hash || ''
  const hashHasPair = /(?:^|[#&])pair=/.test(rawHash)
  const pairParam = params.get('pair')?.trim()
  const hadPairInput = Boolean(hashHasPair || params.has('pair'))
  const scrubPairFromUrl = () => {
    params.delete('pair')
    const nextSearch = params.toString()
    const cleanHash = hashHasPair ? '' : rawHash
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${cleanHash}`
    window.history?.replaceState?.(null, '', cleanUrl)
  }
  try {
    const hashToken = extractPairTokenFromInput(rawHash)
    const queryToken = pairParam ? extractPairTokenFromInput(pairParam) : null
    const encodedToken = hashToken || queryToken
    if (encodedToken) {
      await pairWithEncodedToken(encodedToken, {
        httpRequest: (url, init) => getRawHttpTransport().request(url, init),
      })
    } else if (pairParam) {
      const gwParam = params.get('gateway')?.trim()
      if (gwParam) {
        const normalized = gwParam.replace(/\/+$/, '')
        try { window.localStorage?.setItem('whale.gateway.url', normalized) } catch { /* ignore */ }
        setDiscoveredGatewayBaseUrl(normalized)
      }
      const targetBase = (gwParam || resolveGatewayBaseUrl() || window.location.origin).replace(/\/+$/, '')
      const url = new URL(`${targetBase}/gateway/devices/pair`, window.location.origin)
      if (!isAllowedGatewayUrl(url)) {
        throw new Error('配对地址无效')
      }
      const res = await getRawHttpTransport().request(url.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pairCode: pairParam,
          name: typeof navigator !== 'undefined' ? (navigator.userAgent.includes('Android') ? 'Android Browser' : 'Mobile Browser') : 'Mobile Browser',
          platform: typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent) ? 'android' : 'web',
        }),
      })
      const data = await res.json().catch(() => null) as { deviceToken?: string; error?: string } | null
      if (!res.ok || !data?.deviceToken) {
        throw new Error(data?.error || '配对码无效或已过期')
      }
      saveDeviceToken(data.deviceToken, targetBase)
    } else if (hashHasPair) {
      throw new Error('配对口令无效或已过期')
    } else {
      const gwParam = params.get('gateway')?.trim()
      if (gwParam) {
        const normalized = gwParam.replace(/\/+$/, '')
        try { window.localStorage?.setItem('whale.gateway.url', normalized) } catch { /* ignore */ }
        setDiscoveredGatewayBaseUrl(normalized)
      }
    }
  } catch (err) {
    if (hadPairInput) {
      win.__blooPairError = err instanceof Error && err.message ? err.message : '配对码无效或已过期'
    }
  } finally {
    if (hadPairInput) scrubPairFromUrl()
  }

  if (isTauriRuntime()) {
    try {
      const url = await tauriInvoke<string>('discover_gateway_url')
      if (url) setDiscoveredGatewayBaseUrl(url)
    } catch {
      // Fall back to query/localStorage/relative origin.
    }
    try {
      const status = await bootStatus()
      const reported = status?.gatewayUrl?.replace(/\/+$/, '') ?? null
      if (reported && !resolveGatewayBaseUrl()) {
        setDiscoveredGatewayBaseUrl(reported)
      }
      // The host hands us the work panel key, so the user never types it. Only
      // bind it to the gateway it was issued for (ignore ?gateway= overrides).
      if (status?.workKey && reported && resolveGatewayBaseUrl() === reported) {
        saveWorkKey(status.workKey)
      }
    } catch {
      // Older builds without boot_status just skip auto-provisioning.
    }
  }
  if (!resolveGatewayBaseUrl() && getDiscoveredGatewayBaseUrl()) {
    return getDiscoveredGatewayBaseUrl()
  }
  return resolveGatewayBaseUrl()
}

export async function fetchWork<T>(path: string, init: RequestInit = {}, _showServerError = false): Promise<T> {
  const key = activeAuthToken()
  if (!key) throw new Error('未配置工作面板访问密钥')
  const res = await getGatewayTransport().request(path, {
    ...init,
    redirect: 'error',
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    const code = typeof body?.code === 'string' ? body.code
      : typeof body?.error?.code === 'string' ? body.error.code
      : undefined
    if (typeof body?.error === 'string' && body.error.trim()) {
      throw Object.assign(new Error(body.error.trim()), { status: res.status, ...(code ? { code } : {}) })
    }
    throw Object.assign(new Error(res.status === 409 ? '状态已变更，请重试'
      : res.status === 403 ? '访问密钥无效'
      : res.status === 400 ? '请求参数无效'
      : res.status === 502 ? '后台宿主未连接（dsh 未响应）'
      : res.status === 503 ? '后台服务正在启动…' : '服务暂不可用'), { status: res.status })
  }
  return res.json()
}

export async function openPathWithSystem(pathOrUrl: string): Promise<'opened' | 'copied'> {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    window.open(pathOrUrl, '_blank', 'noopener,noreferrer')
    return 'opened'
  }
  if (isTauriRuntime()) {
    try {
      await tauriInvoke('open_path', { path: pathOrUrl })
      return 'opened'
    } catch {
      // Fall back to clipboard copy below.
    }
  }
  try {
    await navigator.clipboard.writeText(pathOrUrl)
  } catch {
    // Ignore clipboard permission errors.
  }
  return 'copied'
}

/** URLs and paths alike through the OS handler — the system browser opens links. */
export async function openExternalTarget(pathOrUrl: string): Promise<'opened' | 'copied'> {
  if (isTauriRuntime()) {
    try {
      await tauriInvoke('open_path', { path: pathOrUrl })
      return 'opened'
    } catch {
      // Fall back to the generic opener below.
    }
  }
  return openPathWithSystem(pathOrUrl)
}

export async function focusMainWindow(): Promise<boolean> {
  try {
    await tauriInvoke('focus_main_window')
    return true
  } catch {
    return false
  }
}

/**
 * Attachments ride with the message into DSH's own attachment store. The paperclip asks
 * the native chooser for real paths (the webview's file input only exposes names) and a
 * drag-in comes with paths from the window; the host reads those files. Pasted content
 * has no file behind it and is sent as bytes.
 */
export async function pickFiles(): Promise<string[] | null> {
  if (!isTauriRuntime()) return null
  return (await tauriInvoke<string[]>('pick_files')) ?? []
}

/** Settings' note-library picker: one folder's real path, null when cancelled or outside the desktop shell. */
export async function pickFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null
  return (await tauriInvoke<string | null>('pick_folder')) ?? null
}

/** Files dragged onto the main window, with their real paths; `over` tracks the hover. */
export function onWindowFileDrop(handlers: { over: (active: boolean) => void; drop: (paths: string[]) => void }): () => void {
  if (!isTauriRuntime()) return () => {}
  let unlisten: (() => void) | null = null
  let cancelled = false
  void import('@tauri-apps/api/webview')
    .then(({ getCurrentWebview }) => getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload
      if (p.type === 'over' || p.type === 'enter') handlers.over(true)
      else if (p.type === 'leave') handlers.over(false)
      else if (p.type === 'drop') {
        handlers.over(false)
        if (p.paths.length) handlers.drop(p.paths)
      }
    }))
    .then((off) => { if (cancelled) off(); else unlisten = off })
    .catch(() => {})
  return () => { cancelled = true; unlisten?.() }
}

/** The pet window's saved visibility (what the next launch restores), or null outside Tauri. */
export async function getPetWindowVisible(): Promise<boolean | null> {
  const state = await tauriInvoke<{ pet?: { visible?: boolean } | null }>('get_shell_state').catch(() => null)
  if (!state) return null
  return state.pet?.visible ?? true
}

/** Follows visibility changes from anywhere (settings, tray, the pet's own menu). */
export function onPetWindowVisibility(handler: (visible: boolean) => void): () => void {
  let unlisten: (() => void) | null = null
  let cancelled = false
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<{ visible: boolean }>('pet://visibility', (ev) => handler(Boolean(ev.payload?.visible))))
    .then((off) => { if (cancelled) off(); else unlisten = off })
    .catch(() => {})
  return () => { cancelled = true; unlisten?.() }
}

export async function togglePetWindow(visible?: boolean): Promise<boolean> {
  try {
    return Boolean(await tauriInvoke('toggle_pet_window', { visible: visible ?? null }))
  } catch {
    return false
  }
}
