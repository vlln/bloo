import { promoMessages } from './promo-text'
import type { UiLocale } from '@/lib/locale'

/**
 * DEV only: an in-page fake gateway for promo renders of the real <App />.
 * Intercepts fetch / EventSource aimed at PROMO_GATEWAY and answers from `routes`;
 * everything else (Vite, assets) goes to the network. Every request is logged so the
 * set of routes a scene needs is discovered, not guessed.
 */

export const PROMO_GATEWAY = 'http://127.0.0.1:9'

type Handler = (url: URL, init?: RequestInit) => unknown

class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSED = 2
  readyState = 0
  withCredentials = false
  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  readonly url: string

  constructor(url: string | URL) {
    super()
    this.url = String(url)
    const u = new URL(this.url, window.location.href)
    promoGateway.log.push(`SSE ${u.pathname}${u.search}`)
    promoGateway.streams.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      const e = new Event('open')
      this.onopen?.(e)
      this.dispatchEvent(e)
      this.emit('ready', { presence: promoGateway.presence, outboxSeq: 0 })
    })
  }

  /** Push one server event (named or plain `message`) to every listener. */
  emit(type: string, data: unknown) {
    const e = new MessageEvent(type, { data: typeof data === 'string' ? data : JSON.stringify(data) })
    if (type === 'message') this.onmessage?.(e)
    this.dispatchEvent(e)
  }

  close() {
    this.readyState = 2
  }
}

export const promoGateway = {
  log: [] as string[],
  errors: [] as string[],
  inflight: 0,
  routes: new Map<string, Handler>(),
  streams: [] as FakeEventSource[],
  /** Presence sent with `ready` and on every `setPresence`; scenes mutate it per frame. */
  presence: {
    personaName: '',
    coreState: 'idle',
    activity: 'idle',
    mood: 'calm',
    dnd: false,
    busy: false,
    running: false,
    activeTasks: 0,
    workers: [],
  } as Record<string, unknown>,
  /** Broadcast one SSE event to every open stream. */
  emit(type: string, data: unknown) {
    for (const s of this.streams) if (s.readyState === 1) s.emit(type, data)
  },
  setPresence(patch: Record<string, unknown>) {
    this.presence = { ...this.presence, ...patch }
    this.emit('presence', this.presence)
  },
  /** Data stages of the loaded fixture. */
  stages: {} as Record<string, () => void>,
  /** Swap to a data stage, then make the app refetch the way the host does: a busy -> idle presence edge. */
  applyStage(name: string) {
    this.stages[name]?.()
    this.setPresence({ busy: true })
    this.setPresence({ busy: false })
  },
}

// Defaults the shell needs to come online; scenes override or add routes.
const defaults: Record<string, Handler> = {
  '/gateway/history': () => ({ ok: true, items: [], outboxSeq: 0, hasMore: false, nextCursor: null }),
  '/gateway/model-auth': () => ({
    ok: true,
    ready: true,
    account: { available: true, status: 'credential-stored', attempt: null },
    apiKey: { configured: false },
    selection: { provider: 'deepseek', model: 'deepseek-chat' },
    models: [],
  }),
  '/gateway/agents': () => ({ ok: true, agents: [], workerPresets: [] }),
  '/gateway/host/matters': () => ({ ok: true, version: 3, projects: [], matters: [] }),
  '/gateway/persona': () => ({ ok: true, identity: '', values: '', soul: '', summary: '' }),
  '/gateway/reactions': () => ({ ok: true, reactions: {} }),
  '/gateway/host/feed': () => ({ ok: true, entries: [], unreadCount: 0, readCursor: null, nextCursor: null }),
  '/gateway/artifacts': () => ({ ok: true, artifacts: [] }),
  '/gateway/goals': () => ({ ok: true, goals: [] }),
  '/gateway/memory/cqrs': () => ({
    ok: true,
    hot: { rootDir: '', path: '', content: '', lines: 0, overLimit: false, hash: '' },
    notes: [],
    topics: [],
  }),
  '/gateway/library/sources': () => ({ ok: true, sources: [] }),
  '/gateway/vault': () => ({ ok: true, vault: null }),
  '/gateway/mcps': () => ({ ok: true, servers: [] }),
  '/gateway/status': () => ({
    ok: true,
    channels: [
      { id: 'desktop', kind: 'desktop', status: 'online', focused: true },
      { id: 'feishu', kind: 'feishu', status: 'online' },
    ],
    workers: [],
    routines: [],
    skills: [],
  }),
}
for (const [path, handler] of Object.entries(defaults)) promoGateway.routes.set(path, handler)

