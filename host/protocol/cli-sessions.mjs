// Bounded readers for the JSONL transcripts CLI agents keep on disk. Each Worker plugin supplies its own
// layout and line format; nothing here reads a whole transcript into memory.
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const parseLines = (chunk) => chunk.split('\n').flatMap((line) => {
  if (!line.trim().startsWith('{')) return []
  try { return [JSON.parse(line)] } catch { return [] }
})

/** Parsed lines from the first and last `bytes` of a JSONL file; a line cut by the window is dropped. */
export async function readJsonlEdges(path, bytes = 256 * 1024) {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const slice = async (position, length) => {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position)
      return buffer.subarray(0, bytesRead).toString('utf8')
    }
    if (size <= bytes) {
      const lines = parseLines(await slice(0, size))
      return { head: lines, tail: lines }
    }
    const first = await slice(0, bytes)
    const last = await slice(size - bytes, bytes)
    return {
      head: parseLines(first.slice(0, first.lastIndexOf('\n') + 1)),
      tail: parseLines(last.slice(last.indexOf('\n') + 1)),
    }
  } finally {
    await file.close()
  }
}

/** Newest-first files under root, at most `depth` directories down. Unreadable entries are skipped. */
export async function recentFiles(root, { depth = 1, match = () => true, limit = 50 } = {}) {
  const found = []
  const walk = async (dir, left) => {
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    await Promise.all(entries.map(async (entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return left > 0 ? walk(path, left - 1) : undefined
      if (!entry.isFile() || !match(entry.name)) return
      try { found.push({ path, name: entry.name, mtimeMs: (await stat(path)).mtimeMs }) } catch { /* removed meanwhile */ }
    }))
  }
  await walk(root, depth)
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit)
}

/** Text of a message whose content is a string or an array of typed parts. */
export const transcriptText = (content, types = ['text']) => typeof content === 'string' ? content.trim()
  : Array.isArray(content) ? content.filter((part) => types.includes(part?.type) && typeof part.text === 'string')
    .map((part) => part.text).join('\n').trim() : ''

/** A typed prompt, not a CLI-injected block such as <environment_context> or <command-name>. */
export const isTypedPrompt = (text) => Boolean(text) && !text.startsWith('<') && !text.startsWith('Caveat:')
