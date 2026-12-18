import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useOptimisticMap } from '../../lib/use-optimistic'
import { updateGatewayPresence, type PresenceState } from '../../lib/pet-gateway'
import type { Pet } from './engine/pet.js'
import { applyPetPresence, isQuiet } from './pet-runtime'

export function usePetPresence(
  petRef: RefObject<Pet | null>,
  nextId: () => number,
  personaName: string,
  clearWhisper: () => void,
) {
  const [presence, setPresence] = useState<PresenceState>({
    personaName,
    coreState: 'idle',
    busy: false,
    running: false,
    dnd: false,
    activeTasks: 0,
  })
  const presenceRef = useRef(presence)
  const confirmedPresence = useRef(presence)
  const pendingDnd = useRef<boolean | null>(null)
  const [dndNotice, setDndNotice] = useState<'pending' | 'confirmed' | null>(null)
  const dndInitial = useMemo(() => ({ dnd: Boolean(presence.dnd) }), [presence.dnd])
  const { commit, error: dndError, clearError, values } = useOptimisticMap(dndInitial)
  const retryDnd = useRef(false)
  useEffect(() => () => { pendingDnd.current = null }, [])

  const applyPresence = useCallback((next: PresenceState) => {
    presenceRef.current = next
    setPresence(next)
    if (isQuiet(next)) clearWhisper()
    const pet = petRef.current
    if (pet) applyPetPresence(pet, next, nextId)
  }, [clearWhisper, nextId, petRef])

  const receivePresence = useCallback((next: PresenceState) => {
    confirmedPresence.current = next
    if (pendingDnd.current === null || next.dnd === pendingDnd.current) applyPresence(next)
  }, [applyPresence])

  const changeDnd = useCallback((next: boolean) => {
    const syncing = pendingDnd.current !== null
    pendingDnd.current = next
    const current = confirmedPresence.current
    applyPresence({ ...current, dnd: next, coreState: next ? 'dnd' : current.busy ? 'working' : 'idle' })
    if (syncing) return
    setDndNotice('pending')
    void commit('dnd', next, async () => {
      // Serialize menu clicks. Only the latest intent can settle the switch.
      while (pendingDnd.current !== null) {
        const target = pendingDnd.current
        try {
          const result = await updateGatewayPresence({ dnd: target })
          if (pendingDnd.current === null) return
          confirmedPresence.current = result.presence
          if (target !== pendingDnd.current) continue
          pendingDnd.current = null
          applyPresence(result.presence)
          setDndNotice('confirmed')
          return { dnd: target }
        } catch (error) {
          if (pendingDnd.current === null) return
          console.warn('[pet] DND sync failed', error)
          if (target !== pendingDnd.current) continue
          retryDnd.current = target
          pendingDnd.current = null
          setDndNotice(null)
          applyPresence(confirmedPresence.current)
          throw error
        }
      }
    })
  }, [applyPresence, commit])

  useEffect(() => {
    if (dndNotice !== 'confirmed') return
    const timer = window.setTimeout(() => setDndNotice(null), 1400)
    return () => window.clearTimeout(timer)
  }, [dndNotice])

  return {
    presence, presenceRef, receivePresence, changeDnd,
    dndNotice, dndError, clearError, confirmedDnd: values.dnd,
    retryDnd: () => changeDnd(retryDnd.current),
  }
}
