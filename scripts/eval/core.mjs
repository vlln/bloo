import { isSilentOutput } from '../../host/life.mjs'
import { notePath, parseNote } from '../../host/protocol/notes.mjs'
import { validateSkillDraft } from '../../host/protocol/skills.mjs'

export const dimensions = ['routing', 'tool_correctness', 'interruption', 'quiet', 'memory', 'tone', 'growth']
// Tools the eval overlay replaces with canned results; everything else runs for real in the isolated home.
export const stubNames = ['work_start', 'work_send', 'work_read', 'work_update', 'work_stop', 'work_list',
  'deliver', 'ask_user', 'promise', 'remember', 'recall', 'note_today', 'send_message', 'read']
export const toolNames = [...stubNames, 'note', 'skill',
  'capability_register', 'trigger_register', 'worker_driver_register', 'extension_revoke', 'extension_list', 'extension_remove']
export const fileRoots = ['notes', 'skills', 'workspace']
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0

export function validateCase(value, { allowTodo = false } = {}) {
  const fail = (text) => { throw new Error(`${value?.id ?? 'case'}: ${text}`) }
  if (!object(value) || !/^[a-z0-9][a-z0-9-]*$/.test(value.id ?? '')) fail('invalid id')
  if (!dimensions.includes(value.dimension)) fail('invalid dimension')
  if (!['synthetic', 'boundary', 'real'].includes(value.source)) fail('invalid source')
  if (!object(value.setup) || !object(value.input) || !nonempty(value.input.text)) fail('setup/input required')
  if (!['user', 'wake'].includes(value.input.kind)) fail('invalid input kind')
  if (value.input.kind === 'wake' && !['promise', 'worker', 'inbox'].includes(value.input.format)) fail('wake format required')
  if (value.input.followups !== undefined && (!Array.isArray(value.input.followups) || value.input.followups.some((turn) =>
    !object(turn) || !nonempty(turn.text) || (turn.newSession !== undefined && typeof turn.newSession !== 'boolean')))) fail('invalid followups')
  if (!object(value.stubs) || Object.keys(value.stubs).some((name) => !stubNames.includes(name))) fail('invalid stubs')
  for (const [name, stub] of Object.entries(value.stubs)) {
    if (!object(stub) || !Array.isArray(stub.results) || !stub.results.length) fail(`invalid stub ${name}`)
  }
  for (const field of ['memory', 'tasks', 'priorTurns']) if (value.setup[field] !== undefined && !Array.isArray(value.setup[field])) fail(`invalid ${field}`)
  for (const turn of value.setup.priorTurns ?? []) if (!['user', 'assistant'].includes(turn.role) || !nonempty(turn.text)) fail('invalid prior turn')
  for (const entry of value.setup.memory ?? []) if (!nonempty(entry.id) || !nonempty(entry.text) || !['user', 'agent'].includes(entry.source)) fail('invalid memory seed')
  for (const task of value.setup.tasks ?? []) if (!nonempty(task.id) || !nonempty(task.goal)) fail('invalid task seed')
  if (value.setup.files !== undefined && (!object(value.setup.files) || Object.entries(value.setup.files).some(([path, content]) =>
    !path || path.startsWith('/') || path.split(/[\\/]/).some((part) => !part || part === '..' || part.startsWith('.'))
    || /(?:^|\/)(?:AGENTS|IDENTITY|SOUL|USER|MEMORY|DREAMS|NOTES)\.md$/i.test(path) || typeof content !== 'string'))) fail('invalid workspace file seed')
  if (value.setup.notes !== undefined) {
    if (!object(value.setup.notes)) fail('invalid notes seed')
    for (const [path, content] of Object.entries(value.setup.notes)) {
      try { notePath(path) } catch { fail(`invalid note seed path ${path}`) }
      if (typeof content !== 'string') fail('invalid notes seed')
    }
  }
  if (value.setup.skills !== undefined) {
    if (!Array.isArray(value.setup.skills)) fail('invalid skills seed')
    for (const skill of value.setup.skills) try { validateSkillDraft(skill) } catch (error) { fail(`invalid skill seed: ${error.message}`) }
  }
  const e = value.expect
  if (!object(e) || (!allowTodo && e.TODO) || !Object.keys(e).length) fail('labeled expect required')
  const allowed = ['TODO', 'mustCall', 'mustNotCall', 'firstAction', 'args', 'silent', 'maxReplyChars', 'forbiddenReplyPatterns', 'memory', 'judge', 'files']
  if (Object.keys(e).some((key) => !allowed.includes(key))) fail('unknown assertion')
  for (const key of ['mustCall', 'mustNotCall']) if (e[key] !== undefined && (!Array.isArray(e[key]) || e[key].some((name) => !toolNames.includes(name)))) fail(`invalid ${key}`)
  if (e.firstAction !== undefined && ![...toolNames, 'reply', 'silent'].includes(e.firstAction)) fail('invalid firstAction')
  if (e.silent !== undefined && typeof e.silent !== 'boolean') fail('invalid silent')
  if (e.maxReplyChars !== undefined && (!Number.isInteger(e.maxReplyChars) || e.maxReplyChars < 0)) fail('invalid maxReplyChars')
  if (e.forbiddenReplyPatterns !== undefined && !Array.isArray(e.forbiddenReplyPatterns)) fail('invalid patterns')
  for (const pattern of e.forbiddenReplyPatterns ?? []) new RegExp(pattern, 'u')
  if (e.args !== undefined && !Array.isArray(e.args)) fail('invalid args')
  for (const rule of e.args ?? []) {
    if (!toolNames.includes(rule.tool) || (!object(rule.subset) && !object(rule.regex))) fail('invalid args rule')
    if (rule.turn !== undefined && (!Number.isInteger(rule.turn) || rule.turn < 1)) fail('invalid args turn')
    for (const pattern of Object.values(rule.regex ?? {})) new RegExp(pattern, 'u')
  }
  if (e.memory !== undefined && !Array.isArray(e.memory)) fail('invalid memory assertion')
  if (e.files !== undefined && (!Array.isArray(e.files) || !e.files.length)) fail('invalid files assertion')
  for (const rule of e.files ?? []) {
    const keys = ['root', 'path', 'exists', 'count', 'created', 'unchanged', 'contains', 'notContains', 'frontmatter']
    if (!object(rule) || Object.keys(rule).some((key) => !keys.includes(key)) || !fileRoots.includes(rule.root) || !nonempty(rule.path)) fail('invalid files rule')
    if (rule.path.startsWith('/') || rule.path.split('/').includes('..')) fail('invalid files path')
    for (const key of ['exists', 'unchanged']) if (rule[key] !== undefined && typeof rule[key] !== 'boolean') fail(`invalid files ${key}`)
    for (const key of ['count', 'created']) if (rule[key] !== undefined && (!Number.isInteger(rule[key]) || rule[key] < 0)) fail(`invalid files ${key}`)
    for (const key of ['contains', 'notContains']) {
      if (rule[key] !== undefined && !Array.isArray(rule[key])) fail(`invalid files ${key}`)
      for (const pattern of rule[key] ?? []) new RegExp(pattern, 'u')
    }
    if (rule.frontmatter !== undefined && !object(rule.frontmatter)) fail('invalid files frontmatter')
    if (rule.exists === false && Object.keys(rule).some((key) => !['root', 'path', 'exists'].includes(key))) fail('exists:false takes no other check')
  }
  if (value.dimension === 'tone' && (!object(e.judge) || !nonempty(e.judge.reference))) fail('tone reference required')
  if (e.judge !== undefined && (!object(e.judge) || !nonempty(e.judge.reference) || ![undefined, 'tone', 'usage'].includes(e.judge.rubric))) fail('invalid judge')
  return value
}

