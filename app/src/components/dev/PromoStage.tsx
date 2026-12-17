import * as React from 'react'
import { flushSync } from 'react-dom'
import { Pet } from '../pet/engine/pet.js'
import { createWhale, type PetDrawFn } from '../pet/engine/whale.js'
import { PromoScene, SCENES } from './PromoScene'
import { promoLocale } from './promo-text'
import type { UiLocale } from '@/lib/locale'

/**
 * 仅开发态的宣传片渲染舞台（访问 ?surface=promo）。
 * 时间由外部帧号驱动而非真实时钟，随机数使用固定种子，保证同一帧号每次渲染结果一致。
 * 渲染脚本见仓库根 promo/render.mjs，通过 window.__promo 逐帧推进。
 *
 * URL 参数：
 *   scene      整场景编号（见 PromoScene.tsx），省略则只渲染桌宠画布
 *   w / h      仅桌宠模式：画布 CSS 尺寸（默认 480×640，像素比 2）
 *   seed       随机种子（默认 7）
 *   cues       动作时间表，形如 `20:wave,90:pat`（帧号:动作名）；整场景模式默认取场景自带
 *   gaze       视线目标，形如 `0.4,0.1`（-1..1）
 *   theme      light | dark（默认 dark）
 *   lang       zh | en（默认跟随系统）
 */

type PromoApi = {
  ready: Promise<void>
  renderer: string
  frames: number
  /** 推进到第 n 帧；桌宠模式返回画布 PNG dataURL，整场景模式返回空串（由脚本整页截图）。 */
  frame: (n: number) => string
}

declare global {
  interface Window {
    __promo?: PromoApi
  }
}

const FPS = 30

function seeded(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function parseCues(raw: string | null | undefined) {
  const cues = new Map<number, string[]>()
  for (const part of (raw ?? '').split(',')) {
    const [at, action] = part.split(':')
    const n = Number(at)
    if (!action || !Number.isFinite(n)) continue
    cues.set(n, [...(cues.get(n) ?? []), action.trim()])
  }
  return cues
}

export function PromoStage() {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const params = React.useMemo(() => new URLSearchParams(window.location.search), [])
  const sceneId = params.get('scene')
  const scene = sceneId ? SCENES[sceneId] : undefined
  const [frame, setFrame] = React.useState(0)
  const width = scene ? 360 : Number(params.get('w') ?? 480)
  const height = scene ? 480 : Number(params.get('h') ?? 640)

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', (params.get('theme') ?? 'dark') === 'dark')
    const canvas = canvasRef.current
    if (!canvas) return
    Math.random = seeded(Number(params.get('seed') ?? 7))
    const cues = parseCues(params.get('cues') ?? scene?.cues)
    const gazeRaw = params.get('gaze')
    const [gazeX, gazeY] = gazeRaw ? gazeRaw.split(',').map(Number) : scene?.gaze ?? [0, 0]
    const pet = new Pet()
    let draw: PetDrawFn | null = null
    let current = -1

    const step = (n: number) => {
      const now = 1 + n / FPS
      for (const action of cues.get(n) ?? []) pet.request(action, now)
      const pose = pet.tick(Math.max(now, pet.since), gazeX || 0, gazeY || 0)
      draw!(pose, { x: -1000, y: -1000 }, true)
    }

    let resolveReady: () => void = () => {}
    const api: PromoApi = {
      ready: new Promise((r) => (resolveReady = r)),
      renderer: '',
      frames: scene?.frames ?? 0,
      frame(n) {
        if (!draw) throw new Error('promo stage not ready')
        if (n < current) throw new Error(`frames must be requested in order (at ${current}, asked ${n})`)
        while (current < n) step(++current)
        if (scene) {
          flushSync(() => setFrame(n))
          return ''
        }
        return canvas.toDataURL('image/png')
      },
    }
    window.__promo = api

    let disposed = false
    void createWhale(canvas).then(async (created) => {
      if (disposed) return created.dispose()
      draw = created
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
      const info = gl?.getExtension('WEBGL_debug_renderer_info')
      api.renderer = info && gl ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown'
      await document.fonts.ready
      resolveReady()
    })
    return () => {
      disposed = true
      draw?.dispose()
    }
  }, [params, scene])

  const petCanvas = <canvas ref={canvasRef} style={{ width, height, display: 'block' }} />

  const lang = params.get('lang')
  const locale: UiLocale = lang === 'zh' || lang === 'en' ? lang : promoLocale()
  if (scene && sceneId) return <PromoScene id={sceneId} frame={frame} pet={petCanvas} locale={locale} />
  return <div className="min-h-screen bg-transparent">{petCanvas}</div>
}
