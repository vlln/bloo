import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatWhaleUri,
  isWhaleUri,
  parseWhaleUri,
  stripWhaleLinks,
  whaleRefToId,
} from 'whale-girl-bot/protocol/whale-uri'

test('parses each kind into kind / id / path / anchor', () => {
  assert.deepEqual(parseWhaleUri('whale://goal/g_12'), { kind: 'goal', id: 'g_12', path: [], anchor: null, uri: 'whale://goal/g_12' })
  assert.deepEqual(parseWhaleUri('whale://goal'), { kind: 'goal', id: null, path: [], anchor: null, uri: 'whale://goal' })
  const chat = parseWhaleUri('whale://chat/s_019#seq:42')
  assert.equal(chat.id, 's_019')
  assert.equal(chat.anchor, 'seq:42')
  const mem = parseWhaleUri('whale://memory/notes/2026-12-03.md')
  assert.deepEqual([mem.kind, mem.id, ...mem.path], ['memory', 'notes', '2026-12-03.md'])
  assert.equal(parseWhaleUri('whale://notes/obsidian/a.md').id, 'obsidian')
  assert.deepEqual(parseWhaleUri('whale://files/attachments/abc123'), { kind: 'files', id: 'attachments', path: ['abc123'], anchor: null, uri: 'whale://files/attachments/abc123' })
  assert.equal(parseWhaleUri('whale://settings/capabilities').id, 'capabilities')
  assert.deepEqual(parseWhaleUri('whale://agent/memory'), { kind: 'agent', id: 'memory', path: [], anchor: null, uri: 'whale://agent/memory' })
})

test('app:// is an alias and legacy plural routes normalize to whale:// canonical form', () => {
  assert.equal(parseWhaleUri('app://goals/g_12').uri, 'whale://goal/g_12')
  assert.equal(parseWhaleUri('app://goals').uri, 'whale://goal')
  assert.equal(parseWhaleUri('app://settings/feishu').uri, 'whale://settings/channels')
  assert.equal(parseWhaleUri('app://settings/model').uri, 'whale://settings/model')
  assert.equal(parseWhaleUri('APP://chat').kind, 'chat')
  assert.equal(isWhaleUri('https://example.com'), false)
})

test('rejects unknown kinds, unknown file sources, bad anchors and path escapes', () => {
  for (const bad of [
    'whale://',
    'whale://nope/1',
    'whale://library/memory/MEMORY.md',
    'whale://files/etc/passwd',
    'whale://notes/vault:x/a.md',
    'whale://memory/../secrets',
    'whale://memory/%2E%2E/secrets',
    'whale://memory/a%2Fb',
    'whale://memory/a%5Cb',
    'whale://memory/%E0%A4%A',
    'whale://chat/s_1#seq:abc',
    '/Users/x/file.md',
  ]) {
    assert.equal(parseWhaleUri(bad), null, bad)
  }
})

test('formatWhaleUri percent-encodes segments and round-trips through the parser', () => {
  const uri = formatWhaleUri('memory', ['topics', '鲸鱼 娘.md'])
  assert.equal(uri, 'whale://memory/topics/%E9%B2%B8%E9%B1%BC%20%E5%A8%98.md')
  assert.deepEqual([parseWhaleUri(uri).id, ...parseWhaleUri(uri).path], ['topics', '鲸鱼 娘.md'])
  assert.equal(formatWhaleUri('chat', ['s_1'], 'seq:3'), 'whale://chat/s_1#seq:3')
})

test('whaleRefToId lets id-taking tools accept whale:// addresses of their own kind', () => {
  assert.equal(whaleRefToId('g_12', 'goal'), 'g_12')
  assert.equal(whaleRefToId(undefined, 'goal'), undefined)
  assert.equal(whaleRefToId('whale://goal/g_12', 'goal'), 'g_12')
  assert.equal(whaleRefToId('app://goals/g_12', 'goal'), 'g_12')
  assert.equal(whaleRefToId('whale://chat/s_019#seq:42', 'chat'), 's_019#seq:42')
  assert.equal(whaleRefToId('whale://chat/s_019', 'chat'), 's_019')
  assert.throws(() => whaleRefToId('whale://worker/w_1', 'goal'), /whale:\/\/goal\/<id>/)
  assert.throws(() => whaleRefToId('whale://goal', 'goal'), /whale:\/\/goal\/<id>/)
})

test('stripWhaleLinks keeps titles and drops in-app addresses for external channels', () => {
  assert.equal(stripWhaleLinks('看 [周报目标](whale://goal/g_1) 和 [外链](https://a.b)'), '看 周报目标 和 [外链](https://a.b)')
  assert.equal(stripWhaleLinks('[设置](app://settings/model)'), '设置')
  assert.equal(stripWhaleLinks('打开 whale://goal/g_1 看看'), '打开 看看')
  assert.equal(stripWhaleLinks('```\n    indented  code\n```'), '```\n    indented  code\n```')
})

test('external IM delivery and degraded cards carry no in-app addresses', async () => {
  const { createImChannelAdapter } = await import('whale-girl-bot/gateway/adapters/channel-im')
  const { degradeCardToText, normalizeCardRecord } = await import('whale-girl-bot/protocol/cards')
  const sent = []
  const im = createImChannelAdapter({ id: 'feishu', platform: 'feishu', transport: { send: async (r) => { sent.push(r.text); return {} } } })
  await im.deliver({ id: 'e1', blocks: [{ type: 'text', text: '去 [目标](whale://goal/g_1) 看' }] })
  assert.equal(sent[0], '去 目标 看')
  const card = normalizeCardRecord({
    title: '清单', summary: '本周', kind: 'list', markdown: '[打开设置](app://settings/model)',
    items: [{ title: '周报', url: 'whale://goal/g_1' }, { title: '官网', url: 'https://example.com' }],
  })
  const text = degradeCardToText(card)
  assert.doesNotMatch(text, /(?:whale|app):\/\//)
  assert.match(text, /打开设置/)
  assert.match(text, /https:\/\/example\.com/)
})
