import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SkillStore, renderSkillsSection, validateSkillDraft, SKILL_LIMITS } from '../host/protocol/skills.mjs'
import { registerSkillTool } from '../host/plugins/skills/agent.mjs'
import { apply as applySkills, SKILLS_SECTION } from '../host/plugins/skills/index.mjs'

const cases = [1, 2, 3].map((n) => ({ input: `输入 ${n}`, expect: `期望 ${n}` }))
const draft = (extra = {}) => ({ id: 'idea-filing', name: '点子归档', when: '他随口说了个点子', how: 'note append 到项目笔记', writes: 'Projects/<项目>.md', cases, ...extra })

async function fixture(t, options) {
  const home = await mkdtemp(join(tmpdir(), 'whale-skills-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return { home, skills: new SkillStore(home, options) }
}

test('a usage outside the fixed structure is refused with the reason', () => {
  assert.throws(() => validateSkillDraft(draft({ id: 'Idea Filing' })), /Skill id/)
  assert.throws(() => validateSkillDraft(draft({ when: ' ' })), /requires when/)
  assert.throws(() => validateSkillDraft(draft({ writes: undefined })), /requires writes/)
  assert.throws(() => validateSkillDraft(draft({ cases: [...cases, { input: 'x' }] })), /example cases/)
  assert.throws(() => validateSkillDraft(draft({ cases: Array.from({ length: 11 }, () => cases[0]) })), /at most 10 example cases/)
  // Examples are optional: nothing replays them before a usage takes effect.
  assert.deepEqual(validateSkillDraft(draft({ cases: undefined })).cases, [])
  // A usage sits in her prompt and in a plain file, so it is held to the same no-secrets bar as a note.
  assert.throws(() => validateSkillDraft(draft({ how: '登录用 password: hunter2-very-long' })), /Likely credential/)
  assert.throws(() => validateSkillDraft(draft({ cases: [{ input: '用 sk-abcdefghijklmnop1234 调接口', expect: '调通' }] })), /Likely credential/)
  assert.throws(() => validateSkillDraft(draft({ trigger: 'bad id!' })), /trigger/)
  assert.equal(validateSkillDraft(draft()).domain, 'general')
})

async function until(read, timeout = 2000) {
  const end = Date.now() + timeout
  for (;;) {
    if (await read()) return
    if (Date.now() > end) throw new Error('timeout')
    await new Promise((done) => setTimeout(done, 5))
  }
}


test('a version she writes is in effect at once, with no replay to wait for; a bad one is one rollback away', async (t) => {
  const { home, skills } = await fixture(t)
  const file = join(home, 'skills/idea-filing/SKILL.md')
  const first = await skills.write(draft(), { source: 'session:room' })
  assert.deepEqual([first.version, first.status, first.draft, first.gate, first.versions, first.effective], [1, 'trial', undefined, undefined, [1], [1]])
  assert.deepEqual((await skills.loaded()).map(({ id, version }) => [id, version]), [['idea-filing', 1]])
  assert.match(await readFile(file, 'utf8'), /^---\nname: idea-filing\ndescription: .+\nwhenToUse: .+\n---\n\n# 点子归档\n/)

  // A second version replaces the first the moment it is written; the first stays on record to go back to.
  const second = await skills.write(draft({ how: '全都新建笔记', reason: '试试别的做法' }))
  assert.deepEqual([second.version, second.status, second.draft, second.gate, second.effective], [2, 'trial', undefined, undefined, [1, 2]])
  assert.match(await readFile(file, 'utf8'), /全都新建笔记/)
  const back = await skills.rollback('idea-filing', { reason: '新版记错地方', source: 'web:usages' })
  assert.deepEqual([back.version, back.status, back.versions], [1, 'trial', [1, 2]])
  assert.doesNotMatch(await readFile(file, 'utf8'), /全都新建笔记/)
  assert.match((await skills.read('idea-filing', 2)).text, /全都新建笔记/)

  // A usage with no examples takes effect just the same.
  const bare = await skills.write(draft({ id: 'no-examples', cases: [] }))
  assert.deepEqual([bare.version, bare.status], [1, 'trial'])
  assert.match(await readFile(join(home, 'skills/no-examples/SKILL.md'), 'utf8'), /## 怎么算对\n- （没有写示例）/)
  // A secret is refused before anything is stored.
  await assert.rejects(skills.write(draft({ id: 'leaky', how: 'token=abcdef123456 调接口' })), /Likely credential/)
  assert.equal(await skills.get('leaky'), null)

  const index = JSON.parse(await readFile(join(home, 'skills/index.json'), 'utf8'))
  assert.deepEqual(index.items[0].history.map(({ action }) => action), ['written', 'written', 'rolled-back'])
})

test('every write is a new version; rollback, disable and activate move the pointer, never the history', async (t) => {
  const { home, skills } = await fixture(t)
  await skills.write(draft(), { source: 'session:room' })
  const file = join(home, 'skills/idea-filing/SKILL.md')
  const second = await skills.write(draft({ how: '先 note list 再 append', reason: '他说别建新笔记' }))
  assert.deepEqual([second.version, second.versions], [2, [1, 2]])
  assert.match(await readFile(file, 'utf8'), /先 note list 再 append[\s\S]*- v2 \d{4}-\d\d-\d\d：他说别建新笔记/)
  assert.deepEqual(JSON.parse(await readFile(join(home, 'skills/idea-filing/cases.json'), 'utf8')), cases)

  const back = await skills.rollback('idea-filing', { reason: '新版记错地方' })
  assert.deepEqual([back.version, back.status, back.versions], [1, 'trial', [1, 2]])
  assert.doesNotMatch(await readFile(file, 'utf8'), /先 note list/)
  await assert.rejects(skills.rollback('idea-filing'), /No earlier version/)
  assert.equal((await skills.rollback('idea-filing', { version: 2 })).version, 2)
  assert.equal((await skills.read('idea-filing', 1)).text.includes('先 note list'), false)

  // A draft is the one thing that waits: until she asks for it, and then it is in effect at once.
  const third = await skills.write(draft({ how: '第三版' }), { draft: true })
  assert.deepEqual([third.version, third.draft, third.gate, third.versions], [2, 3, undefined, [1, 2, 3]])
  assert.doesNotMatch(await readFile(file, 'utf8'), /第三版/)
  await assert.rejects(skills.rollback('idea-filing', { version: 3 }), /No earlier version/)
  const asked = await skills.activate('idea-filing')
  assert.deepEqual([asked.version, asked.status, asked.draft, asked.gate], [3, 'trial', undefined, undefined])
  assert.match(await readFile(file, 'utf8'), /第三版/)

  // A new version never switches a disabled usage back on; that stays his call.
  assert.equal((await skills.disable('idea-filing', { reason: '先停' })).status, 'disabled')
  assert.deepEqual(await skills.loaded(), [])
  const whileOff = await skills.write(draft({ how: '第四版' }))
  assert.deepEqual([whileOff.version, whileOff.status], [4, 'disabled'])
  assert.deepEqual(await skills.loaded(), [])
  assert.equal((await skills.activate('idea-filing')).status, 'trial')
  await assert.rejects(skills.activate('idea-filing'), /already in effect/)
  await assert.rejects(skills.rollback('missing'), /Unknown skill/)
  const index = JSON.parse(await readFile(join(home, 'skills/index.json'), 'utf8'))
  assert.deepEqual(index.items[0].history.map(({ action }) => action),
    ['written', 'written', 'rolled-back', 'rolled-back', 'written', 'activated', 'disabled', 'written', 'activated'])
  // A developer's replay of a version is only recorded; it changes nothing that is in effect.
  const evaluated = await skills.recordEval('idea-filing', { passRate: 1, baseline: 0.9 })
  assert.deepEqual([evaluated.lastEval.passRate, evaluated.version, evaluated.status], [1, 4, 'trial'])
})

test('a trial nobody rolled back becomes active; drafts and disabled usages are not loaded', async (t) => {
  let now = new Date('2026-11-20T00:00:00Z')
  const { skills } = await fixture(t, { now: () => now })
  // Host seeds (eval fixtures) are written the same way; `gate: 'skip'` only marks who vouches for them.
  await skills.write(draft(), { gate: 'skip' })
  await skills.write(draft({ id: 'weekly-digest', name: '每周资讯', trigger: 'weekly-digest' }), { draft: true })
  assert.deepEqual((await skills.list()).map(({ id, status }) => [id, status]), [['idea-filing', 'trial'], ['weekly-digest', 'draft']])
  assert.deepEqual((await skills.loaded()).map(({ id }) => id), ['idea-filing'])
  now = new Date(now.getTime() + SKILL_LIMITS.trialMs)
  assert.equal((await skills.get('idea-filing')).status, 'active')
  const section = renderSkillsSection(await skills.loaded())
  assert.match(section, /<skill id="idea-filing" status="active" version="1">\n# 点子归档/)
  assert.doesNotMatch(section, /weekly-digest|^---$/m)
  assert.equal(renderSkillsSection([]), '')
})

test('a version an earlier release left waiting for its replay goes into effect when the host starts', async (t) => {
  const { home, skills } = await fixture(t)
  await skills.write(draft())
  await skills.write(draft({ id: 'weekly-digest', name: '每周资讯' }))
  await skills.write(draft({ id: 'off-usage', name: '停用的' }))
  await skills.disable('off-usage')
  // The records v12 to v16 wrote: a first version still a draft behind a pending gate, a second version
  // waiting behind one that is in effect, and a blocked one on a disabled usage.
  const path = join(home, 'skills/index.json')
  const index = JSON.parse(await readFile(path, 'utf8'))
  const held = (id, patch) => Object.assign(index.items.find((item) => item.id === id), patch)
  await skills.write(draft({ how: '第二版' }), { draft: true })
  await skills.write(draft({ id: 'off-usage', name: '停用的', how: '第二版' }), { draft: true })
  const now = JSON.parse(await readFile(path, 'utf8'))
  Object.assign(index, now)
  held('idea-filing', { gate: { version: 2, state: 'pending', requestedAt: '2026-11-22T00:00:00.000Z' } })
  held('weekly-digest', { status: 'draft', draft: 1, version: undefined, effective: [], gate: { version: 1, state: 'pending', requestedAt: '2026-11-22T00:00:00.000Z' } })
  held('off-usage', { gate: { version: 2, state: 'blocked', reason: 'no model key', requestedAt: '2026-11-22T00:00:00.000Z' } })
  await writeFile(path, JSON.stringify(index))

  const released = await new SkillStore(home).releaseHeld()
  assert.deepEqual(released.map(({ id, version, status, gate, draft: waiting }) => [id, version, status, gate, waiting]).sort(),
    [['idea-filing', 2, 'trial', undefined, undefined], ['off-usage', 2, 'disabled', undefined, undefined], ['weekly-digest', 1, 'trial', undefined, undefined]])
  assert.match(await readFile(join(home, 'skills/idea-filing/SKILL.md'), 'utf8'), /第二版/)
  assert.deepEqual((await skills.loaded()).map(({ id }) => id).sort(), ['idea-filing', 'weekly-digest'])
  // Nothing is left waiting, so a second start changes nothing.
  assert.deepEqual(await new SkillStore(home).releaseHeld(), [])
  assert.equal((await skills.rollback('idea-filing')).version, 1)
})

test('loader puts usages in effect into the main agent prompt only, and re-reads them every assembly', async (t) => {
  const { home, skills } = await fixture(t)
  const hooks = {}
  const ctx = { on: (name, fn) => { hooks[name] = fn }, provide: (name, value) => { ctx[name] = value } }
  const store = applySkills(ctx, { dataDir: home })
  const assemble = async (header) => {
    const assembly = { sections: [{ name: 'whale-girl:workspace', order: 100, text: 'workspace' }] }
    await hooks['system-prompt/assemble'](assembly, { agent: { session: { header } } }, async () => {})
    return assembly.sections.find(({ name }) => name === SKILLS_SECTION)?.text
  }
  assert.equal(ctx.whaleSkills, store)
  // Nothing in effect: no section at all, so her standing rules are not diluted.
  assert.equal(await assemble({ agentPreset: 'whale' }), undefined)
  await store.write(draft(), { draft: true })
  // A draft is not in her prompt; once she puts it into effect it is there on the next assembly, with nothing in between.
  assert.equal(await assemble({ agentPreset: 'whale' }), undefined)
  await store.activate('idea-filing')
  assert.match(await assemble({ agentPreset: 'whale' }), /他随口说了个点子/)
  assert.equal(await assemble({ agentPreset: 'whale', delegationDepth: 1 }), undefined)
  assert.equal(await assemble({ agentPreset: 'coder' }), undefined)
  await store.disable('idea-filing')
  assert.equal(await assemble({ agentPreset: 'whale' }), undefined)
  assert.ok(skills)
})

test('skill tool says a new version is in effect and that he must be told, and hands structure errors back to the model', async (t) => {
  const { skills } = await fixture(t)
  let tool
  registerSkillTool({ tools: { register(definition) { tool = definition; return () => {} } } }, skills)
  assert.doesNotMatch(JSON.stringify(tool), /回放/)
  assert.match(tool.description, /马上生效/)
  const bad = await tool.execute({ action: 'write', ...draft({ when: '' }) }, {})
  assert.deepEqual([bad.ok, /requires when/.test(bad.error)], [false, true])
  const leaky = await tool.execute({ action: 'write', ...draft({ how: 'api_key=abcdef123456' }) }, {})
  assert.deepEqual([leaky.ok, /Likely credential/.test(leaky.error)], [false, true])
  const ok = await tool.execute({ action: 'write', ...draft({ cases: [] }) }, {})
  assert.deepEqual([ok.ok, ok.inEffect, ok.skill.status, ok.skill.version, ok.skill.gate], [true, true, 'trial', 1, undefined])
  assert.match(ok.next, /第 1 版已经生效。在这次回复里告诉他.*一键撤回或停用/)
  const kept = await tool.execute({ action: 'write', ...draft({ how: '第二版' }), draft: true }, {})
  assert.deepEqual([kept.inEffect, kept.skill.version, kept.skill.draft], [false, 1, 2])
  assert.match(kept.next, /只存了草案/)
  const on = await tool.execute({ action: 'activate', id: 'idea-filing' }, {})
  assert.deepEqual([on.inEffect, on.skill.version], [true, 2])
  assert.equal((await tool.execute({ action: 'rollback', id: 'idea-filing' }, {})).skill.version, 1)
  assert.equal((await tool.execute({ action: 'list' }, {})).skills.length, 1)
  assert.match((await tool.execute({ action: 'read', id: 'idea-filing' }, {})).skill.text, /## 怎么算对/)
})
