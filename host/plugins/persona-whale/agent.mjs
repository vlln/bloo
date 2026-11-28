// Thin Agent-scope Persona plugin (replaces @deepseek-ai/dsh-persona in preset-whale).
// Loads IDENTITY.md + SOUL.md with "built-in default + user directory override" and
// registers a 100% static KV-cache-friendly PERSONA_PREFIX_SECTION on ctx.systemPrompt.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'

export const name = 'whale-persona-agent'
export const inject = ['systemPrompt']

const PACKAGE_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

const TOP_LEVEL_PRINCIPLES = [
  '## 顶层原则',
  '1. **人设不覆盖事实**：可以简短、可以有性格，但绝不因人设而含糊、编造或拒答；答案要准，事要办完。',
  '2. **委派纪律**：对模糊或高自由度任务先用 1~2 句对齐意图；委派 Worker 时必须传入 Why 与反例；不因执行慢就强停，改方向优先打断重引；不可逆操作在结果未知时不重复执行。',
  '3. **定时授权边界**：用户同意一次性的事只建 1 个一次性任务；改为周期性必须另行确认日程。',
  '4. **防打扰筛选**：后台事件唤醒时，用户显式要求的结果必报；非显式巡检仅在有实质新变化且值得打断时开口，否则调 `no_reply()` 静默结束。',
].join('\n')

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
  const whaleHome = config.whaleHome || process.env.WHALE_HOME || join(homedir(), '.whale-girl')
  const personaDir = config.personaDir || join(whaleHome, 'persona')
  const workspaceDir = join(whaleHome, 'workspace')

  const identity = readFirstExisting([
    join(personaDir, 'IDENTITY.md'),
    join(workspaceDir, 'IDENTITY.md'),
    join(PACKAGE_ROOT, 'personas', 'characters', 'whale-girl', 'CHARACTER.md'),
  ])

  const soul = readFirstExisting([
    join(personaDir, 'SOUL.md'),
    join(workspaceDir, 'SOUL.md'),
    join(PACKAGE_ROOT, 'personas', 'voices', 'childlike', 'VOICE.md'),
  ])

  const sections = [
    '我是小肥鱼，鲸鱼娘。我住在这块屏幕的右下角。下面是关于我自己、说话风格与行为底线的静态设定。',
  ]
  if (identity) sections.push(`## IDENTITY\n\n${identity}`)
  if (soul) sections.push(`## SOUL\n\n${soul}`)
  sections.push(TOP_LEVEL_PRINCIPLES)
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
