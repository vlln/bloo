import test from 'node:test'
import assert from 'node:assert/strict'
import { dispatchTopEscapeForTest, pushEscapeLayer } from './src/lib/escape-stack.ts'

test('LIFO Escape stack dismisses only the top-most layer (modal over drawer) and preserves order on removal', () => {
  const closed = []
  const disposeDrawer = pushEscapeLayer(() => closed.push('drawer'))
  const disposeModal = pushEscapeLayer(() => closed.push('modal'))

  // Pressing Esc once only closes the top modal, not the underlying drawer.
  assert.equal(dispatchTopEscapeForTest(), true)
  assert.deepEqual(closed, ['modal'])

  disposeModal()
  // Pressing Esc again now closes the drawer.
  assert.equal(dispatchTopEscapeForTest(), true)
  assert.deepEqual(closed, ['modal', 'drawer'])

  disposeDrawer()
  assert.equal(dispatchTopEscapeForTest(), false)
})
