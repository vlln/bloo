// Zero-dependency Extension & Capability/Trigger manifest protocol for HyperAgent self-extension.

export const EXTENSION_KINDS = Object.freeze(['skill', 'connector', 'device', 'worker', 'trigger'])
export const CAPABILITY_TRANSPORTS = Object.freeze(['skill', 'cli', 'http', 'mcp', 'broker'])

const VALID_KINDS = new Set(EXTENSION_KINDS)
const VALID_TRANSPORTS = new Set(CAPABILITY_TRANSPORTS)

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

  return {
    id,
    kind,
    name,
    description,
    transport,
    ...(raw?.entrypoint ? { entrypoint: String(raw.entrypoint).trim() } : {}),
    ...(raw?.skillPath ? { skillPath: String(raw.skillPath).trim() } : {}),
    ...(raw?.endpoint ? { endpoint: String(raw.endpoint).trim() } : {}),
    ...(raw?.schedule ? { schedule: String(raw.schedule).trim() } : {}),
    ...(raw?.eventType ? { eventType: String(raw.eventType).trim() } : {}),
    ...(Array.isArray(raw?.permissions)
      ? { permissions: raw.permissions.map((p) => String(p).trim()).filter(Boolean) }
      : {}),
    createdAt: raw?.createdAt ? String(raw.createdAt) : new Date().toISOString(),
  }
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
