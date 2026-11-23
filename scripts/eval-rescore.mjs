import { readFile, writeFile, readdir } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateCase, assertReplay, score } from './eval/core.mjs'

const { values } = parseArgs({ options: { input: { type: 'string' }, out: { type: 'string' } } })
if (!values.input) throw new Error('--input <result.json> required; reuses recorded replies and judge verdicts without model calls')
const input = resolve(values.input)
const document = JSON.parse(await readFile(input, 'utf8'))
if (!Array.isArray(document.results) || !document.results.length) throw new Error('nonempty results required')
const directory = join(dirname(fileURLToPath(import.meta.url)), '../evals/cases')
const cases = await Promise.all((await readdir(directory)).filter((name) => name.endsWith('.json'))
  .map(async (name) => validateCase(JSON.parse(await readFile(join(directory, name), 'utf8')))))
const selected = cases.filter((c) => document.results.some(({ id }) => id === c.id))
const results = document.results.map((run) => {
  const c = selected.find(({ id }) => id === run.id)
  if (!c) throw new Error(`unknown recorded case ${run.id}`)
  return { ...run, ...assertReplay(c, run) }
})
const summary = score(selected, results, document)
const output = resolve(values.out ?? input)
await writeFile(output, `${JSON.stringify({ ...document, rescoredAt: new Date().toISOString(), summary, results }, null, 2)}\n`, { mode: 0o600 })
for (const [dimension, rate] of Object.entries(summary.byDimension)) console.log(`${dimension}: ${rate === null ? 'N/A' : `${(rate * 100).toFixed(1)}%`}`)
console.log(`Total: ${(summary.total * 100).toFixed(1)}%; tokens: ${summary.tokens}; latency: ${summary.latencyMs}ms`)
console.log(`Rescored ${results.length} stored samples; model calls: 0; delta: ${(summary.comparison.delta * 100).toFixed(2)}pp`)
console.log(`JSON: ${output}`)
