import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TaskStore } from '../host/plugins/task/index.mjs'
import { deliveryParts, plainSentence, resultView, shortPaths } from '../host/plugins/task/finished.mjs'
import { createTaskRecord, updateTaskRecord } from '../host/protocol/task.mjs'

test('paths are cut down to the file they end in and prose with slashes is left alone', () => {
  assert.equal(shortPaths('看 /home/ubuntu/a/b.md 和 ~/x/y/ 的结果'), '看 b.md 和 y 的结果')
  assert.equal(shortPaths('写到 [blog.md](/home/ubuntu/notes/Projects/blog.md) 了'), '写到 blog.md 了')
  assert.equal(shortPaths('![](/tmp/shots/home.png) 和 file:///tmp/q/z.png'), 'home.png 和 z.png')
  assert.equal(shortPaths('C:\\Users\\sam\\notes\\a.txt 存好了'), 'a.txt 存好了')
  // Text that follows a path without a space stays where it was.
  assert.equal(shortPaths('放在/home/ubuntu/notes下面'), '放在notes下面')
  for (const prose of ['12 通过/0 失败', '和/或', 'A/B 测试', '见 https://example.com/a/b/c.html', 'Projects/blog.md 里的想法', '3/4 完成']) {
    assert.equal(shortPaths(prose), prose)
  }
})

test("the host's review lines come off the front of a delivery and are kept as checks", () => {
  const plain = deliveryParts({ text: '宿主未复跑自动测试。\n\n清单理好了。\n\n共 2 篇笔记', quality: { status: 'passed', verification: '宿主未复跑自动测试。', findings: [] } })
  assert.deepEqual(plain, { body: '清单理好了。\n\n共 2 篇笔记' })

  const rerun = deliveryParts({ text: '宿主复跑：12 通过、1 失败、2 跳过。 界面验证：1/2 个独立测试 Worker 完成真实操作。\n\n改好了。',
    quality: { status: 'passed', verification: '宿主复跑：12 通过、1 失败、2 跳过。 界面验证：1/2 个独立测试 Worker 完成真实操作。' } })
  assert.deepEqual(rerun, { body: '改好了。', checks: { rerun: { passed: 12, failed: 1, skipped: 2 }, ui: { completed: 1, required: 2 } } })

  const unresolved = deliveryParts({
    text: '同一问题第二次被退回，停止重试并创建根因任务 root-cause-t1。\n\n交付尚有未解决项（以下交付说明未获完整核实）：\n• a.patch：保存的证据与报告数字不一致。\n• 宿主复跑失败的测试：x\n\n宿主未复跑自动测试。\n\n补丁在这。',
    quality: { status: 'unresolved', verification: '宿主未复跑自动测试。', findings: ['a', 'b', 'c'] } })
  assert.deepEqual(unresolved, { body: '补丁在这。', checks: { unresolved: 3 } })

  // A Worker that itself opens with such a line keeps it: only the host's own paragraphs in front go.
  assert.equal(deliveryParts({ text: '宿主未复跑自动测试。' }).body, '宿主未复跑自动测试。')
  assert.equal(deliveryParts({ text: '做完了。\n\n宿主未复跑自动测试。' }).body, '做完了。\n\n宿主未复跑自动测试。')
})

test('one sentence: whole sentences, no markdown, long enough to say something, never past the limit', () => {
  assert.equal(plainSentence('清单理好了。目录里就 2 篇笔记，没有子目录。\n\n共 2 篇笔记\n- [blog.md](/home/x/blog.md)'),
    '清单理好了。目录里就 2 篇笔记，没有子目录。')
  assert.equal(plainSentence('## 结果\n\n**想法原文：** 配对流程做成向导。\n\n| 文件 | 行数 |\n|---|---|\n| a | 1 |'), '想法原文：配对流程做成向导。')
  assert.equal(plainSentence('### 只有标题'), '只有标题')
  assert.equal(plainSentence('共 2 篇笔记：\n- blog.md 12 行\n- dsh-im.md 2 行'), '共 2 篇笔记；blog.md 12 行')
  assert.equal(plainSentence('Done. Wrote the report to /tmp/a/report.md. It has 3 sections.'), 'Done. Wrote the report to report.md.')
  // A full stop inside quotes, a version number or a file name does not end the sentence.
  assert.equal(plainSentence('加了这条：「不许不回。至少三句。」其余原样，全文 178 行。'), '加了这条：「不许不回。至少三句。」其余原样，全文 178 行。')
  assert.equal(plainSentence('版本 1.2.3 已发布到 notes.md 里了，一共改了三处地方。后面还有。'), '版本 1.2.3 已发布到 notes.md 里了，一共改了三处地方。')
  assert.equal(plainSentence('```js\nconst a = 1\n```\n结果在上面这段代码里，已经验证。'), '结果在上面这段代码里，已经验证。')
  const long = plainSentence(`${'很长的一句话'.repeat(40)}。`)
  assert.equal([...long].length, 90)
  assert.ok(long.endsWith('…'))
  assert.equal(plainSentence(''), '')
  assert.equal(plainSentence('   \n\n'), '')
})

