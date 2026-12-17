import * as React from 'react'
import { MatterEditorCard } from '../matters/MatterEditorCard'
import { mattersMessages } from '../matters/matters-text'
import { MessageStream } from '../chat/MessageStream'
import type { ChatMessage } from '../chat/message-model'
import { AgentDetailPane } from '../agents/AgentsView'
import type { Matter } from '@/lib/matters-api'
import type { AgentDetail } from '@/shared/api/system'
import type { UiLocale } from '@/lib/locale'
import { WhaleNavProvider } from '@/lib/whale-nav'
import { promoMessages } from './promo-text'

/**
 * DEV only: full 1920x1080 promo scenes. Scene state is a pure function of the frame
 * number; real product components are fed mock data. Storyboard: promo/storyboard.md.
 */

export interface PromoSceneSpec {
  frames: number
  cues: string
  gaze: [number, number]
}

export const SCENES: Record<string, PromoSceneSpec> = {
  // 4: back at the desk, she picks up where Feishu left off
  '4': { frames: 300, cues: '100:hop', gaze: [-0.6, 0.15] },
  // 5: delivery -> whisper -> cursor opens the artifact -> checks it off
  '5': { frames: 360, cues: '60:hop,280:wave', gaze: [-0.55, 0.05] },
  // 7: "where is heartbeat?" -> link -> Background view, the row flashes
  '7': { frames: 210, cues: '136:hop', gaze: [-0.6, 0.1] },
}

type PromoCopy = (typeof promoMessages)['zh']
type Pt = [number, number]

const ease = (t: number) => {
  const x = Math.max(0, Math.min(1, t))
  return x * x * (3 - 2 * x)
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * ease(t)

/** Piecewise-eased position along `[frame, point]` stops. */
function along(frame: number, stops: Array<[number, Pt]>): Pt {
  if (frame <= stops[0][0]) return stops[0][1]
  for (let i = 1; i < stops.length; i++) {
    const [f0, p0] = stops[i - 1]
    const [f1, p1] = stops[i]
    if (frame <= f1) {
      const k = f1 === f0 ? 1 : (frame - f0) / (f1 - f0)
      return [lerp(p0[0], p1[0], k), lerp(p0[1], p1[1], k)]
    }
  }
  return stops[stops.length - 1][1]
}

function center(el: Element | null | undefined): Pt | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0) return null
  return [r.left + r.width / 2, r.top + r.height / 2]
}

function placeCursor(el: HTMLDivElement | null, at: Pt, visible: boolean, pressed: boolean) {
  if (!el) return
  el.style.opacity = visible ? '1' : '0'
  el.style.transform = `translate(${at[0]}px, ${at[1]}px) scale(${pressed ? 0.88 : 1})`
}

const noop = async () => {}
const nothing = () => {}
const CURSOR_HOME: Pt = [1700, 1020]

function Stage({
  children,
  pet,
  whisper,
  stamp,
}: {
  children: React.ReactNode
  pet: React.ReactNode
  whisper?: string | null
  stamp?: [string, string]
}) {
  return (
    <div data-promo className="relative h-[1080px] w-[1920px] overflow-hidden bg-[var(--bg-canvas)]">
      <style>{'[data-promo] *{transition:none!important;animation:none!important;caret-color:transparent!important}'}</style>
      {stamp && (
        <div className="absolute left-[160px] top-[64px] flex items-center gap-4 text-[28px] font-medium tracking-wide text-[var(--text-secondary)]">
          <span className="tabular-nums">{stamp[0]}</span>
          <span className="h-6 w-px bg-[var(--border-strong)]" />
          <span>{stamp[1]}</span>
        </div>
      )}
      {children}
      <div className="absolute bottom-[40px] right-[140px] h-[480px] w-[360px]">
        {whisper && (
          <div className="liquid-glass-menu absolute -top-[56px] left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-[16px] px-4 py-2 text-[20px] text-[var(--text-primary)]">
            {whisper}
          </div>
        )}
        {pet}
      </div>
    </div>
  )
}

function Cursor({ ref }: { ref: React.Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="pointer-events-none absolute left-0 top-0 z-50 origin-top-left" style={{ opacity: 0 }}>
      <svg width="28" height="34" viewBox="0 0 14 17" className="text-[var(--text-primary)] drop-shadow">
        <path d="M1 1 L1 14 L4.5 10.8 L7 16 L9.2 15 L6.8 9.9 L11.5 9.9 Z" fill="var(--bg-surface)" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
      </svg>
    </div>
  )
}

/** Main-window stand-in: positioned outside, zoomed inside so offsets stay predictable. */
function AppWindow({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute left-[160px] top-[140px]">
      <div
        className="relative h-[620px] w-[760px] overflow-hidden rounded-[20px] bg-[var(--bg-panel)] shadow-[var(--shadow-surface)]"
        style={{ zoom: 1.3 }}
      >
        {children}
      </div>
    </div>
  )
}

// ---- Scene 4 -------------------------------------------------------------

const S4 = { userAt: 30, busyFrom: 40, replyAt: 96 }

