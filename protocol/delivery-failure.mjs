import { createHash } from 'node:crypto'

export function failureKey(kind, text) {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim()
  return createHash('sha256').update(kind + '\0' + normalized).digest('hex').slice(0, 24)
}
