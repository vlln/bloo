import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inboundFileParts, stageInboundAttachments } from 'whale-girl-bot/lib/inbound-attachments'
import { createInboundEnvelope } from 'whale-girl-bot/protocol/envelope'

const collect = async (stream) => { const chunks = []; for await (const c of stream) chunks.push(Buffer.from(c)); return Buffer.concat(chunks).toString('utf8') }

test('attachments enter DSH file uploads for the delivering session and are cited by receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-attach-'))
  try {
    writeFileSync(join(dir, '报告 v2.pdf'), 'pdf-bytes')
    writeFileSync(join(dir, 'shot.PNG'), 'png-bytes')
    const calls = []
    const fileUploads = {
      async uploadStream(req) { calls.push(['file', req.sessionId, req.name, await collect(req.data)]); return { receiptId: `r${calls.length}` } },
      async uploadImageStream(req) { calls.push(['image', req.sessionId, req.name, await collect(req.data), req.mediaType]); return { receiptId: `r${calls.length}` } },
    }
    const envelope = createInboundEnvelope({
      channelId: 'web', senderId: 'owner', target: { kind: 'hyperagent' }, text: '看看',
      files: [
        { name: '报告 v2.pdf', pathOrUrl: join(dir, '报告 v2.pdf') },
        { name: 'shot.PNG', pathOrUrl: join(dir, 'shot.PNG') },
        { name: 'pasted.png', mediaType: 'image/png', data: Buffer.from('pasted').toString('base64') },
      ],
    })
    const parts = inboundFileParts(envelope.content)
    assert.equal(parts.length, 3, 'the envelope keeps paths and pasted bytes')
    const staged = await stageInboundAttachments({ fileUploads, sessionId: 'whale-1', parts })
    assert.deepEqual(staged, [{ type: 'file', receiptId: 'r1' }, { type: 'file', receiptId: 'r2' }, { type: 'file', receiptId: 'r3' }])
    assert.deepEqual(calls, [
      ['file', 'whale-1', '报告 v2.pdf', 'pdf-bytes'],
      ['image', 'whale-1', 'shot.PNG', 'png-bytes', 'image/png'],
      ['image', 'whale-1', 'pasted.png', 'pasted', 'image/png'],
    ], 'files verbatim, images through image staging, all for the session receiving the message')

    await assert.rejects(stageInboundAttachments({ fileUploads, sessionId: 's', parts: [{ type: 'file', name: 'x', pathOrUrl: 'relative/x' }] }), /absolute/)
    await assert.rejects(stageInboundAttachments({ fileUploads, sessionId: 's', parts: [{ type: 'file', name: 'x', pathOrUrl: join(dir, 'missing') }] }), /not found/)
    await assert.rejects(stageInboundAttachments({ fileUploads: null, sessionId: 's', parts }), /unavailable/, 'no silent drop when the service is missing')
    assert.deepEqual(await stageInboundAttachments({ fileUploads: null, sessionId: 's', parts: [] }), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