let installed = false

/** Named data sets a promo shot can load with `?fixture=`; `stages` swap data mid-render. */
function installFixture(name: string, locale: UiLocale) {
  if (name !== 'trip' && name !== 'handoff' && name !== 'night' && name !== 'chat') return
  const p = promoMessages[locale]
  const day = name === 'handoff' ? '2026-12-16' : '2026-12-17'
  const base = {
    notes: '',
    status: 'active',
    schedule: null,
    delivery: null,
    checklist: [],
    refs: [],
    created_at: '2026-12-16T21:40:00',
    updated_at: '2026-12-17T09:12:00',
  }
  // Ids change between montage stages so an open editor remounts with the new checklist.
  const trip = (id: string, done: number, delivered: boolean, project: string | null) => ({
    ...base,
    id,
    title: p.tripTitle,
    notes: p.tripNotes,
    project_id: project,
    areas: [p.tripArea],
    when: day,
    deadline: '2026-12-18',
    order: 0,
    created_at: '2026-12-16T21:41:00',
    checklist: [
      { id: 'c1', title: p.stepFlights, done: done >= 1 },
      { id: 'c2', title: p.stepHotel, done: done >= 2 },
      { id: 'c3', title: p.stepDaily, done: done >= 3 },
    ],
    delivery: delivered
      ? { summary: p.tripDelivered, at: '2026-12-17T15:20:00', refs: ['whale://files/tokyo-itinerary.md'] }
      : null,
  })
  const visa = { ...base, id: 'mt_visa', title: p.visaTitle, notes: p.visaNotes, project_id: 'prj_tokyo', areas: [p.tripArea], when: day, deadline: '2026-12-24', order: 1 }
  const cat = { ...base, id: 'mt_cat', title: p.catFood, project_id: null, areas: [p.homeArea], when: day, deadline: null, order: 2 }
  const notes = { ...base, id: 'mt_notes', title: p.meetingNotes, project_id: null, areas: [p.workArea], when: day, deadline: null, order: 3 }
  const project = {
    id: 'prj_tokyo',
    title: p.projectTokyo,
    notes: '',
    status: 'active',
    areas: [p.tripArea],
    refs: [],
    order: 0,
    created_at: '2026-12-16T21:40:00',
    updated_at: '2026-12-17T09:12:00',
    progress: { done: 0, total: 2, ratio: 0 },
  }
  let state: { projects: unknown[]; matters: unknown[] } = { projects: [], matters: [] }
  promoGateway.routes.set('/gateway/host/matters', () => ({ ok: true, version: 3, ...state }))
  if (name === 'trip') {
    state = { projects: [project], matters: [trip('mt_trip', 3, true, 'prj_tokyo'), visa, cat, notes] }
    const markDone = (id: string) => {
      state = {
        ...state,
        matters: state.matters.map((m) =>
          (m as { id: string }).id === id ? { ...(m as object), status: 'done', completed_at: '2026-12-17T15:24:00' } : m,
        ),
      }
    }
    promoGateway.stages = { done: () => markDone('mt_trip') }
    // The owner's own click on a checkbox goes through the app's real update call.
    promoGateway.routes.set('/gateway/host/matters/update', (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: string; status?: string }
      if (body.id && body.status === 'done') markDone(body.id)
      const item = state.matters.find((m) => (m as { id: string }).id === body.id)
      return { ok: true, kind: 'matter', item }
    })
  } else if (name === 'chat') {
    // Last night on Feishu folds into a transcript (the host projection); this morning's words are live desktop speech.
    promoGateway.routes.set('/gateway/history', () => ({
      ok: true,
      items: [
        {
          kind: 'transcript',
          id: 'tr-feishu',
          channel: 'feishu',
          startAt: '2026-12-16T21:40:00',
          endAt: '2026-12-16T21:41:00',
          at: '2026-12-16T21:41:00',
          lines: [
            { who: 'owner', text: p.feishuOwner, at: '2026-12-16T21:40:00' },
            { who: 'her', text: p.feishuHer, at: '2026-12-16T21:41:00' },
          ],
        },
      ],
      outboxSeq: 0,
      hasMore: false,
      nextCursor: null,
    }))
    promoGateway.stages = {
      start: () => {},
      ask: () => promoGateway.emit('inbound', { kind: 'inbound', id: 'in-hotel', text: p.hotelAsk, at: '2026-12-17T09:12:00', channel: 'desktop' }),
      think: () => { promoGateway.presence = { ...promoGateway.presence, running: true } },
      reply: () => {
        promoGateway.presence = { ...promoGateway.presence, running: false }
        promoGateway.emit('outbound', { seq: 1, id: 'out-hotel', channelId: 'desktop', form: 'line', urgency: 'now', text: p.hotelReply, at: '2026-12-17T09:12:20' })
      },
    }
  } else if (name === 'night') {
    // Overnight she works through the checklist; once the visa turns up, two matters share an end: a project.
    promoGateway.stages = {
      s1: () => { state = { projects: [], matters: [trip('mt_trip_a', 1, false, null), cat, notes] } },
      s2: () => { state = { projects: [project], matters: [trip('mt_trip_b', 2, false, 'prj_tokyo'), visa, cat, notes] } },
    }
    promoGateway.stages.s1()
  } else {
    // A single new matter is never wrapped in a project (product rule), so it lands unfiled.
    promoGateway.stages = {
      before: () => { state = { projects: [], matters: [cat, notes] } },
      after: () => { state = { projects: [], matters: [trip('mt_trip', 0, false, null), cat, notes] } },
    }
    promoGateway.stages.before()
  }
  promoGateway.presence = { ...promoGateway.presence, personaName: p.personaName }
}

