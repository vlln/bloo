import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { createFeishuChannelAdapter } from './adapters/channel-feishu.mjs'
import { createFeishuTransport } from './adapters/feishu-transport.mjs'
import { loadFeishuSdk } from './feishu-sdk.mjs'

class SetupError extends Error {
  constructor(statusCode, message) {
    super(message)
    this.statusCode = statusCode
  }
}
const appIdPattern = /^cli_[a-f0-9]{16}$/i
const appSecretPattern = /^[!-~]{8,256}$/
const openIdPattern = /^ou_[\w-]{1,125}$/
const activeScan = (scan) => ['starting', 'waiting', 'saving'].includes(scan?.phase)

async function registerFeishuApp(options) {
  const { registerApp } = await loadFeishuSdk()
  return registerApp(options)
}

function safeLauncher(value, appId) {
  const url = new URL(value)
  const query = url.searchParams
  const target = query.getAll('clientID')
  const create = query.getAll('createOnly')
  if (url.origin !== 'https://open.feishu.cn' || url.pathname !== '/page/launcher' || url.username || url.password
    || query.getAll('tp').join() !== 'sdk' || query.getAll('addons').length !== 1 || !query.get('addons')
    || (appId ? target.length !== 1 || target[0] !== appId || create.length : target.length || create.join() !== 'true')) {
    throw new Error('Unexpected Feishu authorization link')
  }
  return url.href
}

