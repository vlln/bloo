import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { RemoteTarget } from '../host/plugins/worker-dsh/remote.mjs'

const home = process.env.WGB_DSH_TEST_HOME
const log = process.env.WGB_DSH_TEST_LOG
const names = ['work_start', 'work_send', 'work_read', 'work_update', 'work_stop', 'work_list', 'work_adopt', 'deliver',
  'ask_user', 'promise', 'remember', 'recall', 'note_today', 'read', 'send_message',
  'capability_register', 'trigger_register', 'worker_driver_register', 'extension_revoke', 'extension_list', 'extension_remove',
  'note', 'skill', 'housekeeping'].sort()

async function until(read, choose, timeout = 45000) {
  const expires = Date.now() + timeout
  for (;;) {
    const value = choose(await read())
    if (value) return value
    assert.ok(Date.now() < expires, 'timed out waiting for the expected DSH event')
    await delay(300)
  }
}

test('real DSH provider sees exactly 24 tools; host rejection and approval settle without a second tool call', {
  skip: !home || !log, timeout: 140000,
}, async () => {
  const raw = await readFile(log, 'utf8')
  const startup = raw.match(/dsh web: (https?:\/\/\S+)/)?.[1]
  assert.ok(startup, 'missing startup URL in isolated DSH log')
  const { secret } = JSON.parse(await until(
    () => readFile(join(home, 'ui.json'), 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error
    }), (value) => value, 15000,
  ))
  const origin = new URL(startup).origin
  const initial = await fetch(startup, { redirect: 'manual' })
  const cookie = initial.headers.getSetCookie().map((line) => line.split(';', 1)[0]).join('; ')
  assert.ok(cookie, 'isolated DSH did not issue an auth cookie')
  const remote = new RemoteTarget({ origin, cookie, timeoutMs: 10000 })
  const status = await remote.probe()
  assert.equal(status.connected, true, status.error)
  const host = async (path, input) => {
    const response = await fetch(new URL(`/whale/work/${path}`, origin), {
      method: input === undefined ? 'GET' : 'POST',
      headers: { cookie, 'x-whale-secret': secret, 'content-type': 'application/json' },
      ...(input !== undefined && { body: JSON.stringify(input) }),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const marker = randomUUID()
  const session = await remote.create({ cwd: join(home, 'workspace'), sessionId: `main-tools-${marker}`, agentPreset: 'whale' })
  const sessionId = session.sessionId
  const history = () => remote.fetchHistory(sessionId)
  const invoke = async (decision) => {
    const title = `Temporary confirmation smoke test ${decision} ${marker}`
    const { entry } = await host('memory', { op: 'create', name: title, description: title })
    const args = { action: 'revoke', id: entry.id, source: 'user requested smoke test' }
    await remote.send(sessionId, `You are verifying the host confirmation gate. Call remember exactly once with these exact arguments: ${JSON.stringify(args)}. After it returns, do not call any other tool and say that you are waiting for the confirmation. On a confirmation result, do not retry the tool.`)
    const card = await until(() => host('confirmations'), ({ cards }) => cards.find(({ detail }) => JSON.parse(detail).id === entry.id))
    const result = await until(history, ({ events }) => events.find((event) => event.type === 'tool/result'
      && JSON.stringify(event.data).includes(card.cardId) && JSON.stringify(event.data).includes('needs_confirmation')))
    assert.ok(result)
    assert.equal((await host('memory')).entries.find(({ id }) => id === entry.id).status, 'active')
    await host('confirmations', { cardId: card.cardId, approve: decision })
    const expected = decision ? 'executed' : 'rejected'
    await until(history, ({ events }) => events.find((event) => event.type === 'user/message'
      && event.data?.source?.kind === 'whale-confirmation'
      && JSON.stringify(event.data).includes(card.cardId) && JSON.stringify(event.data).includes(expected)))
    assert.equal((await host('memory')).entries.find(({ id }) => id === entry.id).status, decision ? 'revoked' : 'active')
    const { events } = await history()
    const calls = events.filter((event) => event.type === 'tool/call' && event.data?.name === 'remember'
      && JSON.parse(event.data.arguments).id === entry.id)
    assert.equal(calls.length, 1)
    const header = events.find((event) => event.type === 'request/header')
    assert.equal(header?.data.header.config.provider, 'deepseek-official')
    assert.deepEqual(header.data.header.tools.map(({ name }) => name).sort(), names)
  }
  await invoke(false)
  await invoke(true)
})
