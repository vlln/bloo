import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { artifactDigest, artifactEvidenceKind, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_REFS } from '../../protocol/artifact-evidence.mjs'

async function readBoundedFile(path, expected) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_EVIDENCE_BYTES) return
    if (expected && (expected.ino !== stat.ino || expected.dev !== stat.dev
      || expected.ctimeMs !== stat.ctimeMs || expected.mtimeMs !== stat.mtimeMs)) return
    const buffer = Buffer.alloc(MAX_EVIDENCE_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    const final = await file.stat()
    if (length === stat.size && stat.mtimeMs === final.mtimeMs && stat.ctimeMs === final.ctimeMs) return buffer.subarray(0, length)
  } finally {
    await file.close()
  }
}

export async function captureEvidence(home, refs, { documents = false } = {}) {
  const canonicalHome = await realpath(home).catch(() => home)
  const root = join(canonicalHome, 'workspace', 'artifacts')
  const vault = join(home, 'tasks', 'evidence')
  const sameDirectory = async () => (await realpath(root)) === root
  let attempts = 0
  return Promise.all(refs.map(async (ref) => {
    const kind = artifactEvidenceKind(ref.path) ?? (documents && /\.(?:md|txt|csv|json|ya?ml)$/i.test(ref.path) ? 'document' : null)
    if (!kind || attempts++ >= MAX_EVIDENCE_REFS) return ref
    const name = basename(ref.path)
    const source = join(root, name)
    if (name.startsWith('.') || ref.path.includes('\0')
      || ![source, join(home, 'workspace', 'artifacts', name), `artifacts/${name}`].includes(ref.path)) return ref
    try {
      if (!await sameDirectory()) return ref
      const before = await lstat(source)
      if (!before.isFile() || before.nlink !== 1) return ref
      const bytes = await readBoundedFile(source, before)
      const after = await lstat(source)
      if (!bytes || !await sameDirectory() || before.ino !== after.ino || before.dev !== after.dev
        || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return ref
      const digest = artifactDigest(bytes)
      await mkdir(vault, { recursive: true, mode: 0o700 })
      const temp = join(vault, `.${randomUUID()}.tmp`)
      try {
        await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' })
        await rename(temp, join(vault, digest))
      } finally {
        await rm(temp, { force: true })
      }
      return { ...ref, evidenceSnapshot: { kind, digest } }
    } catch {
      return ref
    }
  }))
}

export async function readEvidence(home, digest) {
  if (!/^[a-f0-9]{64}$/.test(digest ?? '')) return
  try {
    const bytes = await readBoundedFile(join(home, 'tasks', 'evidence', digest))
    if (bytes && artifactDigest(bytes) === digest) return bytes
  } catch {
    // Missing or damaged snapshot; do not fall back to the mutable original.
  }
}
