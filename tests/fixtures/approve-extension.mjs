import { createConfirmationGate, decideConfirmation } from '../../host/protocol/confirmation.mjs'
import { extensionVersion } from '../../host/protocol/extension.mjs'

export async function approveExtension(registry, id, allow = true) {
  const memory = {}
  const gate = createConfirmationGate({ memory })
  let finish
  const completed = new Promise((resolve) => { finish = resolve })
  const target = await registry.get(id)
  const pending = await gate.run({ name: 'capability_register', args: target,
    execution: { agent: { followup: finish } },
    effect: { category: 'capability-grant', prepare: (args) => args, version: extensionVersion,
      reject: (entry, source) => registry.reject(entry.id, source) },
    invoke: (_args, entry, receipt) => registry.approve(entry.id, receipt),
  })
  decideConfirmation(memory, { cardId: pending.cardId, approve: allow })
  await completed
  gate.dispose()
  return registry.get(id)
}
