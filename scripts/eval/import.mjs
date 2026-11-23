import { homedir } from 'node:os'
import { resolve, join, relative, isAbsolute } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'

export function redact(value) {
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, /^(?:authorization|cookie|password|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i.test(key) ? '[REDACTED]' : redact(item)]))
  if (typeof value !== 'string') return value
  return value
    .replace(/https?:\/\/[^\s<>"']+/giu, '[URL]')
    .replace(/\b(?:sk|sk-proj)-[a-z0-9_-]{8,}/giu, '[REDACTED_KEY]')
    .replace(/((?:api[_ -]?key|password|secret|token|验证码|校验码|密码|OTP)\s*[:：=]?\s*)[^\s,，。;；"'}]+/giu, '$1[REDACTED]')
    .replace(/\bBearer\s+\S+/giu, 'Bearer [REDACTED]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu, '[EMAIL]')
    .replace(/(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/gu, '[PHONE]')
    .replace(/(?<!\d)\d{17}[\dX](?!\d)/giu, '[ID]')
    .replace(/\/(?:Users|home)\/[^\s/"']+/gu, '/[HOME]')
}

const textOf = (data) => (data?.message?.content ?? data?.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join('\n')
const latest = (snapshots, seq) => (snapshots ?? []).filter((snapshot) => snapshot.seq <= seq).sort((a, b) => b.seq - a.seq)[0]

export function importEvents(document) {
  const raw = Array.isArray(document) ? document : document.events ?? document.records?.map((record) => record.event)
  if (!Array.isArray(raw)) throw new Error('expected events, records or event array')
  const events = raw.map((record) => record.event ?? record).sort((a, b) => a.seq - b.seq)
  if (events.some((event, i) => !Number.isSafeInteger(event.seq) || typeof event.type !== 'string' || (i && event.seq <= events[i - 1].seq))) throw new Error('invalid/duplicate event sequence')
  const users = events.filter((event) => event.type === 'user/message' && ['user', 'sdk', 'headless'].includes(event.data?.source?.kind))
  return users.map((event, index) => {
    const end = users[index + 1]?.seq ?? Infinity
    const subsequent = events.filter((item) => item.seq > event.seq && item.seq < end)
    const calls = new Map(subsequent.filter((item) => item.type === 'tool/call').map((item) => [item.data.callId ?? item.data.id, item.data.name]))
    const stubs = {}
    for (const result of subsequent.filter((item) => item.type === 'tool/result')) {
      const message = result.data?.message
      const name = result.data?.name ?? calls.get(result.data?.callId ?? message?.toolCallId ?? message?.source?.callId)
      if (!name) continue
      let value = result.data?.value ?? result.data?.result
      if (value === undefined) {
        const text = textOf(result.data)
        try { value = JSON.parse(text) } catch { value = { ok: !message?.isError, text } }
      }
      ;(stubs[name] ??= { results: [] }).results.push(value)
    }
    const memory = latest(document.memorySnapshots, event.seq)
    const work = latest(document.workSnapshots, event.seq)
    const allCalls = new Map(events.filter((item) => item.type === 'tool/call').map((item) => [item.data.callId ?? item.data.id, item.data.name]))
    const before = events.filter((item) => item.seq < event.seq && item.type === 'tool/result'
      && (item.data?.name ?? allCalls.get(item.data?.callId ?? item.data?.message?.toolCallId)) === 'work_list').at(-1)
    let workList = work?.value
    if (!workList && before) { try { workList = before.data.value ?? before.data.result ?? JSON.parse(textOf(before.data)) } catch {} }
    const priorTurns = events.filter((item) => item.seq < event.seq && ['user/message', 'assistant/message'].includes(item.type))
      .map((item) => ({ role: item.type === 'user/message' ? 'user' : 'assistant', text: textOf(item.data) })).filter(({ text }) => text)
    return redact({ id: `real-turn-${index + 1}`, dimension: 'routing', source: 'real',
      setup: { memory: (memory?.entries ?? []).map((entry) => {
        const version = entry.versions?.at(-1) ?? entry
        return { id: entry.id, text: version.text ?? version.description, scope: entry.scopeId ?? version.scope ?? 'global',
          kind: version.kind ?? 'fact', source: ['user', 'user_said'].includes(version.source?.kind ?? version.source) ? 'user' : 'agent' }
      }), tasks: (workList?.tasks ?? []).map((task) => ({ ...task, goal: task.goal ?? task.title })), priorTurns,
        memorySnapshotMissing: !memory, workSnapshotMissing: !workList, workListSnapshot: workList ?? null },
      input: { kind: 'user', text: textOf(event.data) }, stubs,
      expect: { TODO: '人工标注维度、工具/参数/安静/记忆断言；检查快照时点与脱敏，删除此 TODO 后才能回放。' },
    })
  })
}

export async function writeImports(cases, directory = join(homedir(), 'whale-eval-imports', new Date().toISOString().replace(/[:.]/g, '-')), repo) {
  const out = resolve(directory)
  if (repo) {
    const path = relative(resolve(repo), out)
    if (!path || (!path.startsWith('..') && !isAbsolute(path))) throw new Error('import output must be outside the repository')
  }
  await mkdir(out, { recursive: true, mode: 0o700 })
  for (const c of cases) await writeFile(join(out, `${c.id}.json`), `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  return out
}
