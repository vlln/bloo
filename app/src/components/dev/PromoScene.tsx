import * as React from 'react'
import { MatterEditorCard } from '../matters/MatterEditorCard'
import { mattersMessages } from '../matters/matters-text'
import type { Matter } from '@/lib/matters-api'
import type { UiLocale } from '@/lib/locale'
import { promoMessages } from './promo-text'

/**
 * 仅开发态：宣传片整场景（1920×1080）。场景状态只由帧号决定，不读真实时钟。
 * 分镜见仓库根 promo/storyboard.md。
 */

export interface PromoSceneSpec {
  frames: number
  cues: string
  gaze: [number, number]
}

export const SCENES: Record<string, PromoSceneSpec> = {
  // 镜头 5：交付 → 冒气泡 → 光标看产物 → 勾选完成
  '5': { frames: 360, cues: '60:hop,280:wave', gaze: [-0.55, 0.05] },
}

const T = {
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

type PromoCopy = (typeof promoMessages)['zh']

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
  const BASE = baseMatter(p)
  if (frame < T.deliverAt) return BASE
  const delivered: Matter = {
    ...BASE,
    checklist: BASE.checklist.map((c) => ({ ...c, done: true })),
    delivery: {
      summary: p.tripDelivered,
      at: '2026-12-17T15:20:00',
      refs: ['whale://files/tokyo-itinerary.md'],
    },
  }
  if (frame < T.doneAt) return delivered
  return { ...delivered, status: 'done', completed_at: '2026-12-17T15:24:00' }
}

const ease = (t: number) => {
  const x = Math.max(0, Math.min(1, t))
  return x * x * (3 - 2 * x)
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * ease(t)

function center(el: Element | null | undefined): [number, number] | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  return [r.left + r.width / 2, r.top + r.height / 2]
}

const noop = async () => {}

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
  const cardRef = React.useRef<HTMLDivElement | null>(null)
  const cursorRef = React.useRef<HTMLDivElement | null>(null)
  const p = promoMessages[locale]
  const matter = matterAt(frame, p)
  const bubble = frame >= T.bubbleFrom && frame < T.bubbleTo

  // 光标目标取自真实 DOM（产物胶囊、勾选框），布局固定故结果确定。
  React.useLayoutEffect(() => {
    const cursor = cursorRef.current
    const card = cardRef.current
    if (!cursor || !card) return
    const start: [number, number] = [1700, 1020]
    const pill = center(Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('tokyo-itinerary')))
    const check = center(card.querySelector('button[aria-label]'))
    const p = pill ?? start
    const c = check ?? p
    let x = start[0]
    let y = start[1]
    if (frame < T.atPill) {
      const k = (frame - T.cursorIn) / (T.atPill - T.cursorIn)
      x = lerp(start[0], p[0], k)
      y = lerp(start[1], p[1], k)
    } else if (frame < T.leavePill) {
      ;[x, y] = p
    } else if (frame < T.atCheck) {
      const k = (frame - T.leavePill) / (T.atCheck - T.leavePill)
      x = lerp(p[0], c[0], k)
      y = lerp(p[1], c[1], k)
    } else if (frame < T.cursorOut) {
      ;[x, y] = c
    } else {
      const k = (frame - T.cursorOut) / 40
      x = lerp(c[0], c[0] + 220, k)
      y = lerp(c[1], c[1] + 160, k)
    }
    const pressed = frame >= T.press && frame < T.doneAt
    cursor.style.opacity = frame >= T.cursorIn ? '1' : '0'
    cursor.style.transform = `translate(${x}px, ${y}px) scale(${pressed ? 0.88 : 1})`
  }, [frame])

  if (!SCENES[id]) return null

  return (
    <div data-promo className="relative h-[1080px] w-[1920px] overflow-hidden bg-[var(--bg-canvas)]">
      <style>{'[data-promo] *{transition:none!important;animation:none!important;caret-color:transparent!important}'}</style>

      <div ref={cardRef} className="absolute left-[280px] top-[220px] w-[660px]" style={{ zoom: 1.5 }}>
        <MatterEditorCard
          key="promo"
          matter={matter}
          availableAreas={[p.tripArea]}
          today="2026-12-17"
          t={mattersMessages[locale]}
          onClose={() => {}}
          onSave={noop}
          onToggleStatus={noop}
          onToggleScheduleActive={noop}
        />
      </div>

      <div className="absolute bottom-[40px] right-[140px] h-[480px] w-[360px]">
        {bubble && (
          <div className="liquid-glass-menu absolute -top-[56px] left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-[16px] px-4 py-2 text-[20px] text-[var(--text-primary)]">
            {p.whisperDone}
          </div>
        )}
        {pet}
      </div>

      <div ref={cursorRef} className="pointer-events-none absolute left-0 top-0 z-50 origin-top-left" style={{ opacity: 0 }}>
        <svg width="28" height="34" viewBox="0 0 14 17" className="text-[var(--text-primary)] drop-shadow">
          <path d="M1 1 L1 14 L4.5 10.8 L7 16 L9.2 15 L6.8 9.9 L11.5 9.9 Z" fill="var(--bg-surface)" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
        </svg>
      </div>
    </div>
  )
}
