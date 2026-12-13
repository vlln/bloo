import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadStickers, listStickers, resolveSticker, resetStickerCache } from 'whale-girl-bot/gateway/stickers'

// 1x1 transparent png fixture bytes
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

function fixture(entries) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-stickers-'))
  writeFileSync(join(dir, 'happy.png'), PNG)
  writeFileSync(join(dir, 'cry.png'), PNG)
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(entries))
  return dir
}

test('resolveSticker: exact id, exact label, keyword match; unknown returns null', () => {
  resetStickerCache()
  const dir = fixture([
    { id: 'laugh', file: 'happy.png', label: '开心', keywords: ['哈哈', '笑'] },
    { id: 'cry', file: 'cry.png', label: '哭哭', keywords: ['难过', '泪'] },
  ])
  assert.equal(resolveSticker('laugh', dir)?.path, join(dir, 'happy.png'))
  assert.equal(resolveSticker('开心', dir)?.path, join(dir, 'happy.png'))
  assert.equal(resolveSticker('哈哈', dir)?.path, join(dir, 'happy.png'))
  assert.equal(resolveSticker('laugh', dir)?.label, '开心')
  assert.equal(resolveSticker('不存在的', dir), null)
  assert.equal(resolveSticker('', dir), null)
  resetStickerCache()
})

test('entries with missing files are excluded from the registry', () => {
  resetStickerCache()
  const dir = fixture([
    { id: 'ghost', file: 'missing.png', label: '幽灵', keywords: [] },
    { id: 'laugh', file: 'happy.png', label: '开心', keywords: [] },
  ])
  const list = listStickers(dir)
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'laugh')
  resetStickerCache()
})

test('missing manifest yields an empty registry, never a throw', () => {
  resetStickerCache()
  const dir = mkdtempSync(join(tmpdir(), 'whale-stickers-empty-'))
  assert.deepEqual(listStickers(dir), [])
  assert.equal(resolveSticker('anything', dir), null)
  resetStickerCache()
})

test('userDir overlays built-in stickers, overrides same id, blocks traversal, and hot-reloads on manifest change', () => {
  resetStickerCache()
  const builtin = fixture([
    { id: 'laugh', file: 'happy.png', label: '内置开心', keywords: ['哈哈'] },
  ])
  const userDir = mkdtempSync(join(tmpdir(), 'whale-stickers-user-'))
  writeFileSync(join(userDir, 'custom.png'), PNG)
  writeFileSync(join(userDir, 'override.png'), PNG)
  writeFileSync(join(userDir, 'manifest.json'), JSON.stringify([
    { id: 'laugh', file: 'override.png', label: '自定义大笑', keywords: ['爆笑'] },
    { id: 'sleepy', file: 'custom.png', label: '困困', keywords: ['睡觉'] },
    { id: 'escape', file: '../secret.png', label: '越界', keywords: [] },
  ]))

  assert.equal(resolveSticker('laugh', builtin, { userDir })?.path, join(userDir, 'override.png'))
  assert.equal(resolveSticker('laugh', builtin, { userDir })?.label, '自定义大笑')
  assert.equal(resolveSticker('sleepy', builtin, { userDir })?.path, join(userDir, 'custom.png'))
  assert.equal(resolveSticker('escape', builtin, { userDir }), null)

  // Hot-reload without calling resetStickerCache(): add a new entry to user manifest.
  writeFileSync(join(userDir, 'wink.png'), PNG)
  writeFileSync(join(userDir, 'manifest.json'), JSON.stringify([
    { id: 'laugh', file: 'override.png', label: '自定义大笑', keywords: ['爆笑'] },
    { id: 'wink', file: 'wink.png', label: '眨眼', keywords: ['wink'] },
  ]))
  assert.equal(resolveSticker('wink', builtin, { userDir })?.path, join(userDir, 'wink.png'))
  assert.equal(resolveSticker('sleepy', builtin, { userDir }), null)
  resetStickerCache()
})
