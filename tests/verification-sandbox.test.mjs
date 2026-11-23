import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { rerunNodeTap } from '../host/plugins/worker/verify-node.mjs'

const exec = promisify(execFile)
const image = process.env.WGB_DELIVERY_TEST_IMAGE
const browserImage = process.env.WGB_DELIVERY_BROWSER_IMAGE
const config = { dockerImage: image, browserImage }
const fixtureUrl = new URL('../scripts/soak-workload.mjs', import.meta.url).href

async function privateHost(source) {
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', `
    import { codeFixture } from ${JSON.stringify(fixtureUrl)};
    process.umask(0o077);
    const config = ${JSON.stringify(config)};
    ${source}
  `], { timeout: 120_000, maxBuffer: 64_000 })
  return JSON.parse(stdout)
}

test('Node verifier rejects empty, unsafe and unconfigured requests without launching Docker', async () => {
  for (const tests of [undefined, [], ['../outside.test.mjs'], ['answer.test.mjs;id']]) {
    assert.match((await rerunNodeTap({ tests })).failure, /测试文件清单无效/)
  }
  assert.match((await rerunNodeTap({ tests: ['answer.test.mjs'] })).failure, /未配置/)
  assert.match((await rerunNodeTap({ tests: ['answer.test.mjs'], workspace: 'base', config: {
    dockerImage: `node@sha256:${'a'.repeat(64)}`, bases: { base: 'relative.tar' },
  } })).failure, /基线归档不可用/)
})

test('Node sandbox reads evidence under umask 077 and distinguishes passing from failing tests', {
  skip: !image && 'requires WGB_DELIVERY_TEST_IMAGE with a local pinned Docker image', timeout: 120_000,
}, async () => {
  const url = new URL('../host/plugins/worker/verify-node.mjs', import.meta.url).href
  const [pass, fail] = await privateHost(`
    const { rerunNodeTap } = await import(${JSON.stringify(url)});
    const fixture = codeFixture(false);
    const run = patch => rerunNodeTap({ config, patch, tests: fixture.tests });
    console.log(JSON.stringify([await run(fixture.patch), await run(fixture.patch.replace('answer = 42', 'answer = 41'))]));
  `)
  assert.equal(pass.counts?.passed, 1, JSON.stringify(pass))
  assert.equal(pass.failure, undefined)
  assert.equal(fail.counts?.failed, 1, JSON.stringify(fail))
  assert.ok(fail.failure)
})

test('browser sandbox under umask 077 performs real interaction without a model key', {
  skip: !(image && browserImage) && 'requires both locally installed pinned verifier images', timeout: 120_000,
}, async () => {
  const url = new URL('../host/plugins/worker/verify-ui.mjs', import.meta.url).href
  const result = await privateHost(`
    const { verifyUI } = await import(${JSON.stringify(url)});
    const fixture = codeFixture(true);
    const tester = async ({ trace, observation }) => !trace.length
      ? { action: 'click', index: observation.page.controls.find(control => control.label === 'Reveal').index }
      : { action: 'finish', findings: observation.page.text.includes('Welcome') ? [] : ['Missing greeting'] };
    console.log(JSON.stringify(await verifyUI({ kind: 'change', config, patch: fixture.patch,
      entry: 'server.mjs', tester, request: 'Reveal displays Welcome' })));
  `)
  assert.equal(result.completed, 2, JSON.stringify(result))
  assert.deepEqual(result.findings, [])
  assert.ok(result.receipts.every(receipt => receipt.completed && receipt.steps >= 1))
})
