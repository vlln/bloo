import test from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { captureEvidence, readEvidence } from '../../host/plugins/task/artifacts.mjs'
import { measureArtifact } from '../../host/gateway/evidence.mjs'
import { MAX_EVIDENCE_BYTES } from '../../host/protocol/artifact-evidence.mjs'

test('patch evidence counts changed paths and hunk lines without applying the patch', async () => {
  const bytes = Buffer.from([
    'diff --git a/first b/first', '--- a/first', '+++ b/first', '@@ -1,2 +1,2 @@', ' unchanged', '---', '+++',
    'diff --git a/other b/renamed', 'similarity index 100%', 'rename from other', 'rename to renamed', '',
  ].join('\n'))
  assert.deepEqual(await measureArtifact('patch', bytes), { kind: 'patch', files: 2, added: 1, removed: 1 })
  await assert.rejects(measureArtifact('patch', Buffer.from('3 files changed, 99 insertions(+)')))
})

test('TAP counts numbered leaf outcomes from nested suites rather than trusting comments', async () => {
  const tap = [
    'TAP version 13', '# Subtest: Nested fixture', '    ok 1 - first child', '    ok 2 - second child', '    1..2',
    'ok 1 - suite', 'not ok 2 - failure', 'ok 3 - pending # SKIP later', 'not ok 4 - tracked # TODO fix',
    '1..4', '# pass 999', '# fail 0', '',
  ].join('\n')
  assert.deepEqual(await measureArtifact('test', Buffer.from(tap)), { kind: 'test', passed: 2, failed: 1, skipped: 2 })
  for (const bad of [tap.replace('1..4', '1..5'), tap.replace('ok 3', 'ok 4'),
    tap.replace('1..4', 'Bail out!\n1..4'), '2 passed, 0 failed']) {
    await assert.rejects(measureArtifact('test', Buffer.from(bad)))
  }
})

test('capture refuses path traversal, URLs, links, large files and non-export paths', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'wg-artifact-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const root = join(home, 'workspace', 'artifacts')
  await mkdir(root, { recursive: true })
  const original = join(root, 'good.patch')
  const outside = join(home, 'private.patch')
  await writeFile(original, 'delivery version')
  await writeFile(outside, 'must not read')
  await symlink(outside, join(root, 'symlink.patch'))
  await link(outside, join(root, 'hardlink.patch'))
  await writeFile(join(root, 'too-big.patch'), Buffer.alloc(MAX_EVIDENCE_BYTES + 1))
  const paths = [original, 'artifacts/good.patch', outside, 'artifacts/../private.patch',
    'https://example.invalid/good.patch', 'artifacts/symlink.patch', 'artifacts/hardlink.patch', 'artifacts/too-big.patch']
  const refs = await captureEvidence(home, paths.map((path) => ({ path })))
  assert.deepEqual(refs.map((ref) => Boolean(ref.evidenceSnapshot)), [true, true, false, false, false, false, false, false])
  await writeFile(original, 'new draft')
  const { digest } = refs[0].evidenceSnapshot
  assert.equal((await readEvidence(home, digest)).toString(), 'delivery version')
  assert.equal(await readEvidence(home, '../index.json'), undefined)
  await writeFile(join(home, 'tasks', 'evidence', digest), 'invalid snapshot')
  assert.equal(await readEvidence(home, digest), undefined)
})
