#!/usr/bin/env node
// Compare two promo frame folders pixel by pixel (decoded RGBA, not file bytes).
// GPU blur / compositing can differ by a rounding step between runs, so frames whose
// largest per-channel difference is within --tolerance (default 2) count as identical.
//
//   node promo/compare.mjs promo/out/a promo/out/b [--tolerance 2]
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const [dirA, dirB, ...rest] = process.argv.slice(2)
const tolIdx = rest.indexOf('--tolerance')
const tolerance = tolIdx >= 0 ? Number(rest[tolIdx + 1]) : 2
if (!dirA || !dirB) {
  console.error('usage: node promo/compare.mjs <dirA> <dirB> [--tolerance 2]')
  process.exit(2)
}

const read = (f) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 27 })
const names = readdirSync(dirA).filter((n) => n.endsWith('.png')).sort()
let worst = 0
const bad = []
for (const name of names) {
  const a = read(join(dirA, name))
  const b = read(join(dirB, name))
  if (a.length !== b.length) {
    bad.push(`${name}: size differs`)
    continue
  }
  let max = 0
  let n = 0
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i])
    if (d) {
      n++
      if (d > max) max = d
    }
  }
  worst = Math.max(worst, max)
  if (max > tolerance) bad.push(`${name}: max diff ${max} over ${n} channel values`)
}
console.log(`${names.length} frames, worst channel diff ${worst}, tolerance ${tolerance}`)
if (bad.length) {
  console.log(`FAIL (${bad.length}):\n  ${bad.join('\n  ')}`)
  process.exitCode = 1
} else console.log('OK: visually identical')
