// Gateway ChannelAdapter for desktop/pet (Pet bubble & expandable conversation panel).
import { createInboundEnvelope, extractPlainText } from '../../protocol/envelope.mjs'

export const DESKTOP_PET_BODY_CAPABILITIES = Object.freeze({
  coreStates: Object.freeze(['idle', 'working', 'waiting_user', 'dnd']),
  extendedActivities: Object.freeze(['thinking', 'coding', 'browsing', 'sleeping']),
  supportedMoods: Object.freeze(['calm', 'smile', 'happy', 'curious', 'shy', 'sad', 'focused']),
  supportsWhisper: true,
  supportedCues: Object.freeze([
    { name: 'wave', category: 'greet', channel: 'body', description: '挥手打招呼' },
    { name: 'hop', category: 'celebrate', channel: 'body', description: '原地小跳庆祝' },
    { name: 'surprise', category: 'alert', channel: 'body', description: '惊讶提醒' },
    { name: 'face_toward', category: 'body', channel: 'body', description: '原地侧身（side: left|right）' },
    { name: 'walk_to', category: 'move', channel: 'body', description: '走到或游到桌面位置（x, y?, space?）' },
    { name: 'point_at', category: 'point', channel: 'body', description: '指向屏幕像素坐标（x, y, stand_at?, look_back_ms?）' },
    { name: 'nod', category: 'ack', channel: 'head', description: '轻点头回应' },
    { name: 'shake_head', category: 'reject', channel: 'head', description: '轻轻摇头' },
    { name: 'expression', category: 'emotion', channel: 'face', description: '独立表情叠加（preset, weight?）' },
    { name: 'tilt_head', category: 'emotion', channel: 'head', description: '歪头倾听（side: left|right）' },
    { name: 'look_at', category: 'gaze', channel: 'gaze', description: '看向指定方向或屏幕坐标（target 或 x, y）' },
    { name: 'set_energy', category: 'emotion', channel: 'energy', description: '调整动作精力与幅度（value: 0..1）' },
  ]),
  supportedInteractions: Object.freeze([
    'activate',
    'bubble_click',
    'file_drop',
    'utterance',
    'tap',
    'pet',
    'poke',
  ]),
  interactionZones: Object.freeze([
    'crown',
    'leftFin',
    'rightFin',
    'leftCheek',
    'rightCheek',
    'body',
    'bubble',
  ]),
})

export const DESKTOP_PET_CAPABILITIES = Object.freeze({
  forms: Object.freeze(['line', 'question']),
  blocks: Object.freeze(['text', 'image', 'action_group']),
  canAsk: true,
  canInterrupt: true,
  streaming: false,
  body: DESKTOP_PET_BODY_CAPABILITIES,
})

export const DESKTOP_PANEL_CAPABILITIES = Object.freeze({
  forms: Object.freeze(['line', 'card', 'question', 'digest']),
  blocks: Object.freeze(['text', 'code', 'image', 'file', 'action_group']),
  canAsk: true,
  canInterrupt: true,
  streaming: true,
})

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

function readJson(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limitBytes) {
        reject(Object.assign(new Error('Body too large'), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        resolve({})
      }
    })
    req.on('error', reject)
  })
}

