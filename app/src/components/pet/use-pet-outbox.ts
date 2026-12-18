import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { listen } from '@tauri-apps/api/event'
import { isTauriRuntime, sendBodyInteraction } from '../../lib/pet-gateway'
import type { Pet } from './engine/pet.js'
import { loadPetOutbox, savePetOutbox } from './pet-outbox-storage'
import { nowSec } from './pet-runtime'

export function usePetOutbox(petRef: RefObject<Pet | null>, nextId: () => number) {
  const [outbox, setOutbox] = useState(loadPetOutbox)
  const [restoredIds] = useState(() => new Set(outbox.map(item => item.operationId)))
  const [retryId, setRetryId] = useState<string>()
  const [storageError, setStorageError] = useState(false)
  const pendingText = outbox.find(item => item.kind === 'utterance')
  const [quickText, setQuickText] = useState(pendingText?.payload.text ?? '')
  const [failed, setFailed] = useState(false)
  const [received, setReceived] = useState(false)
  const delivery = outbox[0]
  // A restart cannot tell an interrupted request from a lost receipt.
  // Wait for the user before resubmitting each restored item with its original ID.
  const restored = Boolean(delivery && restoredIds.has(delivery.operationId) && retryId !== delivery.operationId)

  // Commit queue changes before the effect that sends the head item.
  const previousOutbox = useRef(outbox)
  useLayoutEffect(() => {
    if (previousOutbox.current === outbox) return
    previousOutbox.current = outbox
    setStorageError(!savePetOutbox(outbox))
  }, [outbox])

  const enqueueFiles = useCallback((files: string[]) => {
    if (!files.length) return
    const operationId = crypto.randomUUID()
    setOutbox(items => [...items, { kind: 'file_drop', operationId, payload: { files } }])
  }, [])

  function enqueueText() {
    const text = quickText.trim()
    if (!text) return
    const operationId = crypto.randomUUID()
    setOutbox(items => items.some(item => item.kind === 'utterance')
      ? items
      : [...items, { kind: 'utterance', operationId, payload: { text } }])
  }

  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<string[]>('pet://file-drop', event => {
      if (!disposed) enqueueFiles(event.payload || [])
    }).then(fn => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [enqueueFiles])

  // Send one item at a time. A subsequent drop must not replace a retry.
  useEffect(() => {
    if (!delivery || failed || restored) return
    let disposed = false
    setReceived(false)
    void sendBodyInteraction({ ...delivery, tier: 'agent', surfaceId: 'desktop:pet' }).then(() => {
      if (disposed) return
      if (delivery.kind === 'utterance') setQuickText('')
      setOutbox(items => items.slice(1))
      setReceived(true)
      petRef.current?.request('nod', nowSec(), nextId())
    }).catch((error) => {
      if (disposed) return
      console.warn('[pet] delivery unconfirmed', error)
      setFailed(true)
    })
    return () => { disposed = true }
  }, [delivery, failed, restored, nextId, petRef])

  useEffect(() => {
    if (!received) return
    const timer = window.setTimeout(() => setReceived(false), 1400)
    return () => window.clearTimeout(timer)
  }, [received])

  function retryDelivery() {
    setRetryId(delivery.operationId)
    setFailed(false)
  }

  function cancelDelivery() {
    setOutbox(items => items[0] === delivery ? items.slice(1) : items)
    setFailed(false)
  }

  return {
    quickText, setQuickText, textPending: Boolean(pendingText), enqueueText, enqueueFiles,
    delivery, queued: Math.max(0, outbox.length - 1), failed, received, restored, storageError,
    retryDelivery, cancelDelivery,
  }
}
