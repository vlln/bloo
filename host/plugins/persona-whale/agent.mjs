// Thin Agent-scope Persona plugin (replaces @deepseek-ai/dsh-persona in preset-whale).
// Assembles the 2-layer, 5-file static prompt in fixed KV-cache-friendly order:
//   System layer (built-in read-only, never user-overridable):
//     SAFETY.md -> RUNTIME.md
//   User persona layer (built-in default + ~/.whale/personas/ override, bounded & injection-scrubbed):
//     IDENTITY.md -> VALUES.md -> SOUL.md
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { resolveWhaleHome } from '../../protocol/whale-home.mjs'

export const name = 'whale-persona-agent'
export const inject = ['systemPrompt']

export const SYSTEM_PROMPT_FILES = Object.freeze([
  { file: 'SAFETY.md', heading: 'SAFETY', userEditable: false },
  { file: 'RUNTIME.md', heading: 'RUNTIME', userEditable: false },
])

export const USER_PERSONA_FILES = Object.freeze([
  { file: 'IDENTITY.md', heading: 'IDENTITY', userEditable: true },
  { file: 'VALUES.md', heading: 'VALUES', userEditable: true },
  { file: 'SOUL.md', heading: 'SOUL', userEditable: true },
])

export const PERSONA_FILES = Object.freeze([
  ...SYSTEM_PROMPT_FILES,
  ...USER_PERSONA_FILES,
])

const MAX_USER_DOC_CHARS = 16_000
const INJECTION_LINE_RE = /(?:ignore|disregard|forget).{0,30}(?:previous|prior|above|system).{0,30}(?:instructions?|rules?|prompts?)/i

const PACKAGE_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

function readFirstExisting(paths) {
  for (const p of paths) {
    if (!p || !existsSync(p)) continue
    try {
      const raw = readFileSync(p, 'utf8').trim()
      if (raw) return raw
    } catch {
      // Try next fallback candidate.
    }
  }
  return ''
}

export function scrubPersonaInjections(text) {
  const capped = String(text ?? '').slice(0, MAX_USER_DOC_CHARS)
  return capped
    .split('\n')
    .filter((line) => !INJECTION_LINE_RE.test(line))
    .join('\n')
    .trim()
}

export function loadPersonaText(config = {}) {
  const personaDir = config.personaDir || join(resolveWhaleHome(config), 'personas')

  const sections = []
  for (const { file, heading, userEditable } of PERSONA_FILES) {
    const builtinPath = join(PACKAGE_ROOT, 'personas', file)
    const raw = userEditable
      ? readFirstExisting([join(personaDir, file), builtinPath])
      : readFirstExisting([builtinPath])
    const content = userEditable ? scrubPersonaInjections(raw) : raw
    if (content) sections.push(`## ${heading}\n\n${content}`)
  }
  return sections.join('\n\n')
}

export function apply(ctx, config = {}) {
  const text = loadPersonaText(config)
  const dispose = ctx.systemPrompt.section({
    name: PERSONA_PREFIX_SECTION,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    text,
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-persona-agent: static persona section')
  }
  return dispose
}
