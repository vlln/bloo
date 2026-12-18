import { loadFeishuSdk } from '../feishu-sdk.mjs'

const origin = 'https://open.feishu.cn'

export function createFeishuHttp({ appId, appSecret, fetchImpl = fetch }) {
  let token, refreshAt, refreshing

  async function request(path, method, data, accessToken) {
    const response = await fetchImpl(origin + '/open-apis' + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(8_000),
      redirect: 'error',
    })
    const payload = await response.json()
    if (!response.ok || payload?.code !== 0) {
      const code = Number.isSafeInteger(payload?.code) ? payload.code : response.status
      throw Object.assign(new Error(`Feishu API failed (${code})`), { code, status: response.status })
    }
    return payload
  }

  async function getToken() {
    if (token && Date.now() < refreshAt) return token
    refreshing ??= request('/auth/v3/tenant_access_token/internal', 'POST', { app_id: appId, app_secret: appSecret })
      .then((result) => {
        if (!result.tenant_access_token || !Number.isFinite(result.expire)) throw new Error('Invalid Feishu token response')
        token = result.tenant_access_token
        refreshAt = Date.now() + Math.max(0, result.expire - 60) * 1_000
        return token
      }).finally(() => { refreshing = null })
    return refreshing
  }

  async function authenticated(path, method, body) {
    try {
      return await request(path, method, body, await getToken())
    } catch (error) {
      if (error.status !== 401 && ![99991661, 99991663, 99991664, 99991668].includes(error.code)) throw error
      refreshAt = 0
      return request(path, method, body, await getToken())
    }
  }

  return {
    async getBotOpenId() {
      const result = await authenticated('/bot/v3/info', 'GET')
      return result.bot?.open_id
    },
    async reply({ rootId, group, id, text, card }) {
      const result = await authenticated(`/im/v1/messages/${encodeURIComponent(rootId)}/reply`, 'POST', {
        msg_type: card ? 'interactive' : 'text',
        content: JSON.stringify(card ?? { text }),
        reply_in_thread: group,
        uuid: id,
      })
      const messageId = result.data?.message_id
      if (!/^om_[\w-]+$/.test(messageId ?? '')) throw new Error('Feishu did not confirm a message ID')
      return { externalId: messageId }
    },
    /** Start a new message in the owner's private chat (no message to reply to). */
    async send({ openId, id, text, card }) {
      const result = await authenticated('/im/v1/messages?receive_id_type=open_id', 'POST', {
        receive_id: openId,
        msg_type: card ? 'interactive' : 'text',
        content: JSON.stringify(card ?? { text }),
        uuid: id,
      })
      const messageId = result.data?.message_id
      if (!/^om_[\w-]+$/.test(messageId ?? '')) throw new Error('Feishu did not confirm a message ID')
      return { externalId: messageId }
    },
    /** Re-render a card sent earlier (it must carry config.update_multi). */
    async update(messageId, card) {
      await authenticated(`/im/v1/messages/${encodeURIComponent(messageId)}`, 'PATCH', { content: JSON.stringify(card) })
    },
    /** Upload a local image buffer as a Feishu image resource; returns image_key. */
    async uploadImage(bytes, filename = 'image.png') {
      const form = new FormData()
      form.append('image_type', 'message')
      form.append('image', new Blob([bytes]), filename)
      const response = await fetchImpl(origin + '/open-apis/im/v1/images', {
        method: 'POST',
        headers: { authorization: `Bearer ${await getToken()}` },
        body: form,
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      })
      const payload = await response.json()
      if (!response.ok || payload?.code !== 0 || !payload?.data?.image_key) {
        const code = Number.isSafeInteger(payload?.code) ? payload.code : response.status
        throw Object.assign(new Error(`Feishu image upload failed (${code})`), { code, status: response.status })
      }
      return payload.data.image_key
    },
    /** Send (or reply) a pure image message. Falls back through the same uuid discipline as text. */
    async sendImage({ openId, rootId, id, imageKey }) {
      const body = { msg_type: 'image', content: JSON.stringify({ image_key: imageKey }), uuid: id }
      const result = rootId
        ? await authenticated(`/im/v1/messages/${encodeURIComponent(rootId)}/reply`, 'POST', { ...body, reply_in_thread: false })
        : await authenticated('/im/v1/messages?receive_id_type=open_id', 'POST', { ...body, receive_id: openId })
      const messageId = result.data?.message_id
      if (!/^om_[\w-]+$/.test(messageId ?? '')) throw new Error('Feishu did not confirm a message ID')
      return { externalId: messageId }
    },
    /** Upload a local file buffer as a Feishu file resource; returns file_key. */
    async uploadFile(bytes, filename = 'file', fileType = 'stream') {
      const form = new FormData()
      form.append('file_type', fileType)
      form.append('file_name', filename)
      form.append('file', new Blob([bytes]), filename)
      const response = await fetchImpl(origin + '/open-apis/im/v1/files', {
        method: 'POST',
        headers: { authorization: `Bearer ${await getToken()}` },
        body: form,
        signal: AbortSignal.timeout(30_000),
        redirect: 'error',
      })
      const payload = await response.json()
      if (!response.ok || payload?.code !== 0 || !payload?.data?.file_key) {
        const code = Number.isSafeInteger(payload?.code) ? payload.code : response.status
        throw Object.assign(new Error(`Feishu file upload failed (${code})`), { code, status: response.status })
      }
      return payload.data.file_key
    },
    /** Send (or reply) a pure file message. */
    async sendFile({ openId, rootId, id, fileKey }) {
      const body = { msg_type: 'file', content: JSON.stringify({ file_key: fileKey }), uuid: id }
      const result = rootId
        ? await authenticated(`/im/v1/messages/${encodeURIComponent(rootId)}/reply`, 'POST', { ...body, reply_in_thread: false })
        : await authenticated('/im/v1/messages?receive_id_type=open_id', 'POST', { ...body, receive_id: openId })
      const messageId = result.data?.message_id
      if (!/^om_[\w-]+$/.test(messageId ?? '')) throw new Error('Feishu did not confirm a message ID')
      return { externalId: messageId }
    },
    async react(messageId, emojiType) {
      const result = await authenticated(`/im/v1/messages/${encodeURIComponent(messageId)}/reactions`, 'POST', {
        reaction_type: { emoji_type: emojiType },
      })
      return { reactionId: result.data?.reaction_id }
    },
    // Un-react without stored state: list the platform's reactions of this emoji type,
    // find the one our app posted, delete it by id. The platform itself is the lookup —
    // tracking reaction_id locally would be second state, querying it is derivation.
    async unreact(messageId, emojiType) {
      const list = await authenticated(
        `/im/v1/messages/${encodeURIComponent(messageId)}/reactions?reaction_type=${encodeURIComponent(emojiType)}`,
        'GET',
      )
      const items = Array.isArray(list?.data?.items) ? list.data.items : []
      // operator_type 'app' marks reactions the bot itself added (vs the owner's).
      const mine = items.find((r) => r?.operator_type === 'app' || r?.operator?.operator_type === 'app') ?? items[0]
      if (!mine?.reaction_id) return { removed: false, reason: 'no platform reaction found' }
      await authenticated(
        `/im/v1/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(mine.reaction_id)}`,
        'DELETE',
      )
      return { removed: true }
    },
  }
}

