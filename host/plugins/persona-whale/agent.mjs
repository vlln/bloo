// Thin Agent-scope Persona plugin (replaces @deepseek-ai/dsh-persona in preset-whale).
// Loads the 4 orthogonal static prompt files in fixed order:
//   IDENTITY.md -> WORLD.md -> VALUES.md -> SOUL.md
// with "built-in default + user directory override" and registers a 100% static
// KV-cache-friendly PERSONA_PREFIX_SECTION on ctx.systemPrompt.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'

export const name = 'whale-persona-agent'
export const inject = ['systemPrompt']

export const PERSONA_FILES = [
  { file: 'IDENTITY.md', heading: 'IDENTITY' },
  { file: 'WORLD.md', heading: 'WORLD' },
  { file: 'VALUES.md', heading: 'VALUES' },
  { file: 'SOUL.md', heading: 'SOUL' },
]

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

export function loadPersonaText(config = {}) {
  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  const personaDir = config.personaDir || join(dshHome, 'persona')

  const sections = []
  for (const { file, heading } of PERSONA_FILES) {
    const content = readFirstExisting([
      join(personaDir, file),
      join(PACKAGE_ROOT, 'personas', file),
    ])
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
