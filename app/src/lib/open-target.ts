/**
 * Where a local path opens in the App. The in-app preview only reads registered deliverables, so
 * memory files go to the Library and every other file (e.g. a skill's SKILL.md) to the system app.
 */
export type LocalOpen =
  | { kind: 'preview' }
  | { kind: 'library'; path: string }
  | { kind: 'external' }

const TEXT_DOC = /\.(md|markdown|mdx|txt|json|csv|ya?ml)$/i
const MEMORY_FILE = /^(MEMORY\.md|(notes|topics)\/[^/\\]+\.md)$/

// macOS reports /tmp and /var through /private; compare both spellings.
const canonical = (p: string) => p.replace(/^\/private(?=\/(?:tmp|var)\/)/, '').replace(/\/+$/, '')

export function resolveLocalOpen(path: string, opts: { artifactPaths: string[]; memoryRoot?: string | null }): LocalOpen {
  if (/^https?:\/\//i.test(path)) return { kind: 'external' }
  const target = canonical(path)
  if (opts.artifactPaths.some((p) => canonical(p) === target)) return TEXT_DOC.test(path) ? { kind: 'preview' } : { kind: 'external' }
  const root = opts.memoryRoot ? canonical(opts.memoryRoot) : ''
  if (root && target.startsWith(`${root}/`)) {
    const rel = target.slice(root.length + 1)
    if (MEMORY_FILE.test(rel)) return { kind: 'library', path: rel }
  }
  return { kind: 'external' }
}
