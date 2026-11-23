// Zero-dependency Extension & Capability/Trigger manifest protocol for HyperAgent self-extension.
import { parseSchedule } from './triggers.mjs'

export const EXTENSION_KINDS = Object.freeze(['skill', 'connector', 'device', 'worker', 'trigger'])
export const CAPABILITY_TRANSPORTS = Object.freeze(['skill', 'cli', 'http', 'mcp', 'broker'])

const VALID_KINDS = new Set(EXTENSION_KINDS)
const VALID_TRANSPORTS = new Set(CAPABILITY_TRANSPORTS)
export const extensionVersion = (manifest) => JSON.stringify(['id', 'grantVersion', 'entrypoint', 'endpoint', 'transport', 'permissions', 'riskLevel', 'scope', 'expiresAt'].map((key) => manifest[key] ?? null))
export const isActiveExtension = (item) => item?.status === 'active' && (!item.expiresAt || Date.parse(item.expiresAt) > Date.now())

/** Validate and normalize an ExtensionManifest (Capability or Trigger). */
export function validateExtensionManifest(raw = {}) {
  const id = String(raw?.id ?? '').trim()
  if (!id || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)) {
    throw new TypeError('ExtensionManifest requires a valid alphanumeric id')
  }
  const kind = String(raw?.kind ?? '').trim()
  if (!VALID_KINDS.has(kind)) {
    throw new TypeError(`Unsupported extension kind: ${kind}`)
  }
  const name = String(raw?.name ?? id).trim()
  const description = String(raw?.description ?? '').trim()
  const transport = raw?.transport
    ? String(raw.transport).trim()
    : kind === 'skill'
      ? 'skill'
      : kind === 'trigger'
        ? 'http'
        : 'cli'
  if (!VALID_TRANSPORTS.has(transport)) {
    throw new TypeError(`Unsupported capability transport: ${transport}`)
  }

  const riskLevel = raw.riskLevel ?? (kind === 'trigger' ? 'reversible' : ['mcp', 'cli'].includes(transport) ? 'grants-capability' : transport === 'skill' ? 'read' : 'reversible')
  if (!['read', 'reversible', 'irreversible', 'grants-capability'].includes(riskLevel)) throw new TypeError('Invalid riskLevel')
  const scope = raw.scope ?? { type: 'global' }
  if (!['global', 'task'].includes(scope.type) || (scope.type === 'task' && !scope.taskId)) throw new TypeError('Invalid scope')
  if (raw.expiresAt != null && !Number.isFinite(Date.parse(raw.expiresAt))) throw new TypeError('Invalid expiresAt')
  const trigger = kind === 'trigger' ? triggerFields(raw) : {}
  if (raw.status != null && !['proposed', 'approved', 'active', 'rejected', 'revoked', 'expired'].includes(raw.status)) throw new TypeError('Invalid status')
  return {
    id,
    kind,
    name,
    description,
    transport,
    status: raw.status ?? 'proposed',
    riskLevel,
    scope: scope.type === 'global' ? { type: 'global' } : { type: 'task', taskId: String(scope.taskId) },
    expiresAt: raw.expiresAt == null ? null : new Date(raw.expiresAt).toISOString(),
    grantedBy: raw.grantedBy ?? null,
    health: raw.health ?? null,
    ...(raw?.entrypoint ? { entrypoint: String(raw.entrypoint).trim() } : {}),
    ...(raw?.skillPath ? { skillPath: String(raw.skillPath).trim() } : {}),
    ...(raw?.endpoint ? { endpoint: String(raw.endpoint).trim() } : {}),
    ...(raw?.schedule ? { schedule: String(raw.schedule).trim() } : {}),
    ...(raw?.eventType ? { eventType: String(raw.eventType).trim() } : {}),
    ...trigger,
    ...(Array.isArray(raw?.permissions)
      ? { permissions: raw.permissions.map((p) => String(p).trim()).filter(Boolean) }
      : {}),
    // Who put it there: only the host's install path may mark an extension as shipped with the product.
    ...(raw?.source === 'built-in' ? { source: 'built-in' } : {}),
    createdAt: raw?.createdAt ? String(raw.createdAt) : new Date().toISOString(),
  }
}

/** Trigger-only fields: what to run and how often it may run. Bad schedules are refused here, not at fire time. */
function triggerFields(raw) {
  if (raw.schedule) parseSchedule(raw.schedule)
  const eventType = String(raw.eventType ?? '').trim()
  if (eventType && !/^[a-z0-9][\w-]*(?:\.[\w-]+)*(?:\.\*)?$/i.test(eventType)) throw new TypeError('Invalid eventType')
  const skill = String(raw.skill ?? '').trim()
  if (skill && !/^[a-z0-9][a-z0-9-]{1,47}$/.test(skill)) throw new TypeError('Invalid skill id')
  const prompt = String(raw.prompt ?? '').trim()
  if (prompt.length > 2000) throw new TypeError('Trigger prompt is too long')
  const limit = (key, max) => {
    if (raw[key] == null) return {}
    const value = Number(raw[key])
    if (!Number.isInteger(value) || value < 1 || value > max) throw new TypeError(`Invalid ${key}`)
    return { [key]: value }
  }
  // Which bot a run wakes. Only the main assistant's own room exists today; the field keeps the record explicit.
  const target = String(raw.target ?? '').trim()
  if (target && target !== 'main') throw new TypeError('Unsupported trigger target')
  return { ...(skill && { skill }), ...(prompt && { prompt }), ...(target && { target }),
    ...limit('maxPerDay', 1440), ...limit('minIntervalMinutes', 10080), ...limit('maxActions', 200) }
}

/**
 * Render a harness-agnostic capability brief so heterogeneous Workers (codex/claude/dsh/devin)
 * can invoke an extended Device, Connector, or Skill without modifying the Worker's own harness.
 */
export function renderCapabilityBrief(manifest) {
  const m = validateExtensionManifest(manifest)
  const lines = [`- [${m.kind}:${m.id}] ${m.name} (${m.transport})`]
  if (m.description) lines.push(`  用途: ${m.description}`)
  if (m.entrypoint) lines.push(`  调用入口: ${m.entrypoint}`)
  if (m.endpoint) lines.push(`  端点: ${m.endpoint}`)
  if (m.skillPath) lines.push(`  说明文档: ${m.skillPath}`)
  if (m.permissions?.length) lines.push(`  权限范围: ${m.permissions.join(', ')}`)
  return lines.join('\n')
}
