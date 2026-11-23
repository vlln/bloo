import { createHash } from 'node:crypto'

export const modelHostId = (target, driver = 'dsh') => `host-${createHash('sha256').update(`${driver}\0${target}`).digest('hex').slice(0, 16)}`

const privateFields = new Set(['origin', 'session', 'sessionId', 'parentSessionId', 'requestedSessionId', 'workerId', 'targetOrigin', 'metadata', 'ownerAgentId', 'sourceChannelId',
  'dispatchRef', 'requestId', 'promptRequestId', 'dispatchRequestId', 'cookie', 'secret', 'authorization',
  'deliveryGate', 'reviewRequest', 'reviewInputs', 'reviewInputsTruncated', 'failureHistory', 'deliveryUIScope'])

export function modelToolValue(value, driver = 'dsh') {
  if (typeof value === 'string') return value.replace(/https?:\/\/(?:localhost|127(?:\.\d+){3}|\[::1\])(?::\d+)?[^\s"<>]*/gi, '[内部地址]')
    .replace(/\b(?:localhost|127(?:\.\d+){3})(?::\d+)?\b/gi, '[内部地址]')
  if (Array.isArray(value)) return value.map((item) => modelToolValue(item, driver))
  if (!value || typeof value !== 'object') return value
  driver = value.driver ?? driver
  return Object.fromEntries(Object.entries(value).filter(([key]) => !privateFields.has(key)).map(([key, item]) => {
    if (key === 'hosts' && Array.isArray(item)) return [key, item.map((host, index) => ({
      id: modelHostId(host.id ?? host.origin ?? host.label ?? String(index), driver),
      label: `执行端 ${index + 1}`, connected: host.connected ?? host.healthy ?? false,
    }))]
    if (key === 'target' && typeof item === 'string') return [key, modelHostId(item, driver)]
    return [key, modelToolValue(item, driver)]
  }))
}
