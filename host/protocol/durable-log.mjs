import { appendFile, readFile, writeFile, rename, stat, rm } from 'node:fs/promises'

const writers = new Map()
function serial(path, operation) {
  const result = (writers.get(path) ?? Promise.resolve()).catch(() => {}).then(operation)
  writers.set(path, result)
  void result.finally(() => { if (writers.get(path) === result) writers.delete(path) }).catch(() => {})
  return result
}

export function appendJournal(path, entry) {
  return serial(path, () => appendFile(path, `${JSON.stringify(entry)}\n`))
}

export function writeRecoveryState(path, state) {
  const data = JSON.stringify(state)
  return serial(path, async () => {
    await writeFile(`${path}.tmp`, data)
    await rename(`${path}.tmp`, path)
  })
}

export function compactJournal(path, watermark, keep = 1000) {
  return serial(path, async () => {
    const raw = await readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error })
    const lines = raw.split('\n').filter(Boolean)
    const retained = lines.filter((line, index) => {
      if (index >= lines.length - keep) return true
      try { return !(JSON.parse(line).seq <= watermark) } catch { return true }
    })
    if (retained.length === lines.length) return
    await writeFile(`${path}.compact`, retained.length ? `${retained.join('\n')}\n` : '')
    await rename(`${path}.compact`, path)
  })
}

export function appendRotatingLog(path, text, { maxBytes = 1024 * 1024, backups = 2 } = {}) {
  return serial(path, async () => {
    if (Buffer.byteLength(text) > maxBytes) text = `${JSON.stringify({ truncated: true, prefix: text.slice(0, Math.floor(maxBytes / 8)) })}\n`
    const size = await stat(path).then(s => s.size).catch(error => { if (error.code === 'ENOENT') return 0; throw error })
    if (size && size + Buffer.byteLength(text) > maxBytes) {
      await rm(`${path}.${backups}`, { force: true })
      for (let index = backups - 1; index >= 0; index--) {
        await rename(index ? `${path}.${index}` : path, `${path}.${index + 1}`)
          .catch(error => { if (error.code !== 'ENOENT') throw error })
      }
    }
    await appendFile(path, text)
  })
}
