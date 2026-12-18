type Delivery = { operationId: string } & (
  | { kind: 'utterance'; payload: { text: string } }
  | { kind: 'file_drop'; payload: { files: string[] } }
)

const storageKey = 'whale.pet.outbox.v1'

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

// Only restore fields the Pet itself can submit. The Gateway fingerprints the
// original payload, so keep the exact text, file paths and operation ID.
function readDelivery(value: unknown): Delivery | null {
  if (!value || typeof value !== 'object' || !('operationId' in value) ||
      !('kind' in value) || !('payload' in value)) return null
  const { operationId, kind, payload } = value
  if (!nonEmpty(operationId) || operationId.length > 128 || !payload || typeof payload !== 'object') return null
  if (kind === 'utterance' && 'text' in payload && nonEmpty(payload.text)) {
    return { operationId, kind, payload: { text: payload.text } }
  }
  if (kind === 'file_drop' && 'files' in payload && Array.isArray(payload.files) &&
      payload.files.length && payload.files.every(nonEmpty)) {
    return { operationId, kind, payload: { files: payload.files } }
  }
  return null
}

export function loadPetOutbox(): Delivery[] {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return []
    const items: unknown = JSON.parse(raw)
    if (!Array.isArray(items)) return []
    const queue: Delivery[] = []
    const ids = new Set<string>()
    let hasText = false
    for (const item of items) {
      const delivery = readDelivery(item)
      if (!delivery || ids.has(delivery.operationId)) continue
      if (delivery.kind === 'utterance') {
        if (hasText) continue
        hasText = true
      }
      ids.add(delivery.operationId)
      queue.push(delivery)
    }
    return queue
  } catch {
    return []
  }
}

export function savePetOutbox(queue: Delivery[]): boolean {
  try {
    const storage = window.localStorage
    if (!queue.length) {
      storage.removeItem(storageKey)
      return true
    }
    try {
      storage.setItem(storageKey, JSON.stringify(queue))
    } catch {
      // An oversized append leaves the previous snapshot intact. Once its
      // head is confirmed or cancelled, never offer that stale item again.
      const saved = loadPetOutbox()
      if (saved.length && saved[0].operationId !== queue[0].operationId) {
        const pending = new Set(queue.map(item => item.operationId))
        const remaining = saved.filter(item => pending.has(item.operationId))
        storage.removeItem(storageKey)
        if (remaining.length) storage.setItem(storageKey, JSON.stringify(remaining))
      }
      return false
    }
    return true
  } catch {
    return false
  }
}
