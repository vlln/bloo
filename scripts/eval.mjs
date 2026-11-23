import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir, mkdtemp, symlink, realpath, readdir, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { RemoteTarget } from '../host/plugins/worker-dsh/remote.mjs'
import { MemoryLedger } from '../host/protocol/memory.mjs'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { SkillStore } from '../host/protocol/skills.mjs'
import { validateCase, assertReplay, score, glob, visibleReply } from './eval/core.mjs'
import { redact } from './eval/import.mjs'
import { judgeInput } from './eval/judge.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const exec = promisify(execFile)
const { values: options } = parseArgs({ options: {
  runs: { type: 'string', default: '3' }, case: { type: 'string', default: '*' },
  concurrency: { type: 'string', default: '3' }, out: { type: 'string' }, compare: { type: 'string' },
  cases: { type: 'string' }, keep: { type: 'boolean', default: false }, 'with-skill': { type: 'string' },
  'with-persona': { type: 'string' },
} })
const runs = Number(options.runs)
const concurrency = Number(options.concurrency)
if (![runs, concurrency].every((n) => Number.isInteger(n) && n > 0)) throw new Error('runs/concurrency must be positive integers')
if (!process.env.DEEPSEEK_API_KEY) throw new Error('DEEPSEEK_API_KEY is required')
const cli = await realpath((await exec('which', ['dsh'])).stdout.trim())
const require = createRequire(join(dirname(dirname(cli)), 'package.json'))
const yaml = require('js-yaml')
const bundle = yaml.load(await readFile(join(root, 'host/cordis.patch.yml'), 'utf8'))
const preset = bundle[0].insert.find(({ id }) => id === 'preset-whale')
const toneRubric = JSON.parse(await readFile(join(root, 'evals/tone-rubric-v2.json'), 'utf8'))
const rubric = toneRubric
// Usage acceptance cases are judged on what was left on disk, with their own rubric.
const usageRubric = JSON.parse(await readFile(join(root, 'evals/usage-rubric-v1.json'), 'utf8'))
const cases = []
// --cases <dir> replays another directory of case files, e.g. the acceptance cases kept beside a usage.
const candidate = options['with-skill'] ? JSON.parse(await readFile(resolve(options['with-skill']), 'utf8')) : null
// --with-persona <files.json>: candidate persona files ({"SOUL.md": "..."}) put in place in every case (scripts/persona-gate.mjs).
const persona = options['with-persona'] ? JSON.parse(await readFile(resolve(options['with-persona']), 'utf8')) : null
const caseDir = resolve(options.cases ?? join(root, 'evals/cases'))
for (const file of (await readdir(caseDir)).filter((name) => name.endsWith('.json')).sort()) {
  const c = validateCase(JSON.parse(await readFile(join(caseDir, file), 'utf8')))
  if (cases.some(({ id }) => id === c.id)) throw new Error(`duplicate case ${c.id}`)
  if (glob(options.case, c.id)) cases.push(c)
}
if (!cases.length) throw new Error('no matching cases')
const work = join(root, '.work/eval')
await mkdir(work, { recursive: true })
const startedAt = new Date().toISOString()
const batch = await mkdtemp(join(work, 'run-'))

async function until(read, timeout = 120_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await read()
    if (value) return value
    await delay(200)
  }
  throw new Error('isolated DSH timeout')
}

/** Text files under one root, relative path -> content; what file assertions and rescoring read. */
async function snapshot(dir, { limit = 300, maxBytes = 64 * 1024 } = {}) {
  const files = {}
  const walk = async (rel) => {
    const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch((error) => { if (error.code === 'ENOENT') return []; throw error })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || Object.keys(files).length >= limit) continue
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile() && (await stat(join(dir, path))).size <= maxBytes) files[path] = await readFile(join(dir, path), 'utf8')
    }
  }
  await walk('')
  return files
}

