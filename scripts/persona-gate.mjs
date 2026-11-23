// Developer tool: replay the existing cases with the text of one of her recorded persona changes in place.
// Nothing in the host waits for this; her change is already in effect. Run it by hand when a change looks suspect.
//   node scripts/persona-gate.mjs --dir <WHALE_HOME>/persona --change <n> [--baseline a,b] [--runs 1]
// Prints one JSON verdict line: {"passed":bool,"summary":"...","baseline":{...}}; exit 2 = could not run.
import { execFile } from 'node:child_process'
import { promisify, parseArgs } from 'node:util'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const exec = promisify(execFile)
const { values } = parseArgs({ options: { dir: { type: 'string' }, change: { type: 'string' }, baseline: { type: 'string' }, runs: { type: 'string', default: '1' } } })
if (!values.dir || !values.change) throw new Error('--dir and --change are required')

const work = await mkdtemp(join(tmpdir(), 'whale-persona-gate-'))
async function replay(cases, name, persona) {
  const dir = join(work, name)
  await mkdir(dir, { recursive: true })
  for (const c of cases) await writeFile(join(dir, `${c.id}.json`), JSON.stringify(c))
  const out = join(work, `${name}.json`)
  // Replays run with the gates switched off inside them: a change made during a replay is never itself replayed.
  await exec(process.execPath, ['scripts/eval.mjs', '--cases', dir, '--runs', values.runs, '--out', out, '--with-persona', persona],
    { cwd: root, env: process.env, maxBuffer: 16_000_000 }).catch((error) => { if (error.code !== 2) throw error })
  const { summary, results } = JSON.parse(await readFile(out, 'utf8'))
  if (results.some((run) => run.error)) throw Object.assign(new Error(`replay harness error: ${results.find((run) => run.error).error}`), { infrastructure: true })
  return summary.perCase
}

try {
  if (!process.env.DEEPSEEK_API_KEY) throw new Error('no model key for the replay gate')
  const index = JSON.parse(await readFile(join(values.dir, 'index.json'), 'utf8'))
  const change = index.changes.find((item) => item.id === Number(values.change))
  if (!change) throw new Error(`no persona change ${values.change}`)
  const persona = join(work, 'persona.json')
  await writeFile(persona, JSON.stringify({ [change.file]: await readFile(join(values.dir, 'changes', `${change.id}.md`), 'utf8') }))
  // The same cases the usage gate holds a usage to: her standing behaviour, without the usage-writing ones.
  const all = (await readdir(join(root, 'evals/cases'))).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5))
  const wanted = values.baseline ? values.baseline.split(',').map((id) => id.trim()).filter(Boolean) : all.filter((id) => !id.startsWith('grow-'))
  const cases = await Promise.all(wanted.map(async (id) => JSON.parse(await readFile(join(root, 'evals/cases', `${id}.json`), 'utf8'))))
  const reference = JSON.parse(await readFile(join(root, 'evals/results/baseline.json'), 'utf8')).summary.perCase
  const first = await replay(cases, 'baseline', persona)
  // A case only counts as regressed if it was fully passing before and fails again on a retry.
  let regressed = first.filter((row) => row.rate < 1 && reference.find((old) => old.id === row.id)?.rate === 1).map((row) => row.id)
  if (regressed.length) {
    const retry = await replay(cases.filter((c) => regressed.includes(c.id)), 'baseline-retry', persona)
    regressed = retry.filter((row) => row.rate < 1).map((row) => row.id)
  }
  const passed = !regressed.length
  console.log(JSON.stringify({ passed, summary: passed ? `回放通过：基线 ${first.length} 条无退步` : `基线退步：${regressed.join('、')}`,
    baseline: { cases: first.length, regressed } }))
} catch (error) {
  console.log(JSON.stringify({ passed: false, blocked: true, reason: String(error?.message ?? error).slice(0, 300) }))
  process.exitCode = 2
} finally {
  await rm(work, { recursive: true, force: true })
}
