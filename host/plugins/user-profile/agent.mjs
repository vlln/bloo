// Agent-scope plugin for `plugins/user-profile`:
// Injects structured user profile JSON (`{"name":"..."}`) via `whale:user-profile`
// only when configured (zero token cost when unset; never mutates static system prompt).
import { registerContextInjector } from '../../protocol/context-injection.mjs'

export const name = 'whale-user-profile-agent'
export const inject = []

export function apply(ctx) {
  let profileSvc = typeof ctx.get === 'function' ? ctx.get('userProfile') : ctx.userProfile
  if (typeof ctx.inject === 'function') {
    ctx.inject(['userProfile'], (scoped) => {
      profileSvc = scoped.userProfile
      return () => { profileSvc = null }
    })
  }

  const dispose = registerContextInjector(ctx, {
    kind: 'whale:user-profile',
    from: 'store/profile',
    mode: 'snapshot',
    clearWhenEmpty: true,
    emptyNotice: '',
    read: () => {
      const snap = profileSvc?.get?.()
      const displayName = typeof snap?.name === 'string' ? snap.name.trim() : ''
      if (!displayName) return ''
      return { attrs: { name: displayName }, body: '' }
    },
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-user-profile-agent')
  }
  return dispose
}
