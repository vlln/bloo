/** zh: "12月5日 02:54"; en: "Dec 5, 2:54 AM" — no seconds, locale-appropriate order. */
export function formatShortTime(iso: string, locale: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (locale === 'zh') {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** Elapsed time between two instants: "42s", "3m 5s", "1h 20m". Empty when the start is unknown. */
export function formatElapsed(startIso?: string | null, endIso?: string | null, nowMs = Date.now()): string {
  if (!startIso) return ''
  const start = Date.parse(startIso)
  if (!Number.isFinite(start)) return ''
  const end = endIso ? Date.parse(endIso) : nowMs
  const sec = Math.max(0, Math.floor(((Number.isFinite(end) ? end : nowMs) - start) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ${sec % 60}s`
  return `${Math.floor(min / 60)}h ${min % 60}m`
}
