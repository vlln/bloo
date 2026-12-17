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
  ? createAnthropicLlmCall({ apiKey, baseUrl: opts['base-url'], model: opts.model })
  : createOpenAiLlmCall({ apiKey, baseUrl: opts['base-url'], model: opts.model })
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