function Scene4({ frame, p, pet }: { frame: number; p: PromoCopy; pet: React.ReactNode }) {
  const stage = (frame >= S4.userAt ? 1 : 0) + (frame >= S4.replyAt ? 1 : 0)
  const messages = React.useMemo(() => {
    const list: ChatMessage[] = [
      {
        id: 's4-feishu',
        role: 'assistant',
        text: '',
        at: '2026-12-16T21:40:00',
        transcript: {
          channel: 'feishu',
          startAt: '2026-12-16T21:40:00',
          endAt: '2026-12-16T21:41:00',
          lines: [
            { who: 'owner', text: p.feishuOwner, at: '2026-12-16T21:40:00' },
            { who: 'her', text: p.feishuHer, at: '2026-12-16T21:41:00' },
          ],
        },
      },
    ]
    if (stage >= 1) list.push({ id: 's4-u', role: 'user', text: p.hotelAsk, at: '2026-12-17T09:12:00' })
    if (stage >= 2) list.push({ id: 's4-a', role: 'assistant', text: p.hotelReply, at: '2026-12-17T09:12:20' })
    return list
  }, [stage, p])
  const busy = frame >= S4.busyFrom && frame < S4.replyAt

  return (
    <Stage pet={pet} stamp={[p.stamp4Time, p.stamp4Place]}>
      <AppWindow>
        <div className="absolute inset-0 flex flex-col">
          <MessageStream
            messages={messages}
            connected
            busy={busy}
            personaName={p.personaName}
            highlightedCardId={null}
            onCardAction={nothing}
          />
        </div>
      </AppWindow>
    </Stage>
  )
}

// ---- Scene 5 -------------------------------------------------------------

const S5 = {
  deliverAt: 60,
  bubbleFrom: 66,
  bubbleTo: 250,
  cursorIn: 120,
  atPill: 175,
  leavePill: 210,
  atCheck: 260,
  press: 262,
  doneAt: 270,
  cursorOut: 300,
}

function baseMatter(p: PromoCopy): Matter {
  return {
    id: 'mt_promo',
    title: p.tripTitle,
    notes: p.tripNotes,
    status: 'active',
    project_id: null,
    areas: [p.tripArea],
    when: '2026-12-18',
    deadline: '2026-12-18',
    schedule: null,
    delivery: null,
    checklist: [
      { id: 'c1', title: p.stepFlights, done: true },
      { id: 'c2', title: p.stepHotel, done: true },
      { id: 'c3', title: p.stepDaily, done: false },
    ],
    refs: [],
    order: 0,
    created_at: '2026-12-16T21:40:00',
    updated_at: '2026-12-17T09:12:00',
  }
}

function matterAt(frame: number, p: PromoCopy): Matter {
  const base = baseMatter(p)
  if (frame < S5.deliverAt) return base
  const delivered: Matter = {
    ...base,
    checklist: base.checklist.map((c) => ({ ...c, done: true })),
    delivery: { summary: p.tripDelivered, at: '2026-12-17T15:20:00', refs: ['whale://files/tokyo-itinerary.md'] },
  }
  if (frame < S5.doneAt) return delivered
  return { ...delivered, status: 'done', completed_at: '2026-12-17T15:24:00' }
}

function Scene5({ frame, p, pet, locale }: { frame: number; p: PromoCopy; pet: React.ReactNode; locale: UiLocale }) {
  const cardRef = React.useRef<HTMLDivElement | null>(null)
  const cursorRef = React.useRef<HTMLDivElement | null>(null)
  const matter = matterAt(frame, p)

  React.useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    const pill = center(Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('tokyo-itinerary'))) ?? CURSOR_HOME
    const check = center(card.querySelector('button[aria-label]')) ?? pill
    const at = along(frame, [
      [S5.cursorIn, CURSOR_HOME],
      [S5.atPill, pill],
      [S5.leavePill, pill],
      [S5.atCheck, check],
      [S5.cursorOut, check],
      [S5.cursorOut + 40, [check[0] + 220, check[1] + 160]],
    ])
    placeCursor(cursorRef.current, at, frame >= S5.cursorIn, frame >= S5.press && frame < S5.doneAt)
  }, [frame])

  return (
    <Stage pet={pet} whisper={frame >= S5.bubbleFrom && frame < S5.bubbleTo ? p.whisperDone : null}>
      <div ref={cardRef} className="absolute left-[280px] top-[220px] w-[660px]" style={{ zoom: 1.5 }}>
        <MatterEditorCard
          key="promo"
          matter={matter}
          availableAreas={[p.tripArea]}
          today="2026-12-17"
          t={mattersMessages[locale]}
          onClose={nothing}
          onSave={noop}
          onToggleStatus={noop}
          onToggleScheduleActive={noop}
        />
      </div>
      <Cursor ref={cursorRef} />
    </Stage>
  )
}

// ---- Scene 7 -------------------------------------------------------------

const S7 = { askAt: 10, busyFrom: 16, replyAt: 46, cursorIn: 60, atLink: 110, press: 112, open: 120, cursorOut: 150, flashHold: 8, flashFade: 48 }