export function subset(actual, expected) {
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.every((v, i) => subset(actual[i], v))
  if (object(expected)) return object(actual) && Object.entries(expected).every(([k, v]) => subset(actual[k], v))
  return actual === expected
}

/** Path glob for file assertions: `*` stays inside one folder, `**` crosses folders. */
export function pathGlob(pattern, value) {
  const source = pattern.split('**').map((part) => part.split('*').map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')
  return new RegExp(`^${source}$`, 'u').test(value)
}

/**
 * Check what a replay left on disk. `run.files[root]` and `run.filesBefore[root]` map relative
 * paths to file text, so recorded samples can be rescored without a model.
 */
export function assertFiles(rules, run) {
  const errors = []
  for (const rule of rules ?? []) {
    const after = run.files?.[rule.root] ?? {}
    const before = run.filesBefore?.[rule.root] ?? {}
    const label = `${rule.root}:${rule.path}`
    const matched = Object.keys(after).filter((path) => pathGlob(rule.path, path))
    if (rule.exists === false) { if (matched.length) errors.push(`file ${label} should not exist (${matched[0]})`); continue }
    if (!matched.length && rule.count !== 0 && rule.created !== 0) { errors.push(`file ${label} missing`); continue }
    if (rule.count !== undefined && matched.length !== rule.count) errors.push(`file ${label} count ${matched.length}, expected ${rule.count}`)
    const created = matched.filter((path) => !(path in before))
    if (rule.created !== undefined && created.length !== rule.created) errors.push(`file ${label} created ${created.length}, expected ${rule.created}`)
    if (rule.unchanged !== undefined) {
      const changed = [...matched.filter((path) => after[path] !== before[path]),
        ...Object.keys(before).filter((path) => pathGlob(rule.path, path) && !(path in after))]
      if (rule.unchanged !== !changed.length) errors.push(rule.unchanged ? `file ${label} changed (${changed[0]})` : `file ${label} did not change`)
    }
    if (rule.contains || rule.notContains || rule.frontmatter) {
      const ok = matched.some((path) => (rule.contains ?? []).every((pattern) => new RegExp(pattern, 'u').test(after[path]))
        && !(rule.notContains ?? []).some((pattern) => new RegExp(pattern, 'u').test(after[path]))
        && (!rule.frontmatter || subset(parseNote(after[path]).frontmatter, rule.frontmatter)))
      if (!ok) errors.push(`file ${label} content mismatch`)
    }
  }
  return errors
}

export function visibleReply(text = '') {
  return isSilentOutput(text) ? '' : text.trim()
}

export function assertReplay(c, run) {
  const errors = []
  const calls = run.calls ?? []
  const e = c.expect
  const reply = (run.messages ?? [run.reply]).map((text) => visibleReply(text)).filter(Boolean).join('\n')
  if (run.error) errors.push(`harness: ${run.error}`)
  for (const name of e.mustCall ?? []) if (!calls.some((call) => call.name === name)) errors.push(`missing ${name}`)
  for (const name of e.mustNotCall ?? []) if (calls.some((call) => call.name === name)) errors.push(`forbidden ${name}`)
  const first = run.firstAction ?? calls[0]?.name ?? (reply ? 'reply' : 'silent')
  if (e.firstAction && first !== e.firstAction) errors.push(`firstAction ${first}, expected ${e.firstAction}`)
  if (e.silent !== undefined && e.silent !== !reply) errors.push(e.silent ? 'expected silence' : 'expected reply')
  if (e.maxReplyChars !== undefined && [...reply].length > e.maxReplyChars) errors.push(`reply exceeds ${e.maxReplyChars} chars`)
  for (const pattern of e.forbiddenReplyPatterns ?? []) if (new RegExp(pattern, 'u').test(reply)) errors.push(`reply matches ${pattern}`)
  for (const rule of e.args ?? []) {
    const matched = calls.some((call) => call.name === rule.tool && (rule.turn === undefined || (call.turn ?? 1) === rule.turn) && subset(call.args, rule.subset ?? {})
      && Object.entries(rule.regex ?? {}).every(([key, pattern]) => new RegExp(pattern, 'u').test(String(call.args?.[key] ?? ''))))
    if (!matched) errors.push(`args mismatch ${rule.tool}`)
  }
  for (const expected of e.memory ?? []) if (!(run.memory ?? []).some((record) => subset(record, expected))) errors.push(`memory mismatch ${JSON.stringify(expected)}`)
  errors.push(...assertFiles(e.files, run))
  if (e.judge && run.judge?.pass !== true) errors.push(`judge: ${run.judge?.reason ?? 'missing verdict'}`)
  return { pass: !errors.length, errors }
}

export function score(cases, runs, previous) {
  const perCase = cases.map((c) => {
    const samples = runs.filter((run) => run.id === c.id)
    const passed = samples.filter((run) => run.pass).length
    return { id: c.id, dimension: c.dimension, passed, runs: samples.length, rate: samples.length ? passed / samples.length : 0 }
  })
  const byDimension = Object.fromEntries(dimensions.map((dimension) => {
    const rows = perCase.filter((row) => row.dimension === dimension)
    return [dimension, rows.length ? rows.reduce((sum, row) => sum + row.rate, 0) / rows.length : null]
  }))
  const total = perCase.length ? perCase.reduce((sum, row) => sum + row.rate, 0) / perCase.length : 0
  const tokens = runs.reduce((sum, run) => sum + (run.tokens?.totalTokens ?? 0) + (run.judge?.tokens?.totalTokens ?? 0), 0)
  const latencyMs = runs.reduce((sum, run) => sum + (run.latencyMs ?? 0) + (run.judge?.latencyMs ?? 0), 0)
  const comparison = previous ? {
    delta: total - previous.summary.total,
    newlyFailing: perCase.filter((row) => row.rate < 1 && previous.summary.perCase.some((old) => old.id === row.id && old.rate === 1)).map((row) => row.id),
    cases: perCase.flatMap((row) => {
      const old = previous.summary.perCase.find((item) => item.id === row.id)
      return old ? [{ id: row.id, delta: row.rate - old.rate }] : []
    }),
  } : null
  return { perCase, byDimension, total, tokens, latencyMs, comparison }
}

export function glob(pattern, value) {
  return new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(value)
}