export function createFeishuSetup({ dataDir, registerChannel, createTransport = createFeishuTransport,
  registerApp = registerFeishuApp, adapterOptions = {}, warn = console.warn } = {}) {
  const path = join(dataDir, 'feishu-credentials.json')
  let adapter, transport, close, saved, busy, failed, scan

  function status() {
    const state = transport?.connectionState()
    return {
      configured: Boolean(saved), connecting: Boolean(busy),
      ...(saved ? {
        botUrl: `https://applink.feishu.cn/client/bot/open?appId=${saved.appId}`,
        consoleUrl: `https://open.feishu.cn/app/${saved.appId}`,
      } : {}),
      identityAuthorized: false,
      connection: state === 'connected' ? 'connected' : failed || state === 'failed' ? 'failed' : saved ? 'waiting' : 'idle',
      messageReceived: false, pairExpiresAt: null,
      ...adapter?.setupStatus(),
      scan: scan ? {
        phase: scan.phase,
        ...(scan.error ? { error: scan.error } : {}),
        ...(scan.phase === 'waiting' && scan.expiresAt > Date.now() ? { url: scan.url, expiresAt: scan.expiresAt } : {}),
      } : { phase: 'idle' },
    }
  }

  async function save(credentials) {
    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    const temp = join(dataDir, `.feishu-credentials-${randomUUID()}`)
    try {
      await writeFile(temp, JSON.stringify(credentials), { flag: 'wx', mode: 0o600, flush: true })
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true })
    }
  }

  async function connect(credentials, { persist = false, validate = false } = {}) {
    if (busy) throw new SetupError(409, '连接操作正在进行')
    busy = true
    failed = false
    try {
      const next = await createTransport(credentials)
      if (validate) {
        const botId = await next.getBotOpenId().catch(() => null)
        if (!botId?.startsWith('ou_')) throw new SetupError(400, '校验失败。检查凭证，确认机器人能力已开启并发布')
      }
      if (persist) await save(credentials)
      saved = credentials
      await close?.()
      close = undefined
      const channel = createFeishuChannelAdapter({
        ...adapterOptions, appId: credentials.appId, dataDir, transport: next,
        authorizedOpenId: credentials.authorizedOpenId,
      })
      transport = next
      adapter = channel
      try {
        close = await registerChannel(channel)
      } catch (error) {
        await channel.stop().catch(() => {})
        throw error
      }
    } catch (error) {
      failed = true
      if (error instanceof SetupError) throw error
      throw new SetupError(502, '无法启动飞书连接，请重试')
    } finally {
      busy = false
    }
    return status()
  }

  async function authorize(job, appId) {
    const { controller } = job
    let timeout
    function expireAfter(ms) {
      clearTimeout(timeout)
      timeout = setTimeout(() => {
        job.phase = 'expired'
        delete job.url
        controller.abort()
      }, ms)
      timeout.unref()
    }
    // Budget for reaching the QR stage only; once the code is on screen the
    // provider's own expiry (expireIn, via onQRCodeReady) drives the timeout.
    expireAfter(60_000)
    try {
      const result = await registerApp({
        domain: 'accounts.feishu.cn', source: 'whale-girl-bot', signal: controller.signal,
        ...(appId ? { appId } : {
          createOnly: true,
          appPreset: {
            name: '{user} 的蓝莓鲸',
            desc: '你的常驻个人助手 Bloo，私聊就能对话。',
            avatar: process.env.WHALE_FEISHU_AVATAR_URL || 'https://raw.githubusercontent.com/vlln/bloo/main/app/src/assets/whale-avatar.png',
          },
        }),
        addons: {
          preset: false,
          // im:resource — sticker/image upload; im:message.reactions:read — inbound reaction events.
          scopes: { tenant: ['im:message:send_as_bot', 'im:message.p2p_msg:readonly', 'im:message.reactions:write_only', 'im:resource', 'im:message.reactions:read'] },
          events: { items: { tenant: ['im.message.receive_v1', 'im.message.reaction.created_v1', 'im.message.reaction.deleted_v1'] } },
          callbacks: { items: ['card.action.trigger'] },
        },
        onQRCodeReady({ url, expireIn }) {
          if (controller.signal.aborted) return
          const expiresAt = Date.now() + Number(expireIn) * 1000
          job.url = safeLauncher(url, appId)
          const remaining = expiresAt - Date.now()
          if (!Number.isSafeInteger(expiresAt) || remaining <= 0 || remaining > 60 * 60_000) throw new Error('Invalid Feishu authorization expiry')
          job.expiresAt = expiresAt
          job.phase = 'waiting'
          expireAfter(remaining)
        },
      })
      if (controller.signal.aborted) return
      if (job.phase !== 'waiting' || Date.now() >= job.expiresAt) {
        job.phase = 'expired'
        return
      }
      clearTimeout(timeout)
      job.phase = 'saving'
      const { client_id: nextAppId, client_secret: appSecret, user_info: user } = result
      if (!appIdPattern.test(nextAppId ?? '') || (appId && nextAppId !== appId)
        || typeof appSecret !== 'string' || !appSecretPattern.test(appSecret) || user?.tenant_brand === 'lark') {
        throw new Error('Feishu authorization returned unexpected credentials')
      }
      const authorizedOpenId = saved?.authorizedOpenId
        ?? (typeof user?.open_id === 'string' && openIdPattern.test(user.open_id) ? user.open_id : undefined)
      await connect({ appId: nextAppId, appSecret, authorizedOpenId }, { persist: true })
      delete job.error
      job.phase = 'authorized'
    } catch (error) {
      if (controller.signal.aborted) return
      job.phase = error?.code === 'expired_token' ? 'expired' : error?.code === 'access_denied' ? 'denied' : 'failed'
      job.error = String(error?.message ?? error)
    } finally {
      clearTimeout(timeout)
      delete job.url
    }
  }

  return {
    status,
    startScan(input) {
      if (busy || activeScan(scan)) throw new SetupError(409, '已有飞书授权正在进行')
      const enteredId = typeof input.appId === 'string' ? input.appId.trim() : ''
      const appId = input.mode === 'existing' ? saved?.appId ?? enteredId : undefined
      if (!(input.mode === 'create' || input.mode === 'existing')
        || (input.mode === 'create' && saved) || (input.mode === 'existing' && !appIdPattern.test(appId))) {
        throw new SetupError(400, '请选择新建应用或填写已有应用的 App ID')
      }
      scan = { phase: 'starting', controller: new AbortController() }
      scan.pending = authorize(scan, appId)
      return status()
    },
    cancelScan() {
      if (scan?.phase === 'saving') throw new SetupError(409, '飞书已授权，正在保存')
      if (activeScan(scan)) {
        scan.phase = 'cancelled'
        scan.controller.abort()
        delete scan.url
      }
      return status()
    },
    async configure(input) {
      if (activeScan(scan)) throw new SetupError(409, '请先结束当前扫码授权')
      const appId = typeof input?.appId === 'string' ? input.appId.trim() : ''
      const appSecret = typeof input?.appSecret === 'string' ? input.appSecret.trim() : ''
      if (!appIdPattern.test(appId) || !appSecretPattern.test(appSecret)) throw new SetupError(400, '请输入有效的 App ID 和 App Secret')
      if (saved && saved.appId !== appId) throw new SetupError(409, '已绑定其他应用，不能在此处更换 App ID')
      return connect({ appId, appSecret, authorizedOpenId: saved?.authorizedOpenId }, { persist: true, validate: true })
    },
    reconnect() {
      if (activeScan(scan)) throw new SetupError(409, '请先结束当前扫码授权')
      if (!saved) throw new SetupError(409, '请先保存应用凭证')
      return connect(saved)
    },
    pair() {
      if (busy || status().connection !== 'connected' || !adapter) throw new SetupError(409, '请等长连接就绪后再生成配对码')
      const code = adapter.newPairCode()
      return { code, expiresAt: adapter.setupStatus().pairExpiresAt }
    },
    async restore(credentials) {
      let initial = credentials
      try {
        if (!initial) {
          const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
          try {
            const metadata = await file.stat()
            if (!metadata.isFile() || (metadata.mode & 0o077)) throw new Error('Feishu credentials have unsafe permissions')
            initial = JSON.parse(await file.readFile('utf8'))
          } finally {
            await file.close()
          }
        }
        if (!appIdPattern.test(initial?.appId ?? '') || typeof initial?.appSecret !== 'string' || !appSecretPattern.test(initial.appSecret)) {
          throw new Error('Invalid Feishu credentials')
        }
        if (initial.authorizedOpenId !== undefined &&
          (typeof initial.authorizedOpenId !== 'string' || !openIdPattern.test(initial.authorizedOpenId))) throw new Error('Invalid Feishu identity')
        saved = initial
        await connect(saved)
      } catch (error) {
        if (error.code !== 'ENOENT') {
          failed = true
          warn('Feishu setup could not restore the saved connection')
        }
      }
    },
    async stop() {
      if (scan?.phase === 'saving') await scan.pending
      else scan?.controller.abort()
      await close?.()
    },
  }
}
