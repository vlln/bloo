import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { resolve, dirname, relative, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { RemoteTarget } from '../host/plugins/worker-dsh/remote.mjs'

const { values } = parseArgs({ options: { 'startup-file': { type: 'string' }, session: { type: 'string' }, out: { type: 'string' } } })
if (!values['startup-file'] || !values.session) throw new Error('--startup-file <private-url.txt> --session <main-room-id> required')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(values.out ?? join(homedir(), 'whale-eval-exports', `${Date.now()}.json`))
const rel = relative(root, out)
if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error('raw export must be outside repository')
const startup = (await readFile(values['startup-file'], 'utf8')).trim()
const response = await fetch(startup, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
const cookie = response.headers.getSetCookie().map((line) => line.split(';', 1)[0]).join('; ')
if (!cookie) throw new Error('startup URL did not issue auth cookie')
const remote = new RemoteTarget({ origin: new URL(startup).origin, cookie })
if (!(await remote.probe()).connected) throw new Error('DSH probe failed')
const { events, complete } = await remote.fetchHistory(values.session)
if (!complete) throw new Error('incomplete durable history')
await mkdir(dirname(out), { recursive: true, mode: 0o700 })
await writeFile(out, `${JSON.stringify({ events }, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
console.log(`已导出 ${events.length} 个 durable events → ${out}；原文不可入库。`)
