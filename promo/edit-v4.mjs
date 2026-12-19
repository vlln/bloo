#!/usr/bin/env node
// Assemble the v4 edit from the freshly rendered segment frame folders.
// Same cuts and rhythm as v3 (locked); the v4 delta is encode quality only:
// crf 14 + x264 slow + bt709 colour tagging, from temporally supersampled
// (motion-blurred) 4x frames.
//
//   node promo/edit-v4.mjs [zh|en]
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

const L = process.argv[2] ?? 'zh'
const OUT = 'promo/out'
const FPS = 30

// [segment, firstFrame, lastFrame] — inclusive frame range kept from the render.
const CUTS = [
  ['open', 4, 159],     // in on the fade's rise: 1 black frame, picture visible within 0.2s
  ['handoff', 0, 169],  // card landed at 148, +1 beat of push-in; dead tail dropped
  ['night', 0, 159],    // montage is already beat-cut
  ['chat', 0, 101],     // one exchange, out on the hop; long hold dropped
  ['deliver', 0, 141],  // whisper -> cursor -> the click; retimed so the climax lands under 4s
  ['limit', 0, 114],    // point_at + the line, trimmed right after
  ['outro', 0, 144],    // pat -> shy -> wave -> pull out as the card rises
]

const XF = 8 / FPS // 8-frame dissolve

const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'inherit'] })
mkdirSync(`${OUT}/v4`, { recursive: true })

// x264 encode quality floor: slow preset spends its bits on gradients and soft
// edges, bt709 tagging keeps the grade intact on every player.
const X264 = ['-c:v', 'libx264', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709']

// 1 · cut and encode each segment once
const pieces = []
for (const [seg, a, b] of CUTS) {
  const mp4 = `${OUT}/v4/${seg}.mp4`
  ff([
    '-framerate', String(FPS),
    '-i', `${OUT}/${seg}-v4-${L}/f%05d.png`,
    // noise=alls=2: a whisper of temporal grain after the downscale — it dithers the 8-bit
    // gradient bands that dark deep-sea gradients otherwise show on any player, and reads
    // as film grain rather than noise at this amplitude.
    '-vf', `select='between(n,${a},${b})',scale=1920:1080:flags=lanczos,setsar=1,noise=alls=2:allf=t`,
    ...X264, '-crf', '14',
    mp4,
  ])
  pieces.push({ seg, mp4, len: (b - a + 1) / FPS })
}

// 2 · chain xfade; inputs must outlast the last offset + fade, so order is left-to-right
//     with cumulative running time
const inputs = pieces.flatMap((p) => ['-i', p.mp4])
let label = '[0:v]'
let elapsed = pieces[0].len
const chain = []
for (let i = 1; i < pieces.length; i++) {
  const offset = elapsed - XF
  const out = i === pieces.length - 1 ? '[vout]' : `[x${i}]`
  chain.push(`${label}[${i}:v]xfade=transition=fade:duration=${XF.toFixed(4)}:offset=${offset.toFixed(4)}${out}`)
  label = `[x${i}]`
  elapsed = offset + pieces[i].len
}
ff([
  ...inputs,
  '-filter_complex', chain.join(';'),
  '-map', '[vout]',
  ...X264, '-crf', '14',
  `${OUT}/rough-all-v4.mp4`,
])
const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', `${OUT}/rough-all-v4.mp4`])
console.log(`rough-all-v4.mp4: ${String(probe).trim()}s`)