test('a task records when it was finished, and a later change does not move it', async () => {
  const open = createTaskRecord({ title: '写周报' })
  assert.equal('doneAt' in open, false)
  const done = updateTaskRecord(open, { status: 'done' })
  assert.equal(done.doneAt, done.updatedAt)
  await new Promise((resolve) => setTimeout(resolve, 5))
  const noted = updateTaskRecord(done, { handoffSummary: '补一句' })
  assert.equal(noted.doneAt, done.doneAt)
  assert.notEqual(noted.updatedAt, done.updatedAt)
  const reopened = updateTaskRecord(noted, { status: 'in_progress' })
  assert.equal('doneAt' in reopened, false)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.notEqual(updateTaskRecord(reopened, { status: 'done' }).doneAt, done.doneAt)
})

test('GET work carries a clean summary for every card and a look-back line for finished tasks', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'wg-finished-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const tasks = new TaskStore(home)
  const accepted = await tasks.create({ title: '整理 ~/WhaleGirl/home/notes/Projects 下的笔记清单' })
  const waiting = await tasks.create({ title: '给 dsh-im 写五步草案' })
  const own = await tasks.create({ title: '订周五的会议室' })
  const dropped = await tasks.create({ title: '不做了的事' })
  const silent = await tasks.create({ title: '没留话的事' })
  await tasks.update(own.id, { status: 'done', handoffSummary: '订好了，周五下午三点，三楼小会议室。' })
  await tasks.update(dropped.id, { status: 'cancelled' })
  await tasks.update(silent.id, { status: 'done' })
  const text = '宿主未复跑自动测试。\n\n清单理好了。目录里就 2 篇笔记，没有子目录。\n\n- [blog.md](/home/sam/WhaleGirl/home/notes/Projects/blog.md)'
  await tasks.change((state) => {
    for (const [id, status, decision] of [[accepted.id, 'done', { actionId: 'accept', at: '2026-11-21T09:30:00.000Z' }], [waiting.id, 'in_review']]) {
      const task = state.items.find((item) => item.id === id)
      const card = { id: `card-${id}`, taskId: id, kind: 'delivery', text, at: '2026-11-21T09:00:00.000Z', seq: 1,
        quality: { status: 'passed', verification: '宿主未复跑自动测试。', findings: [] }, ...(decision ? { decision } : {}) }
      Object.assign(task, { status, cards: [card], currentCardId: card.id })
    }
  })

  const work = await tasks.readWork()
  const view = Object.fromEntries(work.tasks.map((task) => [task.id, task]))
  // Accepted before `doneAt` existed: the moment he accepted it is when it was finished.
  assert.deepEqual(view[accepted.id].finished, {
    at: '2026-11-21T09:30:00.000Z', title: '整理 Projects 下的笔记清单', sentence: '清单理好了。目录里就 2 篇笔记，没有子目录。' })
  assert.equal(view[accepted.id].summary, '清单理好了。目录里就 2 篇笔记，没有子目录。blog.md')
  // The stored card and what the chat shows are untouched; only the added fields are clean.
  assert.equal(view[accepted.id].handoffSummary, text)
  assert.equal(view[waiting.id].summary, view[accepted.id].summary)
  assert.equal('finished' in view[waiting.id], false)
  assert.equal('checks' in view[waiting.id], false)

  const stored = await tasks.get(own.id)
  assert.deepEqual(view[own.id].finished, { at: stored.doneAt, title: '订周五的会议室', sentence: '订好了，周五下午三点，三楼小会议室。' })
  assert.deepEqual(view[silent.id].finished, { at: (await tasks.get(silent.id)).doneAt, title: '没留话的事' })
  assert.equal('summary' in view[silent.id], false)
  assert.equal('finished' in view[dropped.id], false)
  for (const task of work.tasks) assert.doesNotMatch(JSON.stringify([task.summary, task.finished]), /宿主未复跑|\/home\/|~\//)
})