export async function createFeishuTransport({ appId, appSecret, warn = console.warn, info = console.error,
  loadSdk = loadFeishuSdk }) {
  const { WSClient, EventDispatcher, Domain } = await loadSdk()
  let lastErrMsg = ''
  let lastErrAt = 0
  const formatSdkErr = (args) => {
    const parts = args
      .map((a) => {
        if (typeof a === 'string') return a
        if (a instanceof Error) return a.message
        if (a && typeof a === 'object') return a.message || a.msg || a.code || JSON.stringify(a)
        return String(a ?? '')
      })
      .filter(Boolean)
    const raw = parts.join(' ').replace(/\s+/g, ' ').trim()
    return raw.slice(0, 240)
  }
  const logger = {
    debug() {},
    info() {},
    warn() {},
    error: (...args) => {
      const detail = formatSdkErr(args)
      const msg = detail ? `Feishu long connection error: ${detail}` : 'Feishu long connection reported an error'
      const now = Date.now()
      if (msg === lastErrMsg && now - lastErrAt < 30_000) return
      lastErrMsg = msg
      lastErrAt = now
      warn(msg)
    },
  }
  let client
  return {
    ...createFeishuHttp({ appId, appSecret }),
    connectionState: () => client?.getConnectionStatus()?.state ?? 'idle',
    async start({ onMessage, onAction, onReaction }) {
      const eventDispatcher = new EventDispatcher({ logger }).register({
        'im.message.receive_v1': onMessage,
        ...(onAction ? { 'card.action.trigger': onAction } : {}),
        ...(onReaction ? { 'im.message.reaction.created_v1': onReaction, 'im.message.reaction.deleted_v1': onReaction } : {}),
      })
      client = new WSClient({ appId, appSecret, domain: Domain.Feishu, logger,
        handshakeTimeoutMs: 8_000, wsConfig: { pingTimeout: 10 },
        onReady: () => info('Feishu long connection ready'),
        onReconnecting: () => info('Feishu long connection reconnecting'),
        onReconnected: () => info('Feishu long connection reconnected'),
        onError: () => warn('Feishu long connection could not reconnect'),
      })
      await client.start({ eventDispatcher })
    },
    stop() {
      client?.close({ force: true })
      client = undefined
    },
  }
}
