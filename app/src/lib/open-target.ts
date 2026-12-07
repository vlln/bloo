/**
 * Where a local path opens in the App. The deliverable preview only reads registered artifacts, so
 * loaded skills open read-only by name, memory files go to 「记忆」, notes to 「笔记」, and anything else to the system app.
 */
export type LocalOpen =
  | { kind: 'preview' }
  | { kind: 'skill'; name: string }
  | { kind: 'memory'; path: string }
  /** A file inside a registered library source (a mounted note library). */
  | { kind: 'source'; source: string; path: string }
  | { kind: 'external' }

const TEXT_DOC = /\.(md|markdown|mdx|txt|json|csv|ya?ml)$/i
const MEMORY_FILE = /^(MEMORY\.md|(notes|topics)\/[^/\\]+\.md)$/

// macOS reports /tmp and /var through /private; compare both spellings.
const canonical = (p: string) => p.replace(/^\/private(?=\/(?:tmp|var)\/)/, '').replace(/\/+$/, '')

export function resolveLocalOpen(
  path: string,
  opts: { artifactPaths: string[]; memoryRoot?: string | null; skills?: Array<{ name: string; path?: string }>; sources?: Array<{ id: string; root?: string }> },
): LocalOpen {
  if (/^https?:\/\//i.test(path)) return { kind: 'external' }
  const target = canonical(path)
  const skill = opts.skills?.find((s) => s.path && canonical(s.path) === target)
  if (skill) return { kind: 'skill', name: skill.name }
  if (opts.artifactPaths.some((p) => canonical(p) === target)) return TEXT_DOC.test(path) ? { kind: 'preview' } : { kind: 'external' }
  const root = opts.memoryRoot ? canonical(opts.memoryRoot) : ''
  if (root && target.startsWith(`${root}/`)) {
    const rel = target.slice(root.length + 1)
    if (MEMORY_FILE.test(rel)) return { kind: 'memory', path: rel }
  }
  for (const src of opts.sources ?? []) {
    const base = src.root ? canonical(src.root) : ''
    if (base && target.startsWith(`${base}/`)) return { kind: 'source', source: src.id, path: target.slice(base.length + 1) }
  }
  return { kind: 'external' }
}
