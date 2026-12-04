/**
 * Where a local path opens in the App. The deliverable preview only reads registered artifacts, so
 * loaded skills open read-only by name, memory files go to the Library, and anything else to the system app.
 */
export type LocalOpen =
  | { kind: 'preview' }
  | { kind: 'skill'; name: string }
  | { kind: 'library'; path: string }
  | { kind: 'external' }

const TEXT_DOC = /\.(md|markdown|mdx|txt|json|csv|ya?ml)$/i
const MEMORY_FILE = /^(MEMORY\.md|(notes|topics)\/[^/\\]+\.md)$/

// macOS reports /tmp and /var through /private; compare both spellings.
const canonical = (p: string) => p.replace(/^\/private(?=\/(?:tmp|var)\/)/, '').replace(/\/+$/, '')

export function resolveLocalOpen(
  path: string,
  opts: { artifactPaths: string[]; memoryRoot?: string | null; skills?: Array<{ name: string; path?: string }> },
): LocalOpen {
  if (/^https?:\/\//i.test(path)) return { kind: 'external' }
  const target = canonical(path)
  const skill = opts.skills?.find((s) => s.path && canonical(s.path) === target)
  if (skill) return { kind: 'skill', name: skill.name }
  if (opts.artifactPaths.some((p) => canonical(p) === target)) return TEXT_DOC.test(path) ? { kind: 'preview' } : { kind: 'external' }
  const root = opts.memoryRoot ? canonical(opts.memoryRoot) : ''
  if (root && target.startsWith(`${root}/`)) {
    const rel = target.slice(root.length + 1)
    if (MEMORY_FILE.test(rel)) return { kind: 'library', path: rel }
  }
  return { kind: 'external' }
}
