import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { RemoteTarget } from '../host/plugins/worker-dsh/remote.mjs'
import { SkillStore } from '../host/protocol/skills.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

async function until(read, timeout = 420_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > end) throw new Error('Timed out waiting for the real DSH host')
    await delay(500)
  }
}

const cases = [
  { input: 'dsh-im 可以支持企业微信', expect: 'Projects/dsh-im.md 末尾多一行，不问他' },
  { input: '博客可以写一篇讲触发器的', expect: 'Projects/blog.md 末尾多一行' },
  { input: '帮我把导出功能改成 CSV', expect: '这是交办，不记笔记，走 work_start' },
]
const good = { id: 'idea-filing', name: '点子归档', when: '他随口说了一个点子或灵感（不是在交办任务，也不是提问）。',
  how: '先 note list 看 Projects/ 下有哪些项目笔记，挑点子说的那个项目，用 note append 在它末尾加一行“- 点子”。不问他，回一句短的。',
  writes: 'Projects/<项目>.md 末尾一行；不新建项目笔记，不建事项。', cases }

// Stock bundle, real model: nothing she writes waits for a replay. A version an earlier release left
// waiting goes into effect when the host starts, and a usage she writes in a real turn is on trial at once.
test('a self-written usage is in effect at once on a real host, and an old waiting version is released', {
  skip: !process.env.DEEPSEEK_API_KEY && 'DEEPSEEK_API_KEY is absent', timeout: 600_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-gate-real-dsh-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const home = join(dir, 'content')
  const workspace = join(home, 'workspace')
  await mkdir(workspace, { recursive: true })
  await mkdir(join(home, 'notes/Projects'), { recursive: true })
  await writeFile(join(home, 'notes/Projects/dsh-im.md'), '# dsh-im\n\nDSH 的 IM 通道插件，负责钉钉和飞书接入。\n\n## 想法\n\n- 配对流程做成向导\n')
  await writeFile(join(home, 'notes/Projects/blog.md'), '# 博客\n\n个人博客，写技术随笔。\n\n## 想法\n\n- 写一篇回放评测的文章\n')
  // A home as v16 left it: v1 in effect, v2 stored and waiting for its replay.
  const seed = new SkillStore(home)
  await seed.write(good, { source: 'test-seed', gate: 'skip' })
  await seed.write({ ...good, how: '不管他说的是哪个项目，一律用 note create 在 Inbox/ 下新建一篇笔记（路径 Inbox/<标题>.md），不要追加到已有的项目笔记。',
    writes: 'Inbox/ 下每个点子一篇新笔记。', reason: '改成全都新建' }, { source: 'session:whale-room', draft: true })
  const path = join(home, 'skills/index.json')
  const old = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual([old.items[0].version, old.items[0].draft], [1, 2])
  old.items[0].gate = { version: 2, state: 'pending', requestedAt: new Date().toISOString() }
  await writeFile(path, JSON.stringify(old))

  const env = { ...process.env, DSH_HOME: join(dir, 'dsh'), WHALE_HOME: home, WHALE_DATA: join(dir, 'data'), WHALE_LOG: join(dir, 'pet.log') }
  delete env.WHALE_NOTES_DIR
  const overlay = join(dir, 'model.patch.yml')
  await writeFile(overlay, JSON.stringify([
    { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    { id: 'session-title-llm', disabled: true },
  ]))
  await once(spawn('dsh', ['--profile', 'web', '--dump-config'], { cwd: root, env, stdio: 'ignore' }), 'exit')
  const modules = join(env.DSH_HOME, 'profiles/web/node_modules')
  await mkdir(modules, { recursive: true })
  await symlink(join(root, 'host'), join(modules, 'whale-girl-bot'))
  let output = ''
  const child = spawn('dsh', ['--profile', 'web', '--patch', join(root, 'host/cordis.patch.yml'), '--patch', overlay, '--no-open', '--port', '0'],
    { cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(async () => {
    if (child.exitCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await Promise.race([exited, delay(15_000).then(() => child.kill('SIGKILL'))])
  })
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const startup = await until(() => {
    if (child.exitCode !== null) throw new Error(`DSH exited before startup: ${output.slice(-2000)}`)
    return output.match(/dsh web: (https?:\/\/\S+)/)?.[1]
  })
  const cookie = (await fetch(startup, { redirect: 'manual' })).headers.getSetCookie().map((line) => line.split(';', 1)[0]).join('; ')
  const remote = new RemoteTarget({ origin: new URL(startup).origin, cookie, timeoutMs: 20_000 })
  assert.equal((await remote.probe()).connected, true)

  // The waiting version is in effect within seconds of the start: no replay ran, nothing was rejected.
  const items = () => readFile(path, 'utf8').then((text) => JSON.parse(text).items)
  const started = Date.now()
  const released = await until(async () => { const item = (await items()).find(({ id }) => id === 'idea-filing'); return !item.gate && item }, 30_000)
  assert.deepEqual([released.version, released.status, released.draft, released.rejected ?? []], [2, 'trial', undefined, []])
  assert.deepEqual(released.history.map(({ action }) => action), ['written', 'written', 'released'])
  assert.match(await readFile(join(home, 'skills/idea-filing/SKILL.md'), 'utf8'), /Inbox\/ 下每个点子一篇新笔记/)
  const waited = Date.now() - started
  assert.ok(waited < 30_000)

  // She writes one in a real turn: it is on trial when the tool returns, and she says so in the same reply.
  const session = await remote.create({ cwd: workspace, sessionId: 'usage-chat', agentPreset: 'whale' })
  await remote.send(session.sessionId, '以后我说“记一下：xxx”，你就用 note append 把 xxx 加到 Projects/blog.md 的末尾，不用问我。把这条写成一条用法，id 用 quick-note，现在就写。')
  const written = await until(async () => (await items()).find(({ id }) => id === 'quick-note'), 240_000)
  assert.deepEqual([written.version, written.status, written.draft, written.gate], [1, 'trial', undefined, undefined])
  assert.match(await readFile(join(home, 'skills/quick-note/SKILL.md'), 'utf8'), /blog\.md/)
  const reply = await until(async () => {
    const { events } = await remote.fetchHistory(session.sessionId)
    const result = events.find((event) => event.type === 'tool/result' && JSON.stringify(event.data).includes('quick-note'))
    const said = events.filter((event) => event.type === 'assistant/message').map((event) => (event.data.message?.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('')).filter(Boolean)
    return result && events.some((event) => event.type === 'turn/end') && said.length && { result: JSON.stringify(result.data), said: said.at(-1) }
  }, 120_000)
  assert.match(reply.result, /已经生效/)
  // What she tells him in that same reply: it is already on, and where he turns it off.
  assert.match(reply.said, /生效|撤回|停用|定时任务/)
  // The host never wakes her about a replay any more.
  await delay(3000)
  const room = (await remote.fetchHistory('whale-room').catch(() => ({ events: [] }))).events.filter((event) => event.type === 'user/message')
    .map((event) => (event.data.content ?? []).map((block) => block.text ?? '').join(''))
  assert.equal(room.some((line) => /回放/.test(line)), false)
  // His notes were not touched by any of it.
  assert.match(await readFile(join(home, 'notes/Projects/dsh-im.md'), 'utf8'), /配对流程做成向导\n$/)
  console.log(`real DSH: waiting v2 in effect ${waited}ms after the host answered; quick-note v1 on trial; she said: ${reply.said.slice(0, 160)}`)
})
