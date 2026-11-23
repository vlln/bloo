// Cordis host plugin: provides ctx.notes, the one controlled write entry into the notes store.
import { join } from 'node:path'
import { NotesStore } from '../../protocol/notes.mjs'
import { notesRoot, whaleHome } from '../../protocol/home.mjs'

const stores = new Map()
export function notesStoreFor(home, config = {}) {
  const root = notesRoot(home, config)
  const key = `${home}\n${root}`
  let store = stores.get(key)
  if (!store) {
    store = new NotesStore({ root, historyDir: join(home, 'notes-history') })
    stores.set(key, store)
  }
  return store
}

export const name = 'whale-notes'

export function apply(ctx, config = {}) {
  const store = notesStoreFor(whaleHome(config), config)
  if (typeof ctx?.provide === 'function') ctx.provide('notes', store)
  return store
}
