import * as T from 'three'
import { envelope } from './touch.js'

function paint(draw) {
  const canvas = document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas')
  canvas.width = canvas.height = 128
  const ctx = canvas.getContext('2d')
  ctx.lineCap = ctx.lineJoin = 'round'
  draw(ctx)
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  return texture
}

function bubble(ctx) {
  const wash = ctx.createRadialGradient(54, 48, 6, 64, 64, 58)
  wash.addColorStop(0, '#f3fdff55')
  wash.addColorStop(0.76, '#7edbff9c')
  wash.addColorStop(1, '#e2feffef')
  ctx.beginPath()
  ctx.arc(64, 64, 56, 0, Math.PI * 2)
  ctx.fillStyle = wash
  ctx.fill()
  ctx.lineWidth = 6
  ctx.strokeStyle = '#3c85be'
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(64, 64, 39, 3.69, 4.4)
  ctx.lineWidth = 12
  ctx.strokeStyle = '#fff'
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(90, 91, 8, 0, Math.PI * 2)
  ctx.fillStyle = '#fff'
  ctx.fill()
}

function letter(ctx) {
  ctx.beginPath()
  ctx.moveTo(26, 34)
  ctx.quadraticCurveTo(60, 24, 100, 29)
  ctx.lineTo(29, 99)
  ctx.quadraticCurveTo(71, 90, 101, 96)
  ctx.strokeStyle = '#f4fdff'
  ctx.lineWidth = 36
  ctx.stroke()
  ctx.strokeStyle = '#336ba5'
  ctx.lineWidth = 19
  ctx.stroke()
}

// Render after the pointer's alpha readback, including asynchronous reads.
export function createSleepEffects() {
  const scene = new T.Scene()
  function sprite(map) {
    const material = new T.SpriteMaterial({ map, depthTest: false, depthWrite: false })
    const item = new T.Sprite(material)
    scene.add(item)
    return item
  }
  const water = paint(bubble)
  const ink = paint(letter)
  const orb = sprite(water)
  const drops = [sprite(water), sprite(water), sprite(water)]
  const letters = [sprite(ink), sprite(ink), sprite(ink)]

  function draw(renderer, camera, state) {
    const { bubble, pop, zzz, breathing } = state
    if (!bubble && !pop && !zzz) return
    // The floor clip fixes the nose in camera space. Grow outwards from it.
    const size = 0.16 * bubble
    orb.visible = bubble > 0
    orb.scale.setScalar(size)
    orb.position.set(-0.139 - 0.18 * size, 0.13 + 0.003 * breathing + 0.36 * size, 1)
    drops.forEach((drop, i) => {
      drop.visible = pop > 0
      const angle = 0.24 + i * 1.14
      const radius = 0.072 + 0.13 * pop
      drop.scale.setScalar(0.049 * (1 - pop))
      drop.position.set(-0.168 + radius * Math.cos(angle), 0.19 + radius * Math.sin(angle), 1)
      drop.material.opacity = 1 - pop
    })
    letters.forEach((z, i) => {
      const t = (zzz - i * 0.76) / 2.68
      z.visible = t > 0 && t < 1
      z.material.opacity = envelope(t, 0, 1, 0.25)
      z.material.rotation = 0.15 * Math.sin(t * 6 + i)
      z.scale.setScalar(0.105 + 0.104 * t)
      z.position.set(0.025 + 0.39 * t, 0.65 + 0.56 * t, 1)
    })
    renderer.autoClear = false
    renderer.render(scene, camera)
    renderer.autoClear = true
  }

  function dispose() {
    water.dispose()
    ink.dispose()
    for (const item of scene.children) item.material.dispose()
  }
  return { draw, dispose }
}
