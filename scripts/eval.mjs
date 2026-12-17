// M7 lightweight in-process Prompt & AX Eval CLI.
// Usage:
//   DEEPSEEK_API_KEY=... node scripts/eval.mjs [--case 'tone-*'] [--runs 1] [--concurrency 3] [--out evals/results/m7.json]
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createAnthropicLlmCall, createOpenAiLlmCall, runEvalCase } from './eval/runner.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values: opts } = parseArgs({
  options: {
    runs: { type: 'string', default: '1' },
    case: { type: 'string', default: '*' },
    concurrency: { type: 'string', default: '3' },
    cases: { type: 'string' },
    out: { type: 'string' },
    compare: { type: 'string' },
    'with-persona': { type: 'string' },
    'ax-probe': { type: 'boolean', default: false },
    protocol: { type: 'string', default: process.env.EVAL_PROTOCOL || (process.env.ANTHROPIC_API_KEY && !process.env.DEEPSEEK_API_KEY ? 'anthropic' : 'openai') },
    model: { type: 'string', default: process.env.EVAL_MODEL || 'deepseek-chat' },
    'base-url': { type: 'string', default: process.env.EVAL_BASE_URL || process.env.ANTHROPIC_BASE_URL || 'https://api.deepseek.com/v1' },
  },
})

const runs = Number(opts.runs)
const concurrency = Number(opts.concurrency)
if (![runs, concurrency].every((n) => Number.isInteger(n) && n > 0)) {
  throw new Error('runs and concurrency must be positive integers')
}
const apiKey = process.env.EVAL_API_KEY || (opts.protocol === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.DEEPSEEK_API_KEY) || ''
if (!apiKey) {
  throw new Error('DEEPSEEK_API_KEY, ANTHROPIC_API_KEY, or EVAL_API_KEY is required')
}

function matchGlob(pattern, value) {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)
  return re.test(value)
}

const caseDir = resolve(opts.cases || join(root, 'evals/cases'))
const files = (await readdir(caseDir)).filter((f) => f.endsWith('.json')).sort()
const cases = []
for (const file of files) {
  const parsed = JSON.parse(await readFile(join(caseDir, file), 'utf8'))
  if (matchGlob(opts.case, parsed.id)) cases.push(parsed)
}
if (!cases.length) throw new Error(`No cases matching ${opts.case} in ${caseDir}`)

const personaOverrides = opts['with-persona']
  ? JSON.parse(await readFile(resolve(opts['with-persona']), 'utf8'))
  : null

const llmCall = opts.protocol === 'anthropic'
  ? createAnthropicLlmCall({ apiKey, baseUrl: opts['base-url'], model: opts.model, timeoutMs: 240_000 })
  : createOpenAiLlmCall({ apiKey, baseUrl: opts['base-url'], model: opts.model, timeoutMs: 240_000 })

if (opts['ax-probe']) {
  const probeCase = cases[0]
  const run = await runEvalCase({ caseDef: probeCase, llmCall, personaOverrides })
  const callsSummary = run.calls.map((c) => ({ name: c.name, args: c.args, ok: c.output?.ok ?? true }))
  console.log(`[AX Probe] task=${probeCase.id} pass=${run.pass} calls=${JSON.stringify(callsSummary)}`)
  console.log(`[AX Probe] reply=${run.reply}`)
  const follow = await llmCall({
    messages: [
      { role: 'system', content: 'You are reviewing the Agent Experience (AX) of the toolset and prompts you just used. Be concise, concrete, and list 3-5 real friction points (ambiguities, missing fields, awkward params, redundant rules) in plain Chinese.' },
      { role: 'user', content: `Task input: ${JSON.stringify(probeCase.input)}\nCalls executed: ${JSON.stringify(run.calls, null, 2)}\nYour reply: ${run.reply}\n\n请客观自报完成这个任务过程中，工具、参数、返回值、上下文或指令里让你觉得不顺手、有歧义或多余的地方（3-5 条）。` },
    ],
    tools: [],
  })
  console.log('\n=== AX Friction Self-Report ===\n' + follow.message.content)
  process.exit(0)
}
const queue = []
for (const c of cases) {
  for (let r = 1; r <= runs; r += 1) queue.push({ caseDef: c, repetition: r })
}

const results = []
let cursor = 0
async function worker() {
  while (cursor < queue.length) {
    const item = queue[cursor++]
    const res = await runEvalCase({ caseDef: item.caseDef, llmCall, personaOverrides })
    results.push({ ...res, repetition: item.repetition })
    const mark = res.pass ? '✔' : '✖'
    const callsStr = res.calls.map((c) => c.name).join(',') || '-'
    console.log(`${mark} [${res.dimension}] ${res.id}#${item.repetition} (${res.latencyMs}ms, tools=${callsStr})${res.pass ? '' : ` -> ${res.failures.join('; ')}`}`)
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()))

const byCase = {}
const byDim = {}
for (const r of results) {
  byCase[r.id] = byCase[r.id] || { pass: 0, total: 0, dimension: r.dimension }
  byCase[r.id].total += 1
  if (r.pass) byCase[r.id].pass += 1
}
for (const [id, stat] of Object.entries(byCase)) {
  const rate = stat.pass / stat.total
  byDim[stat.dimension] = byDim[stat.dimension] || []
  byDim[stat.dimension].push(rate)
  byCase[id].rate = rate
}
const overall = Object.values(byCase).reduce((s, x) => s + x.rate, 0) / Object.keys(byCase).length
const summary = {
  model: opts.model,
  overall: Number(overall.toFixed(4)),
  dimensions: Object.fromEntries(
    Object.entries(byDim).map(([d, arr]) => [d, Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4))]),
  ),
  perCase: byCase,
}

console.log(`\nSummary (${opts.model}): overall=${(summary.overall * 100).toFixed(1)}% · ${Object.entries(summary.dimensions).map(([k, v]) => `${k}=${(v * 100).toFixed(0)}%`).join(' ')}`)

if (opts.out) {
  const outPath = resolve(opts.out)
  await mkdir(dirname(outPath), { recursive: true })
  await writeFile(outPath, JSON.stringify({ startedAt: new Date().toISOString(), summary, results }, null, 2), 'utf8')
  console.log(`Saved: ${outPath}`)
}

if (opts.compare) {
  const base = JSON.parse(await readFile(resolve(opts.compare), 'utf8'))
  const delta = ((summary.overall - (base.summary?.overall ?? 0)) * 100).toFixed(1)
  console.log(`Vs baseline (${opts.compare}): ${Number(delta) >= 0 ? '+' : ''}${delta}%`)
}