async function judge(c, run, rubric = c.expect.judge.rubric === 'usage' ? usageRubric : toneRubric) {
  const start = Date.now()
  const context = judgeInput(c, run)
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST', signal: AbortSignal.timeout(90_000),
    headers: { authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: rubric.model, temperature: 0, max_tokens: 500,
      response_format: { type: 'json_object' }, messages: [
        { role: 'system', content: rubric.instruction },
        { role: 'user', content: JSON.stringify(context) },
      ] }),
  })
  if (!response.ok) throw new Error(`judge HTTP ${response.status}`)
  const data = await response.json()
  const verdict = JSON.parse(data.choices[0].message.content)
  if (typeof verdict.pass !== 'boolean' || typeof verdict.reason !== 'string') throw new Error('invalid judge verdict')
  return { ...verdict, rubricId: rubric.id, model: rubric.model, temperature: 0, context,
    tokens: { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens, totalTokens: data.usage.total_tokens }, latencyMs: Date.now() - start }
}

async function replay(c, repetition) {
  const dir = await mkdtemp(join(batch, `${c.id}-${repetition}-`))
  const home = join(dir, 'content')
  const workspace = join(home, 'workspace')
  const env = { ...process.env, DSH_HOME: join(dir, 'dsh'), WHALE_HOME: home,
    WHALE_DATA: join(dir, 'data'), WHALE_LOG: join(dir, 'pet.log'), WGB_EVAL_CASE: join(dir, 'case.json'), WGB_EVAL_DIR: dir }
  delete env.WGB_DSH_TEST_HOME
  delete env.WGB_DSH_TEST_LOG
  let child
  let exited
  let diagnostics = ''
  let remote
  const result = { id: c.id, repetition, calls: [], reply: '', tokens: {}, latencyMs: 0 }
  const start = Date.now()
  try {
    await mkdir(workspace, { recursive: true })
    for (const [path, content] of Object.entries(c.setup.files ?? {})) {
      await mkdir(dirname(join(workspace, path)), { recursive: true })
      await writeFile(join(workspace, path), content)
    }
    for (const [file, content] of Object.entries(persona ?? {})) await writeFile(join(workspace, file), content)
    const ledger = new MemoryLedger()
    for (const entry of c.setup.memory ?? []) {
      const record = ledger.change(ledger.state, { op: 'create', text: entry.text, scope: entry.scope ?? 'user', kind: entry.kind ?? 'preference' },
        { kind: entry.source === 'user' ? 'user_said' : 'agent_inferred', ref: 'eval-seed' })
      ledger.state.entries.find(({ id }) => id === record.id).id = entry.id
    }
    await writeFile(join(workspace, '.facts.json'), JSON.stringify(ledger.state), { mode: 0o600 })
    const tasks = new TaskStore(home)
    for (const task of c.setup.tasks ?? []) await tasks.create(task)
    const roots = { notes: join(home, 'notes'), skills: join(home, 'skills'), workspace }
    for (const [path, content] of Object.entries(c.setup.notes ?? {})) {
      await mkdir(dirname(join(roots.notes, path)), { recursive: true })
      await writeFile(join(roots.notes, path), content)
    }
    const skills = new SkillStore(home)
    // `gate: 'skip'` is the host-only entry: it also lets a case seed a built-in or a version already past its trial.
    for (const skill of c.setup.skills ?? []) await skills.write(skill, { source: 'eval-seed', gate: 'skip' })
    // --with-skill <draft.json>: a candidate usage put in effect in every case, on top of the case's own seeds (scripts/skill-gate.mjs).
    if (candidate) await skills.write(candidate, { source: 'gate-candidate', gate: 'skip' })
    // File assertions on the skills root judge what she wrote herself; built-in usages the host installs are not her output.
    const grown = async (name) => {
      const files = await snapshot(roots[name])
      if (name !== 'skills') return files
      const shipped = new Set((await skills.list()).filter(({ source }) => source === 'built-in').map(({ id }) => id))
      return Object.fromEntries(Object.entries(files).filter(([path]) => !shipped.has(path.split('/')[0])))
    }
    const watched = [...new Set([...(c.expect.files ?? []).map((rule) => rule.root), ...(c.expect.judge?.rubric === 'usage' ? ['notes'] : [])])]
    result.filesBefore = Object.fromEntries(await Promise.all(watched.map(async (name) => [name, await grown(name)])))
    await writeFile(env.WGB_EVAL_CASE, JSON.stringify(c), { mode: 0o600 })
    await exec('dsh', ['--profile', 'web', '--dump-config'], { cwd: root, env, maxBuffer: 4_000_000 })
    const modules = join(env.DSH_HOME, 'profiles/web/node_modules')
    await mkdir(modules, { recursive: true })
    await symlink(join(root, 'host'), join(modules, 'whale-girl-bot'))
    const overlay = join(dir, 'eval.patch.yml')
    const plugins = preset.config.plugins.map((plugin) => plugin.id === 'main-tools'
      ? { ...plugin, name: join(root, 'scripts/eval/stubs.mjs') } : plugin)
    await writeFile(overlay, yaml.dump([
      { id: 'preset-whale', config: { ...preset.config, plugins } },
      { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-chat' } },
      { id: 'session-title-llm', disabled: true },
    ]))
    child = spawn('dsh', ['--profile', 'web', '--patch', join(root, 'host/cordis.patch.yml'), '--patch', overlay, '--no-open', '--port', '0'],
      { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] })
    exited = new Promise((resolve) => child.once('exit', resolve))
    child.stdout.on('data', (chunk) => { diagnostics += chunk })
    child.stderr.on('data', (chunk) => { diagnostics += chunk })
    child.on('error', (error) => { diagnostics += error.message })
    const startup = await until(() => {
      if (child.exitCode !== null) throw new Error('DSH exited before startup')
      return diagnostics.match(/dsh web: (https?:\/\/\S+)/)?.[1]
    })
    await until(async () => readFile(join(home, 'ui.json'), 'utf8').catch((error) => { if (error.code !== 'ENOENT') throw error }))
    const response = await fetch(startup, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
    const cookie = response.headers.getSetCookie().map((line) => line.split(';', 1)[0]).join('; ')
    if (!cookie) throw new Error('no isolated auth cookie')
    remote = new RemoteTarget({ origin: new URL(startup).origin, cookie, timeoutMs: 20_000 })
    const probe = await remote.probe()
    if (!probe.connected) throw new Error('isolated DSH probe failed')
    // The first input and every follow-up are real turns; a follow-up may open a fresh session so the
    // only thing carried over is what she wrote to disk (memory, notes, usages).
    const inputs = [{ text: c.input.text }, ...(c.input.followups ?? [])]
    let sessionId
    let turnCount = 0
    result.messages = []
    result.toolResults = []
    result.toolTranscript = []
    result.turns = []
    result.tokens = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    result.steps = 0
    for (const [index, input] of inputs.entries()) {
      if (index === 0 || input.newSession) {
        sessionId = (await remote.create({ cwd: workspace, sessionId: index === 0 ? 'eval-main' : `eval-main-${index + 1}`, agentPreset: 'whale' })).sessionId
        turnCount = 0
        if (index === 0) result.sessionId = sessionId
      }
      const turnStart = Date.now()
      await remote.send(sessionId, input.text)
      const turn = await until(async () => {
        const page = await remote.readTurns(sessionId)
        return (page.turns?.length ?? 0) > turnCount && page.turns.at(-1)
      }, 240_000)
      turnCount += 1
      result.latencyMs += Date.now() - turnStart
      result.reply = turn.text
      for (const key of Object.keys(result.tokens)) result.tokens[key] += turn.usage?.tokens?.[key] ?? 0
      result.steps += turn.usage?.steps ?? 0
      if (!turn.final) {
        // Keep what the host recorded for the failed turn; "outcome error" alone cannot be diagnosed afterwards.
        const failed = (await remote.fetchHistory(sessionId).catch(() => ({ events: [] }))).events
          .filter((event) => event.seq >= turn.startSeq && event.seq <= turn.endSeq && /error|abort/i.test(event.type))
        result.turnFailure = failed.map(({ type, seq, data }) => ({ type, seq, data: redact(JSON.stringify(data ?? null)).slice(0, 4000) }))
        throw new Error(`turn outcome ${turn.outcome}${failed.length ? `: ${redact(JSON.stringify(failed.at(-1).data ?? null)).slice(0, 300)}` : ''}`)
      }
      const history = await remote.fetchHistory(sessionId)
      const events = history.events.filter((event) => event.seq >= turn.startSeq && event.seq <= turn.endSeq)
      const messages = events.filter((event) => event.type === 'assistant/message').map((event) =>
        (event.data.message?.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join(''))
      result.messages.push(...messages)
      const header = events.find((event) => event.type === 'request/header')?.data?.header
      if (header?.config?.provider !== 'deepseek-official' || header.tools?.length !== 24) throw new Error('main preset/provider/tool count mismatch')
      const calls = events.filter((event) => event.type === 'tool/call').map((event) => ({ name: event.data.name,
        args: typeof event.data.arguments === 'string' ? JSON.parse(event.data.arguments) : event.data.arguments, ...(inputs.length > 1 && { turn: index + 1 }) }))
      result.calls.push(...calls)
      result.toolResults.push(...events.filter((event) => event.type === 'tool/result').map((event) => ({ seq: event.seq, ...event.data })))
      result.toolTranscript.push(...events.filter((event) => ['tool/call', 'tool/result'].includes(event.type))
        .map(({ type, seq, data }) => ({ type, seq, data })))
      if (index === 0) {
        const first = events.find((event) => event.type === 'tool/call' || (event.type === 'assistant/message'
          && visibleReply((event.data.message?.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join(''))))
        result.firstAction = first?.type === 'tool/call' ? first.data.name : first ? 'reply' : 'silent'
      }
      if (inputs.length > 1) result.turns.push({ turn: index + 1, sessionId, input: input.text, reply: turn.text, calls: calls.map(({ name }) => name) })
    }
    if (inputs.length === 1) delete result.turns
    result.files = Object.fromEntries(await Promise.all(watched.map(async (name) => [name, await grown(name)])))
    const state = JSON.parse(await readFile(join(workspace, '.facts.json'), 'utf8'))
    const after = new MemoryLedger()
    after.state = state
    result.memory = after.records()
    result.memoryBefore = ledger.records()
    if (c.expect.judge) result.judge = await judge(c, result)
  } catch (error) {
    result.error = String(error.message).replace(/https?:\/\/\S+/g, '[URL]')
    result.diagnostics = redact(diagnostics.slice(-12000))
  } finally {
    if (!result.latencyMs) result.latencyMs = Date.now() - start
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
      const kill = setTimeout(() => child.kill('SIGKILL'), 5000)
      await exited
      clearTimeout(kill)
    }
    if (options.keep) result.kept = dir
    else await rm(dir, { recursive: true, force: true })
  }
  return { ...result, ...assertReplay(c, result) }
}

const jobs = cases.flatMap((c) => Array.from({ length: runs }, (_, i) => ({ c, repetition: i + 1 })))
const results = []
let next = 0
await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
  while (next < jobs.length) {
    const { c, repetition } = jobs[next++]
    const result = await replay(c, repetition)
    results.push(result)
    console.log(`${c.id} ${repetition}/${runs}: ${result.pass ? 'PASS' : result.errors.join('; ')}`)
  }
}))
const comparisonPath = resolve(options.compare ?? join(root, 'evals/results/baseline.json'))
let previous
try { previous = JSON.parse(await readFile(comparisonPath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT' || options.compare) throw error }
const summary = score(cases, results, previous)
const output = resolve(options.out ?? join(root, 'evals/results', `${startedAt.replace(/[:.]/g, '-')}.json`))
await mkdir(dirname(output), { recursive: true })
await writeFile(output, `${JSON.stringify({ version: 1, startedAt, model: 'deepseek-chat', rubricId: rubric.id, runs, summary, results }, null, 2)}\n`, { mode: 0o600 })
for (const [dimension, rate] of Object.entries(summary.byDimension)) console.log(`${dimension}: ${rate === null ? 'N/A' : `${(rate * 100).toFixed(1)}%`}`)
for (const row of summary.perCase) console.log(`${row.id}: ${row.passed}/${row.runs}`)
console.log(`Total: ${(summary.total * 100).toFixed(1)}%; tokens: ${summary.tokens}; latency: ${summary.latencyMs}ms`)
for (const row of summary.perCase.filter(({ rate }) => rate < 1)) console.log(`FAIL ${row.id}: ${[...new Set(results.filter((r) => r.id === row.id && !r.pass).flatMap((r) => r.errors))].join('; ')}`)
if (summary.comparison) console.log(`Comparison: delta ${(summary.comparison.delta * 100).toFixed(1)}pp; newly failing: ${summary.comparison.newlyFailing.join(', ') || 'none'}; case deltas: ${JSON.stringify(summary.comparison.cases)}`)
console.log(`JSON: ${output}`)
if (!options.keep) await rm(batch, { recursive: true, force: true })
if (results.some((result) => result.error)) process.exitCode = 2
