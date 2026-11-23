import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'

export const MAX_EVIDENCE_BYTES = 128 * 1024
export const MAX_EVIDENCE_REFS = 8

export function artifactDigest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function artifactEvidenceKind(path) {
  if (/\.(?:patch|diff)$/i.test(path)) return 'patch'
  if (/\.tap$/i.test(path)) return 'test'
}

function numstat(bytes) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-C', '/', '--no-pager', 'apply', '--numstat', '-z', '-'], {
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' },
      encoding: 'latin1', maxBuffer: 2 * MAX_EVIDENCE_BYTES, timeout: 2_000,
    }, (error, stdout) => error ? reject(error) : resolve(stdout))
    child.stdin.on('error', () => {})
    child.stdin.end(bytes)
  })
}

export async function measureArtifact(kind, bytes) {
  if (!bytes.length || bytes.length > MAX_EVIDENCE_BYTES) throw new Error('Invalid evidence size')
  if (kind === 'patch') {
    const entries = (await numstat(bytes)).split('\0')
    if (entries.pop() !== '' || !entries.length) throw new Error('Missing patch entries')
    const paths = new Set()
    let added = 0
    let removed = 0
    for (const entry of entries) {
      const columns = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry)
      if (!columns || (columns[1] === '-') !== (columns[2] === '-')) throw new Error('Invalid patch entry')
      paths.add(columns[3])
      if (columns[1] !== '-') {
        added += Number(columns[1])
        removed += Number(columns[2])
      }
    }
    return { kind, files: paths.size, added, removed }
  }
  if (kind !== 'test') throw new Error('Unsupported evidence')
  return { kind, ...readTap(bytes) }
}

export function tapFailureNames(bytes) {
  const failed = []
  readTap(bytes, (parts) => failed.push(parts.join(' › ')))
  return failed
}

function readTap(bytes, onFailure) {
  if (!bytes.length || bytes.length > MAX_EVIDENCE_BYTES) throw new Error('Invalid evidence size')
  const [header, ...lines] = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split(/\r?\n/)
  if (header !== 'TAP version 13') throw new Error('Expected TAP 13')
  if (lines.some((line) => /^\s*bail out!/i.test(line))) throw new Error('Incomplete TAP run')
  return tapResults(lines, [], onFailure)
}

function tapResults(lines, scope, onFailure) {
  if (scope.length > 32) throw new Error('TAP nesting too deep')
  let plan
  let total = 0
  let children
  const stats = { passed: 0, failed: 0, skipped: 0 }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('# Subtest:') && lines[i + 1]?.startsWith('    ')) {
      if (children) throw new Error('TAP subtest is missing its result')
      const start = i + 1
      while (lines[i + 1]?.startsWith('    ')) i++
      const failures = []
      const parent = [...scope, line.slice('# Subtest:'.length).trim()]
      children = { failures, stats: tapResults(lines.slice(start, i + 1).map((child) => child.slice(4)), parent,
        onFailure && ((name) => failures.push(name))) }
      continue
    }
    if (line === '' || /^[ \t#]/.test(line)) continue
    const planLine = /^1\.\.(0|[1-9]\d*)(?:[ \t]+#.*)?$/.exec(line)
    if (planLine && plan === undefined) {
      plan = Number(planLine[1])
      continue
    }
    const result = /^(ok|not ok) ([1-9]\d*)(?:[ \t]+(.*))?$/.exec(line)
    if (!result || Number(result[2]) !== ++total) throw new Error('Invalid TAP result')
    if (/(?:^|[ \t])#[ \t]*(?:skip|todo)(?:[ \t]|$)/i.test(result[3] ?? '')) stats.skipped++
    else if (children && Object.values(children.stats).some(Boolean)) {
      for (const key of Object.keys(stats)) stats[key] += children.stats[key]
      for (const name of children.failures) onFailure?.(name)
      if (result[1] === 'not ok' && !children.stats.failed) {
        stats.failed++
        if (result[3]) onFailure?.([...scope, result[3]])
      }
    }
    else if (result[1] === 'ok') stats.passed++
    else {
      stats.failed++
      if (result[3]) onFailure?.([...scope, result[3]])
    }
    children = undefined
  }
  if (total !== plan || children) throw new Error('Incomplete TAP plan')
  return stats
}
