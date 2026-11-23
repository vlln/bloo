// Developer tool: replay one self-written usage version and say whether it regresses anything.
// Nothing in the host waits for this; a usage she writes takes effect at once. Run it by hand when a usage looks suspect.
//   node scripts/skill-gate.mjs --home <WHALE_HOME> --skill <id> --version <n> [--baseline a,b] [--runs 1]
// Prints one JSON verdict line: {"passed":bool,"summary":"...","own":{...},"baseline":{...}}; exit 2 = could not run.
import { execFile } from 'node:child_process'
import { promisify, parseArgs } from 'node:util'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SkillStore } from '../host/protocol/skills.mjs'
import { NotesStore } from '../host/protocol/notes.mjs'
import { notesRoot } from '../host/protocol/home.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const exec = promisify(execFile)
const { values } = parseArgs({ options: { home: { type: 'string' }, skill: { type: 'string' }, version: { type: 'string' },
  baseline: { type: 'string' }, runs: { type: 'string', default: '1' }, 'notes-limit': { type: 'string', default: '40' } } })
if (!values.home || !values.skill || !values.version) throw new Error('--home, --skill and --version are required')

/** The fixed fields of a stored version, read back from its rendered file. */
export function draftFromVersion(text, cases, id) {
  const section = (title) => text.match(new RegExp(`^## ${title}\\n([\\s\\S]*?)(?=\\n## |$)`, 'm'))?.[1]?.trim() ?? ''
  return { id, name: text.match(/^# (.+)$/m)?.[1]?.trim() ?? id, domain: text.match(/^- 领域: (.+)$/m)?.[1]?.trim() ?? 'general',
    when: section('何时用'), how: section('怎么做'), writes: section('写到哪'), cases }
}

async function replay(cases, { candidate, name, work, runs = values.runs }) {
  const dir = join(work, name)
  await mkdir(dir, { recursive: true })
  for (const c of cases) await writeFile(join(dir, `${c.id}.json`), JSON.stringify(c))
  const out = join(work, `${name}.json`)
  const args = ['scripts/eval.mjs', '--cases', dir, '--runs', String(runs), '--out', out, '--compare', join(root, 'evals/results/baseline.json')]
  if (candidate) { await writeFile(join(work, `${name}.skill.json`), JSON.stringify(candidate)); args.push('--with-skill', join(work, `${name}.skill.json`)) }
  await exec(process.execPath, args, { cwd: root, env: process.env, maxBuffer: 16_000_000 }).catch((error) => { if (error.code !== 2) throw error })
  const { summary, results } = JSON.parse(await readFile(out, 'utf8'))
  if (results.some((run) => run.error)) throw Object.assign(new Error(`replay harness error: ${results.find((run) => run.error).error}`), { infrastructure: true })
  return summary.perCase
}

const work = await mkdtemp(join(tmpdir(), 'whale-skill-gate-'))
try {
  if (!process.env.DEEPSEEK_API_KEY) throw Object.assign(new Error('no model key for the replay gate'), { infrastructure: true })
  const store = new SkillStore(values.home)
  const version = Number(values.version)
  const base = join(store.dir, values.skill, 'versions')
  const candidate = draftFromVersion(await readFile(join(base, `v${version}.md`), 'utf8'), JSON.parse(await readFile(join(base, `v${version}.cases.json`), 'utf8')), values.skill)
  const record = await store.get(values.skill)
  const current = record?.version && record.version !== version && ['trial', 'active'].includes(record.status)
    ? draftFromVersion(await readFile(join(base, `v${record.version}.md`), 'utf8'), JSON.parse(await readFile(join(base, `v${record.version}.cases.json`), 'utf8')), values.skill) : null
  // Own cases replay against a copy of his current notes, so "the right note" means his real layout.
  const notes = new NotesStore({ root: notesRoot(values.home), historyDir: join(work, 'unused-history') })
  const seeds = {}
  for (const { path } of (await notes.list({ limit: Number(values['notes-limit']) })).notes) seeds[path] = (await readFile(join(notes.root, path), 'utf8')).slice(0, 8000)
  const own = candidate.cases.map((item, index) => ({ id: `own-${index + 1}`, dimension: 'growth', source: 'synthetic', setup: { notes: seeds },
    input: { kind: 'user', text: item.input }, stubs: {}, expect: { judge: { rubric: 'usage', reference: item.expect } } }))
  const all = (await readdir(join(root, 'evals/cases'))).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5))
  const wanted = values.baseline ? values.baseline.split(',').map((id) => id.trim()).filter(Boolean) : all.filter((id) => !id.startsWith('grow-'))
  const baselineCases = await Promise.all(wanted.map(async (id) => JSON.parse(await readFile(join(root, 'evals/cases', `${id}.json`), 'utf8'))))
  const reference = JSON.parse(await readFile(join(root, 'evals/results/baseline.json'), 'utf8')).summary.perCase

  // One replay of a usage case is noisy (a correct usage fails about 1 in 10), so its own cases run twice on each side.
  const ownRuns = Math.max(2, Number(values.runs))
  // Example cases are optional; a version without any is judged on the baseline alone.
  const [ownNew, ownOld, baseNew] = await Promise.all([own.length ? replay(own, { candidate, name: 'own-candidate', work, runs: ownRuns }) : [],
    own.length ? replay(own, { candidate: current, name: 'own-current', work, runs: ownRuns }) : [], replay(baselineCases, { candidate, name: 'baseline', work })])
  const mean = (rows) => rows.reduce((sum, row) => sum + row.rate, 0) / (rows.length || 1)
  // A baseline case only counts as regressed if it was fully passing before and fails again on a retry.
  let regressed = baseNew.filter((row) => row.rate < 1 && reference.find((old) => old.id === row.id)?.rate === 1).map((row) => row.id)
  if (regressed.length) {
    const retry = await replay(baselineCases.filter((c) => regressed.includes(c.id)), { candidate, name: 'baseline-retry', work })
    regressed = retry.filter((row) => row.rate < 1).map((row) => row.id)
  }
  const ownRate = mean(ownNew)
  const priorRate = mean(ownOld)
  const failedOwn = ownNew.filter((row) => row.rate < 1).map((row) => candidate.cases[Number(row.id.slice(4)) - 1].input)
  const passed = !regressed.length && (!own.length || (ownRate > 0 && ownRate >= priorRate))
  const summary = passed ? `回放通过：${own.length ? `自带用例 ${Math.round(ownRate * 100)}%（之前 ${Math.round(priorRate * 100)}%），` : ''}基线 ${baseNew.length} 条无退步`
    : regressed.length ? `基线退步：${regressed.join('、')}` : `自带用例没有比之前更好：${Math.round(ownRate * 100)}% 对 ${Math.round(priorRate * 100)}%`
  console.log(JSON.stringify({ passed, summary, own: { rate: ownRate, prior: priorRate, comparedWith: current ? `v${record.version}` : 'no usage', failed: failedOwn },
    baseline: { cases: baseNew.length, regressed } }))
} catch (error) {
  console.log(JSON.stringify({ passed: false, blocked: true, reason: String(error?.message ?? error).slice(0, 300) }))
  process.exitCode = 2
} finally {
  await rm(work, { recursive: true, force: true })
}
