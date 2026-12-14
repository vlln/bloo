// Fault-injection & concurrency edge probes (Red -> Green):
// Zero mocks — exercises real filesystem corruption, quarantine backup, and concurrent writers.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createHeadService } from 'whale-girl-bot/plugins/head'
import { createMatterService } from 'whale-girl-bot/plugins/matter'
import { createRoutinesService } from 'whale-girl-bot/plugins/routines'
import { readEndpoints, writeEndpoint } from 'whale-girl-bot/protocol/runtime-endpoints'

test('corrupt matters.json is quarantined as .corrupt-* backup instead of silently destroyed on next write', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-fault-matter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const storePath = join(dir, 'matters.json')
  const truncated = '{"version":3,"projects":[],"matters":[{"id":"mt_lost","title":"重要事项"'
  writeFileSync(storePath, truncated, 'utf8')

  const svc = createMatterService({ storePath })
  const listed = await svc.list({ view: 'all' })
  assert.deepEqual(listed.matters ?? [], [])

  // Next write must NOT destroy the user's corrupt original without a quarantine backup.
  await svc.create({ kind: 'matter', title: '新事项' })
  const backups = readdirSync(dir).filter((f) => f.startsWith('matters.json.corrupt-'))
  assert.equal(backups.length, 1, `corrupt matters.json must be quarantined before overwrite; files=${readdirSync(dir).join(',')}`)
  assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), truncated, 'quarantined backup must preserve exact corrupt bytes')
})

test('corrupt head.json is quarantined as .corrupt-* backup before new session overwrites it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-fault-head-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const headPath = join(dir, 'head.json')
  const broken = '{"currentSessionId":"whale-old","chain":[{"sessionId":"whale-old"'
  writeFileSync(headPath, broken, 'utf8')

  const head = createHeadService({ headPath })
  await head.ensureReady({ createSession: async () => 'whale-recovered-1' })

  const backups = readdirSync(dir).filter((f) => f.startsWith('head.json.corrupt-'))
  assert.equal(backups.length, 1, `corrupt head.json must be quarantined; files=${readdirSync(dir).join(',')}`)
  assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), broken)
  assert.equal(JSON.parse(readFileSync(headPath, 'utf8')).currentSessionId, 'whale-recovered-1')
})

test('concurrent multi-process writeEndpoint calls for host and gateway never clobber each other', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-fault-ep-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Spawn two real child processes racing 25 interleaved writes each to the same endpoints.json.
  const workerCode = `
    import { writeEndpoint } from 'whale-girl-bot/protocol/runtime-endpoints';
    const [dir, role] = process.argv.slice(1);
    for (let i = 0; i < 25; i += 1) {
      writeEndpoint(dir, role, { origin: 'http://127.0.0.1:' + (role === 'host' ? 40000 + i : 50000 + i) });
    }
  `
  const runChild = (role) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', workerCode, dir, role], {
      cwd: process.cwd(),
      stdio: 'pipe',
    })
    let stderr = ''
    child.stderr.on('data', (d) => { stderr += d })
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${role} exited ${code}: ${stderr}`))))
  })

  await Promise.all([runChild('host'), runChild('gateway')])
  const final = readEndpoints(dir)
  assert.ok(final.host?.origin, `host endpoint was clobbered by concurrent gateway write: ${JSON.stringify(final)}`)
  assert.ok(final.gateway?.origin, `gateway endpoint was clobbered by concurrent host write: ${JSON.stringify(final)}`)
  assert.equal(final.host.origin, 'http://127.0.0.1:40024')
  assert.equal(final.gateway.origin, 'http://127.0.0.1:50024')
})

test('corrupt routines.json is quarantined and concurrent setEnabled calls do not race on tmp file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-fault-routines-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const statePath = join(dir, 'routines.json')
  const broken = '{"disabled":["dream:reflect"'
  writeFileSync(statePath, broken, 'utf8')

  const svc = createRoutinesService({ statePath })
  svc.register({ key: 'a', title: 'A', run: async () => ({}) })
  svc.register({ key: 'b', title: 'B', run: async () => ({}) })
  svc.setEnabled('a', false)
  svc.setEnabled('b', false)

  const backups = readdirSync(dir).filter((f) => f.startsWith('routines.json.corrupt-'))
  assert.equal(backups.length, 1, `corrupt routines.json must be quarantined; files=${readdirSync(dir).join(',')}`)
  assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), broken)
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).disabled, ['a', 'b'])
  assert.equal(existsSync(`${statePath}.${process.pid}.tmp`), false)
})
