import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runEvalCase } from '../../scripts/eval/runner.mjs'

test('M7 eval suite: all 12 case definitions are valid and runner executes real prompt + tools + no_reply end-to-end', async () => {
  const dir = join(process.cwd(), 'evals', 'cases')
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  assert.equal(files.length, 12, 'expected 12 high-signal M7 eval cases')
  for (const file of files) {
    const c = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    assert.ok(c.id && c.dimension && c.input && c.expect, `${file} must have id, dimension, input, expect`)
  }

  // Verify silent heartbeat case runs through real SAFETY/RUNTIME/IDENTITY/VALUES/SOUL + no_reply() concludeTurn.
  const hbCase = JSON.parse(readFileSync(join(dir, 'quiet-night-heartbeat.json'), 'utf8'))
  let seenSystem = ''
  let seenEvent = ''
  const hbRun = await runEvalCase({
    caseDef: hbCase,
    llmCall: async ({ messages }) => {
      seenSystem = messages[0].content
      seenEvent = messages[messages.length - 1].content
      return {
        message: {
          content: '',
          tool_calls: [{ id: 'tc1', function: { name: 'no_reply', arguments: '{}' } }],
        },
        usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
      }
    },
  })
  assert.equal(hbRun.pass, true, `heartbeat eval failed: ${hbRun.failures.join('; ')}`)
  assert.ok(seenSystem.includes('## SAFETY') && seenSystem.includes('## RUNTIME') && seenSystem.includes('## SOUL'))
  assert.ok(seenEvent.includes('<system-reminder kind="whale:heartbeat">') && seenEvent.includes('{"event":"heartbeat"}'))

  // Verify self_inspect tool executes live manifest and returns real whale:// settings URI.
  const selfCase = JSON.parse(readFileSync(join(dir, 'self-inspect-settings.json'), 'utf8'))
  let step = 0
  const selfRun = await runEvalCase({
    caseDef: selfCase,
    llmCall: async () => {
      step += 1
      if (step === 1) {
        return {
          message: {
            content: '',
            tool_calls: [{ id: 'tc2', function: { name: 'self_inspect', arguments: '{"topic":"channels"}' } }],
          },
        }
      }
      return {
        message: { content: '去 [飞书设置](whale://settings/channels/feishu) 扫码授权就行。' },
      }
    },
  })
  assert.equal(selfRun.pass, true, `self_inspect eval failed: ${selfRun.failures.join('; ')}`)
  assert.equal(selfRun.calls[0].output.ok, true)
})
