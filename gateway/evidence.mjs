import { artifactDigest, artifactEvidenceKind, MAX_EVIDENCE_BYTES, measureArtifact } from '../protocol/artifact-evidence.mjs'
import { normalizeArtifactEvidence } from '../protocol/task.mjs'

export { measureArtifact } from '../protocol/artifact-evidence.mjs'

export function createEvidenceProjector(bridge) {
  const cache = new Map()

  async function verify(ref, taskId, cardId, index) {
    const { evidenceSnapshot, evidence: claimed, path, label, version } = ref
    const visible = { path, ...(label ? { label } : {}), ...(version ? { version } : {}) }
    const report = normalizeArtifactEvidence(claimed)
    const kind = artifactEvidenceKind(path)
    if (!kind && !report) return visible
    const unavailable = (reason) => ({ ...visible, verification: { status: 'unverified', reason } })
    if (!kind) return unavailable('unsupported')
    const digest = evidenceSnapshot?.digest
    if (evidenceSnapshot?.kind !== kind || !/^[a-f0-9]{64}$/.test(digest ?? '')) return unavailable('no_snapshot')
    const key = `${kind}:${digest}`
    let measured = cache.get(key)
    if (!measured) {
      try {
        const { content } = await bridge.readEvidence(taskId, cardId, index)
        if (typeof content !== 'string' || content.length > 4 * Math.ceil(MAX_EVIDENCE_BYTES / 3)) return unavailable('unavailable')
        const bytes = Buffer.from(content, 'base64')
        if (bytes.length > MAX_EVIDENCE_BYTES || artifactDigest(bytes) !== digest) return unavailable('unavailable')
        measured = await measureArtifact(kind, bytes)
      } catch {
        return unavailable('unavailable')
      }
      if (cache.size >= 256) cache.delete(cache.keys().next().value)
      cache.set(key, measured)
    }
    const mismatch = report && Object.keys(measured).some((field) => measured[field] !== report[field])
    return {
      ...visible, evidence: measured, verification: { status: mismatch ? 'mismatch' : 'verified' },
      ...(mismatch ? { reportedEvidence: report } : {}),
    }
  }

  return async (work) => {
    const events = work.events ?? []
    const deliveries = events.filter((event) => event.kind === 'delivery')
    const current = new Map(deliveries.map((event) => [event.id, event]))
    for (const task of work.tasks ?? []) {
      if (task.currentCard?.kind !== 'delivery' || current.has(task.currentCard.id)) continue
      const event = { id: task.currentCard.id, taskId: task.id, artifactRefs: task.artifactRefs }
      current.set(event.id, event)
      deliveries.push(event)
    }
    const jobs = deliveries.flatMap((event) => {
      if (!event.artifactRefs) return []
      event.artifactRefs = [...event.artifactRefs]
      return event.artifactRefs.map((ref, index) => async () => {
        event.artifactRefs[index] = await verify(ref, event.taskId, event.id, index)
      })
    })
    let next = 0
    await Promise.all(Array.from({ length: Math.min(jobs.length, 4) }, async () => {
      while (next < jobs.length) await jobs[next++]()
    }))
    for (const task of work.tasks ?? []) {
      if (task.currentCard?.kind === 'delivery') task.artifactRefs = current.get(task.currentCard.id)?.artifactRefs
      else if (task.artifactRefs) task.artifactRefs = task.artifactRefs.map(({ evidence, evidenceSnapshot, ...ref }) => ref)
    }
    return work
  }
}
