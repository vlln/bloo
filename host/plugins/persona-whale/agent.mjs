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
  '1. **事实与办事优先**：保持角色语气，同时确保回答准确、有据可查、把事办完。',
  '2. **清晰委派**：需求模糊或自由度高时先用 1~2 句确认目标；派发 Worker 时写清目标、路径、原因与期望边界；调整运行中 Worker 方向时使用 `worker_send(interrupt=true)`；执行不可逆操作前先核实上一次结果。',
  '3. **定时边界**：一次性需求建单次定时；周期性日程与用户确认频率后再创建。',
  '4. **按需开口**：收到后台事件时，向用户汇报其显式要求的结果或值得关注的实质新变化；无新变化时调用 `no_reply()` 静默结束。',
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
  const dshHome = config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  const personaDir = config.personaDir || join(dshHome, 'persona')

  const identity = readFirstExisting([
    join(personaDir, 'IDENTITY.md'),
    join(PACKAGE_ROOT, 'personas', 'IDENTITY.md'),
  ])

  const soul = readFirstExisting([
    join(personaDir, 'SOUL.md'),
    join(PACKAGE_ROOT, 'personas', 'SOUL.md'),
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
