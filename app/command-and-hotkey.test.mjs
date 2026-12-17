import test from 'node:test'
import assert from 'node:assert/strict'
import { filterCommandItems } from './src/components/command/command-search.ts'
import {
  MOD_ALT,
  MOD_CMD,
  MOD_CTRL,
  MOD_SHIFT,
  keyboardEventToHotkey,
} from './src/lib/quick-hotkey.ts'

test('filterCommandItems ranks exact & prefix matches above substring & keywords', () => {
  const noop = () => {}
  const items = [
    { id: '1', group: 'nav', title: '设置 · 桌宠', keywords: ['pet'], run: noop },
    { id: '2', group: 'matters', title: 'Pet food delivery', run: noop },
    { id: '3', group: 'skills', title: 'pet', run: noop },
  ]
  const res = filterCommandItems(items, 'pet')
  assert.deepEqual(res.map((i) => i.id), ['3', '2', '1'])
})

test('filterCommandItems supports multi-token queries and caps dynamic groups on empty query', () => {
  const noop = () => {}
  const matters = Array.from({ length: 8 }, (_, idx) => ({
    id: `m${idx}`,
    group: 'matters',
    title: `事项 ${idx}`,
    run: noop,
  }))
  const emptyRes = filterCommandItems(matters, '')
  assert.equal(emptyRes.length, 5)

  const multiRes = filterCommandItems(
    [{ id: 'a', group: 'actions', title: 'Switch to Dark mode', run: noop }],
    'switch dark',
  )
  assert.equal(multiRes.length, 1)
  assert.equal(multiRes[0].id, 'a')
})

test('keyboardEventToHotkey maps macOS virtual key codes and requires modifiers', () => {
  const optSpace = keyboardEventToHotkey({
    code: 'Space',
    metaKey: false,
    shiftKey: false,
    altKey: true,
    ctrlKey: false,
  })
  assert.deepEqual(optSpace, {
    enabled: true,
    keyCode: 49,
    modifiers: MOD_ALT,
    label: '⌥Space',
  })

  const cmdShiftK = keyboardEventToHotkey({
    code: 'KeyK',
    metaKey: true,
    shiftKey: true,
    altKey: false,
    ctrlKey: false,
  })
  assert.deepEqual(cmdShiftK, {
    enabled: true,
    keyCode: 0x28,
    modifiers: MOD_CMD | MOD_SHIFT,
    label: '⇧⌘K',
  })

  const ctrlAltP = keyboardEventToHotkey({
    code: 'KeyP',
    metaKey: false,
    shiftKey: false,
    altKey: true,
    ctrlKey: true,
  })
  assert.equal(ctrlAltP?.modifiers, MOD_CTRL | MOD_ALT)
  assert.equal(ctrlAltP?.label, '⌃⌥P')

  // Bare key without modifiers must be rejected
  assert.equal(
    keyboardEventToHotkey({
      code: 'KeyK',
      metaKey: false,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
    }),
    null,
  )

  // Unsupported key code must be rejected
  assert.equal(
    keyboardEventToHotkey({
      code: 'Escape',
      metaKey: true,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
    }),
    null,
  )
})
