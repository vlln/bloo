import type { PetPose } from './pose'

type Key = { time: number; opening: number; width: number }
type Lips = Pick<PetPose, 'mouth' | 'mouthWidth'>
const release = 0.12

// Text has no phoneme timings. Use one beat per character, grouping Latin
// words by vowel runs so a long word doesn't chatter letter by letter.
export function createSpeech(text: string, start: number, deadline: number, previous?: Lips) {
  if (deadline - start < 0.2) return null
  const keys: Key[] = [{ time: start, opening: 0, width: 1 }]
  let time = start
  let pause = 0
  let beat = 0
  for (const [token] of text.matchAll(/[a-z]+|[\p{L}\p{N}]|[，,、：:；;。.!！?？…\n]/giu)) {
    if (!/[\p{L}\p{N}]/u.test(token)) {
      pause = Math.max(pause, /[，,、：:；;]/.test(token) ? 0.18 : 0.32)
      continue
    }
    const syllables = token.match(/[aeiouy]+/gi) ?? [token]
    for (const syllable of syllables) {
      const accent = beat === 0 || pause > 0
      const duration = accent ? 0.28 : 0.19 + (syllable.charCodeAt(0) % 5) * 0.018
      if (pause && beat) {
        keys[keys.length - 1].opening = 0
        time += pause
        keys.push({ time, opening: 0, width: 1 })
      }
      pause = 0
      const opening = accent ? 0.68 : 0.43 + (beat % 3) * 0.08
      const width = /[ou]/i.test(syllable) ? 0.66 : 0.82 + (beat % 2) * 0.12
      keys.push({ time: time + duration * 0.44, opening, width })
      time += duration
      keys.push({ time, opening: 0.17, width: 0.9 })
      beat++
    }
  }
  if (!beat) return null
  const last = keys[keys.length - 1]
  last.opening = 0
  last.width = 1
  return { keys, start, until: Math.min(deadline, time + release), previous, stopping: false }
}

type Speech = NonNullable<ReturnType<typeof createSpeech>>

export function stopSpeech(speech: Speech, now: number, lastPose: Lips | null) {
  if (!lastPose || now >= speech.until) return null
  return { ...speech, previous: lastPose, stopping: true, until: Math.min(speech.until, now + release) }
}

function segment(keys: Key[], now: number) {
  let i = 1
  while (i < keys.length - 1 && now > keys[i].time) i++
  return [keys[i - 1], keys[i]]
}

export function articulating(speech: Speech, now: number) {
  if (now >= speech.until) return false
  if (speech.stopping || now >= speech.until - release) return true
  const [a, b] = segment(speech.keys, now)
  return a.opening > 0 || b.opening > 0
}

function ease(fraction: number) {
  const t = Math.max(0, Math.min(1, fraction))
  return t * t * (3 - 2 * t)
}

// Keep the expression's lip shape and eye animation. Only the jaw and
// lip width follow the text, blending back into the live action at the end.
export function applySpeech(pose: PetPose, speech: Speech, now: number) {
  const { keys, start, until, previous } = speech
  const [a, b] = segment(keys, now)
  const mix = ease((now - a.time) / (b.time - a.time))
  const opening = a.opening + (b.opening - a.opening) * mix
  const width = a.width + (b.width - a.width) * mix
  // On dismissal, fade the last rendered lips instead of playing another beat.
  const enter = speech.stopping ? 0 : ease((now - start) / 0.1)
  const leave = ease((until - now) / release)
  const from = previous ?? pose
  const { smile, happy, curious, focused, sad } = pose.expression
  const shape = width + 0.08 * (smile + happy + curious) - 0.24 * (focused + sad)
  const blend = (key: keyof Lips, target: number) =>
    pose[key] + (from[key] + (target - from[key]) * enter - pose[key]) * leave
  pose.mouth = blend('mouth', opening)
  pose.mouthWidth = blend('mouthWidth', shape)
}