export function installPromoGateway() {
  if (installed) return
  installed = true
  const query = new URLSearchParams(window.location.search)
  const lang = query.get('lang') === 'en' ? 'en' : 'zh'
  installFixture(query.get('fixture') ?? '', lang)
  // The owner is at the desk looking at this window: headless Chrome would report it unfocused,
  // and the app would then (correctly, for that state) mark her replies as unread.
  document.hasFocus = () => true
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  window.localStorage.setItem('whale.gateway.url', PROMO_GATEWAY)
  window.sessionStorage.setItem(`whale.work.key:${PROMO_GATEWAY}`, 'promo')

  const realFetch = window.fetch.bind(window)
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!raw.startsWith(PROMO_GATEWAY)) return realFetch(input, init)
    const url = new URL(raw)
    const handler = promoGateway.routes.get(url.pathname)
    promoGateway.log.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}${handler ? '' : ' (default)'}`)
    promoGateway.inflight += 1
    try {
      const body = handler ? handler(url, init) : { ok: true }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    } finally {
      promoGateway.inflight -= 1
    }
  }

  window.EventSource = FakeEventSource as unknown as typeof EventSource

  const realError = console.error.bind(console)
  console.error = (...args: unknown[]) => {
    promoGateway.errors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ').slice(0, 300))
    realError(...args)
  }
  window.addEventListener('error', (e) => promoGateway.errors.push(`uncaught: ${e.message}`))
  window.addEventListener('unhandledrejection', (e) => promoGateway.errors.push(`rejection: ${String(e.reason).slice(0, 300)}`))

  Object.assign(window, { __promoGateway: promoGateway })
}
