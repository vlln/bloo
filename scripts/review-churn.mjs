#!/usr/bin/env node
/**
 * 进化慢环 · 返工热点扫描器（npm run review:churn）：
 * 只读扫描最近 N 个 commit，自动打捞：
 *   1. revert / 撤回类提交
 *   2. 短期内被多次 fix: 反复修补的文件（返工热点）
 *   3. 跨多日重复修改的高频热点文件
 *
 * 用途：在每个 Milestone 收尾或积累 20~30 个提交后运行一次，为 LESSONS.md 提供客观事实，
 * 识别值得「三振晋升」为静态守卫/契约测试的重复坑，以及可以消融的旧规则。
 */
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    limit: { type: 'string', default: '40' },
    min: { type: 'string', default: '2' },
  },
})

const limit = Math.max(1, Number(values.limit) || 40)
const minFixes = Math.max(2, Number(values.min) || 2)

const raw = execFileSync(
  'git',
  ['log', `-n`, `${limit}`, '--date=short', '--pretty=format:===%h|%ad|%s', '--name-only'],
  { encoding: 'utf8' },
)

const commits = []
let current = null
for (const line of raw.split('\n')) {
  if (line.startsWith('===')) {
    const [hash, date, ...subjectParts] = line.slice(3).split('|')
    current = { hash, date, subject: subjectParts.join('|'), files: [] }
    commits.push(current)
  } else if (line.trim() && current) {
    current.files.push(line.trim())
  }
}

const reverts = commits.filter((c) => /\brevert\b|撤回|回退/i.test(c.subject))
const fixCommits = commits.filter((c) => /^fix(\([^)]*\))?:/i.test(c.subject))

const fileFixMap = new Map()
for (const c of fixCommits) {
  for (const f of c.files) {
    if (!fileFixMap.has(f)) fileFixMap.set(f, { count: 0, dates: new Set(), commits: [] })
    const entry = fileFixMap.get(f)
    entry.count += 1
    entry.dates.add(c.date)
    entry.commits.push(`${c.hash} (${c.date}) ${c.subject}`)
  }
}

const hotspots = [...fileFixMap.entries()]
  .filter(([, info]) => info.count >= minFixes)
  .sort((a, b) => b[1].count - a[1].count || b[1].dates.size - a[1].dates.size)

console.log(`\n== 返工热点复盘（最近 ${commits.length} 个 commit，其中 fix: ${fixCommits.length} 个）==\n`)

if (reverts.length > 0) {
  console.log(`【Revert / 回退提交 (${reverts.length})】`)
  for (const c of reverts) console.log(`  - ${c.hash} (${c.date}) ${c.subject}`)
  console.log('')
}

if (hotspots.length === 0) {
  console.log(`未发现被 fix: 修改 >= ${minFixes} 次的热点文件。`)
} else {
  console.log(`【反复 fix: 热点文件（>= ${minFixes} 次）】`)
  for (const [file, info] of hotspots.slice(0, 15)) {
    const multiDay = info.dates.size >= 3 ? ' ★ Seen >=3 days（候选三振晋升）' : ''
    console.log(`  - ${file} — ${info.count} 次 / ${info.dates.size} 天${multiDay}`)
    for (const item of info.commits.slice(0, 4)) {
      console.log(`      · ${item}`)
    }
  }
}
console.log('')