export function createDesktopClientAdapter({
  surface = 'pet',
  id,
  sharedState,
  onDeliver,
  onPresence,
  /** Optional probe () => boolean telling whether any desktop client holds this
   *  surface's SSE stream/poll alive; drives listChannelStates() online status. */
  isConnected,
} = {}) {
  const isPanel = surface === 'panel'
  const adapterId = id || (isPanel ? 'desktop:panel' : 'desktop:pet')
  const capabilities = isPanel ? DESKTOP_PANEL_CAPABILITIES : DESKTOP_PET_CAPABILITIES
  const state = sharedState ?? {
    messages: [],
    delivered: [],
    pendingQuestion: null,
    presence: { running: false, activeTasks: 0, motionSlot: 'idle', busy: false },
  }
  let inboundHandler = null

  const adapter = {
    id: adapterId,
    capabilities,

    getState() {
      // Status must reflect real client connectivity, not mere adapter existence:
      // the adapter is always registered, so 'online' without this probe was a lie.
      return {
        status: typeof isConnected === 'function' && isConnected() ? 'online' : 'offline',
      }
    },

    async start(onInbound) {
      inboundHandler = onInbound
    },

    async stop() {
      inboundHandler = null
    },

    async deliver(envelope) {
      state.delivered.push(envelope)
      const text = extractPlainText(envelope)
      const images = (envelope.blocks ?? [])
        .filter((b) => b.type === 'image')
        .map((b) => ({ url: b.url || b.pathOrUrl, caption: b.caption }))
      state.messages.push({
        id: envelope.id,
        role: 'her',
        text,
        form: envelope.form,
        taskId: envelope.taskId,
        at: envelope.createdAt,
        proactive: !envelope.sourceChannelId,
        images,
        blocks: envelope.blocks,
      })
      if (state.messages.length > 200) state.messages.splice(0, state.messages.length - 200)

      if (envelope.form === 'question') {
        const actionsBlock = (envelope.blocks ?? []).find((b) => b.type === 'action_group')
        state.pendingQuestion = {
          envelopeId: envelope.id,
          taskId: envelope.taskId || '',
          at: envelope.createdAt,
          prompt: text,
          options: actionsBlock?.actions ?? [],
        }
      }
      await onDeliver?.(envelope)
      return { delivered: true, externalId: envelope.id }
    },

    async syncPresence(nextState) {
      state.presence = { ...state.presence, ...nextState }
      await onPresence?.(state.presence)
    },

    /** Submit desktop panel/pet speech through Gateway into Path A or Path B. */
    async sendSay({ text = '', images = [], replyTo, target, senderId = 'owner' } = {}) {
      if (!inboundHandler) throw new Error(`${adapterId} is not attached to Gateway`)
      const envelope = createInboundEnvelope({
        channelId: adapterId,
        senderId,
        text,
        images,
        replyTo,
        target,
      })
      state.messages.push({
        id: envelope.id,
        role: 'user',
        text,
        at: envelope.receivedAt,
        proactive: false,
      })
      if (state.pendingQuestion && replyTo?.envelopeId === state.pendingQuestion.envelopeId) {
        state.pendingQuestion = null
      }
      return inboundHandler(envelope)
    },

    recentMessages(limit = 20) {
      return {
        messages: state.messages.slice(-limit),
        hasMore: state.messages.length > limit,
        running: Boolean(state.presence?.running),
        presence: { ...state.presence },
        pendingQuestion: state.pendingQuestion,
      }
    },

    get deliveredEnvelopes() {
      return state.delivered
    },

    async handleHttpRequest(req, res, gateway) {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (req.method === 'GET' && url.pathname === '/whale/talk/recent') {
        sendJson(res, 200, adapter.recentMessages(20))
        return true
      }
      if (req.method === 'GET' && url.pathname === '/whale/presence') {
        sendJson(res, 200, { ok: true, presence: gateway.getPresence() })
        return true
      }
      if (req.method === 'POST' && url.pathname === '/whale/talk/say') {
        const body = await readJson(req)
        const text = String(body?.text ?? '').trim()
        const images = Array.isArray(body?.images) ? body.images : []
        if (!text && images.length === 0 && !body?.replyTo?.actionId) {
          sendJson(res, 400, { accepted: false, error: 'empty' })
          return true
        }
        const routed = await adapter.sendSay({
          text,
          images,
          replyTo: body?.replyTo,
          target: body?.target,
        })
        sendJson(res, 200, { accepted: true, routed })
        return true
      }
      return false
    },
  }

  return adapter
}

export async function registerDesktopChannels(gateway, options = {}) {
  const sharedState = {
    messages: [],
    delivered: [],
    pendingQuestion: null,
    presence: { running: false, activeTasks: 0, motionSlot: 'idle', busy: false },
  }
  const probe = typeof gateway?.isDesktopConnected === 'function'
    ? (surfaceId) => gateway.isDesktopConnected(surfaceId)
    : undefined
  const pet = createDesktopClientAdapter({ ...options, surface: 'pet', sharedState, isConnected: probe ? () => probe('desktop:pet') : undefined })
  const panel = createDesktopClientAdapter({
    ...options,
    surface: 'panel',
    sharedState,
    isConnected: probe ? () => probe('desktop:panel') : undefined,
    // Share HTTP routes via pet adapter so routes handle once cleanly.
  })
  panel.handleHttpRequest = undefined
  await gateway.registerChannel(pet)
  await gateway.registerChannel(panel)
  return { pet, panel, sharedState }
}
