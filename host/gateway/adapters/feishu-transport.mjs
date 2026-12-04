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
    async react(messageId, emojiType) {
      const result = await authenticated(`/im/v1/messages/${encodeURIComponent(messageId)}/reactions`, 'POST', {
        reaction_type: { emoji_type: emojiType },
      })
      return { reactionId: result.data?.reaction_id }
    },
  }
}

export async function createFeishuTransport({ appId, appSecret, warn = console.warn, info = console.error,
  loadSdk = loadFeishuSdk }) {
  const { WSClient, EventDispatcher, Domain } = await loadSdk()
  const logger = { debug() {}, info() {}, warn() {}, error: () => warn('Feishu long connection reported an error') }
  let client
  return {
    ...createFeishuHttp({ appId, appSecret }),
    connectionState: () => client?.getConnectionStatus()?.state ?? 'idle',
    async start({ onMessage, onAction }) {
      const eventDispatcher = new EventDispatcher({ logger }).register({
        'im.message.receive_v1': onMessage,
        ...(onAction ? { 'card.action.trigger': onAction } : {}),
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