function headDetail(p: PromoCopy): AgentDetail {
  return {
    ok: true,
    agent: { id: 'head', kind: 'head', title: '', status: 'idle', lastActiveAt: '2026-12-17T15:20:00' },
    wakeups: [
      { id: 'messages', kind: 'messages' },
      {
        id: 'heartbeat',
        kind: 'routine',
        key: 'heartbeat',
        title: p.heartbeatTitle,
        description: p.heartbeatAbout,
        enabled: true,
        toggle: 'routine',
        status: 'idle',
        lastRunAt: '2026-12-17T14:50:00',
      },
      { id: 'schedules', kind: 'schedules', count: 2, nextRunAt: '2026-12-18T09:00:00' },
      { id: 'worker-reports', kind: 'worker-reports' },
    ],
  }
}

function Scene7({ frame, p, pet }: { frame: number; p: PromoCopy; pet: React.ReactNode }) {
  const chatRef = React.useRef<HTMLDivElement | null>(null)
  const paneRef = React.useRef<HTMLDivElement | null>(null)
  const cursorRef = React.useRef<HTMLDivElement | null>(null)
  const bandRef = React.useRef<HTMLDivElement | null>(null)
  const stage = (frame >= S7.askAt ? 1 : 0) + (frame >= S7.replyAt ? 1 : 0)
  const messages = React.useMemo(() => {
    const list: ChatMessage[] = []
    if (stage >= 1) list.push({ id: 's7-u', role: 'user', text: p.heartbeatAsk, at: '2026-12-17T15:28:00' })
    if (stage >= 2) list.push({ id: 's7-a', role: 'assistant', text: p.heartbeatReply, at: '2026-12-17T15:28:10' })
    return list
  }, [stage, p])
  const detail = React.useMemo(() => headDetail(p), [p])
  const opened = frame >= S7.open

  // Both views stay mounted (visibility only) so element rects are valid on any frame.
  React.useLayoutEffect(() => {
    const link = center(chatRef.current?.querySelector('a[href^="whale:"], [data-tooltip^="whale:"]')) ?? CURSOR_HOME
    const at = along(frame, [
      [S7.cursorIn, CURSOR_HOME],
      [S7.atLink, link],
      [S7.cursorOut, link],
      [S7.cursorOut + 40, [link[0] + 260, link[1] + 200]],
    ])
    placeCursor(cursorRef.current, at, frame >= S7.cursorIn, frame >= S7.press && frame < S7.open)

    const band = bandRef.current
    const pane = paneRef.current
    const toggle = pane?.querySelector('[role="switch"]')
    if (!band || !pane || !toggle) return
    const box = pane.getBoundingClientRect()
    const row = toggle.getBoundingClientRect()
    const since = frame - S7.open
    const alpha = !opened ? 0 : since <= S7.flashHold ? 1 : Math.max(0, 1 - (since - S7.flashHold) / S7.flashFade)
    band.style.left = `${box.left + 16}px`
    band.style.width = `${box.width - 32}px`
    band.style.top = `${row.top - 18}px`
    band.style.height = `${row.height + 36}px`
    band.style.opacity = String(alpha)
  }, [frame, opened])

  return (
    <Stage pet={pet}>
      <AppWindow>
        <div ref={chatRef} className={opened ? 'invisible absolute inset-0 flex flex-col' : 'absolute inset-0 flex flex-col'}>
          <MessageStream
            messages={messages}
            connected
            busy={frame >= S7.busyFrom && frame < S7.replyAt}
            personaName={p.personaName}
            highlightedCardId={null}
            onCardAction={nothing}
          />
        </div>
        <div ref={paneRef} className={opened ? 'absolute inset-0 overflow-hidden px-8 pt-10' : 'invisible absolute inset-0 overflow-hidden px-8 pt-10'}>
          <AgentDetailPane
            connected
            selectedId="head"
            detail={detail}
            error={null}
            onRetry={nothing}
            headContext={null}
            personaName={p.personaName}
            onToggleRoutine={noop}
            onStopWorker={noop}
            onOpenGoals={nothing}
            onOpenMemory={nothing}
          />
        </div>
      </AppWindow>
      <div ref={bandRef} className="pointer-events-none absolute z-40 rounded-[16px] ring-[3px] ring-[var(--accent-primary)]" style={{ opacity: 0 }} />
      <Cursor ref={cursorRef} />
    </Stage>
  )
}

// --------------------------------------------------------------------------

export function PromoScene({
  id,
  frame,
  pet,
  locale,
}: {
  id: string
  frame: number
  pet: React.ReactNode
  locale: UiLocale
}) {
  const p = promoMessages[locale]
  // The real app always provides whale:// navigation; without it links render as plain text.
  const body =
    id === '4' ? <Scene4 frame={frame} p={p} pet={pet} />
    : id === '5' ? <Scene5 frame={frame} p={p} pet={pet} locale={locale} />
    : id === '7' ? <Scene7 frame={frame} p={p} pet={pet} />
    : null
  return <WhaleNavProvider value={nothing}>{body}</WhaleNavProvider>
}
