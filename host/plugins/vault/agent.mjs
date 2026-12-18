// Agent-scope half of `plugins/vault`, mounted only by the whale preset (HEAD).
// Each step she is told where the library is and where she may write. That boundary is an
// agreement: the app runs DSH in danger-full-access, where the sandbox restricts nothing. The
// folder is still registered as a writable root (replaced when the owner changes it), so it
// holds as soon as a session runs under a restricting sandbox mode.
// The block changes only when the owner changes the mount, so it stays a stable prefix.
import { registerContextInjector } from '../../protocol/context-injection.mjs'

export const name = 'whale-vault-agent'
export const inject = []

/** What she is told about the library; null when nothing usable is mounted. */
export function vaultContext(vault) {
  if (!vault?.root) return null
  return {
    attrs: { name: vault.name },
    body: [
      `The owner's note library "${vault.name}" is at ${vault.root} (read it with your file tools).`,
      vault.writableDir ? `You may write only in ${vault.writableDir}; the rest of the library is read-only.` : 'It is read-only for you.',
    ].join('\n'),
  }
}

export function apply(ctx) {
  let vaultSvc = null
  let sandbox = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['vault'], (scoped) => { vaultSvc = scoped.vault; return () => { vaultSvc = null } })
    ctx.inject(['sandboxPolicy'], (scoped) => { sandbox = scoped.sandboxPolicy; return () => { sandbox = null } })
  }

  const grants = new WeakMap()
  const grant = (session) => {
    const want = vaultSvc?.current()?.writableDir ?? null
    const held = grants.get(session)
    if ((held?.dir ?? null) === want) return
    held?.dispose?.()
    grants.delete(session)
    if (!want || !sandbox?.registerWritableRoot) return
    try {
      grants.set(session, { dir: want, dispose: sandbox.registerWritableRoot(session, want) })
    } catch (err) {
      console.warn(`[whale-girl] note library not writable: ${err?.message ?? err}`)
    }
  }

  const offStep = ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (agent?.session) grant(agent.session)
    return next()
  })
  const offContext = registerContextInjector(ctx, {
    kind: 'whale:vault',
    from: 'store/vault',
    mode: 'snapshot',
    clearWhenEmpty: true,
    emptyNotice: 'No note library is mounted any more.',
    read: () => vaultContext(vaultSvc?.current()),
  })
  const dispose = () => {
    offStep?.()
    offContext?.()
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose, 'whale-vault-agent')
  return dispose
}
