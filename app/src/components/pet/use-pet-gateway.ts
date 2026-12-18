import { useCallback, useEffect, useRef, type RefObject } from 'react'
import {
  connectGatewayStream, focusMainWindow, initGatewayDiscovery, laneToPetGeometry, type PresenceState,
} from '../../lib/pet-gateway'
import type { Pet } from './engine/pet.js'
import { applyBodyCue, isQuiet, registerPetSurface } from './pet-runtime'

interface PetConnection {
  petRef: RefObject<Pet | null>
  presenceRef: RefObject<PresenceState>
  receivePresence: (presence: PresenceState) => void
  nextId: () => number
  showWhisper: (text: string, taskId?: string, durationMs?: number) => void
}

const retryMs = 6000

// A move and a reconnection both replace the entire surface. Serialize the
// writes and sample the current lane only when the next request can start.
function surfaceRegistration(petRef: RefObject<Pet | null>) {
  let ready = false
  let registering = false
  let pending = false
  let retryTimer: number | undefined

  async function register() {
    if (!ready) return
    if (registering) {
      pending = true
      return
    }
    window.clearTimeout(retryTimer)
    registering = true
    try {
      const lane = petRef.current?.lane
      await registerPetSurface(lane ? laneToPetGeometry(lane) : undefined)
    } catch (error) {
      if (ready && !pending) {
        console.warn('[pet] registration failed', error)
        retryTimer = window.setTimeout(register, retryMs)
      }
    } finally {
      registering = false
      if (pending) {
        pending = false
        void register()
      }
    }
  }

  return {
    register,
    resume() {
      ready = true
      void register()
    },
    pause() {
      ready = false
      pending = false
      window.clearTimeout(retryTimer)
    },
  }
}

export function usePetGateway({ petRef, presenceRef, receivePresence, nextId, showWhisper }: PetConnection) {
  const refresh = useRef<(() => void) | null>(null)

  useEffect(() => {
    const surface = surfaceRegistration(petRef)
    refresh.current = surface.register
    let disposed = false
    let disconnect: (() => void) | undefined
    let reconnectTimer: number | undefined

    // Give EventSource a chance to recover first. A closed stream or a
    // gateway restart on another port needs discovery and a new subscription.
    function retry() {
      surface.pause()
      if (!disposed && reconnectTimer === undefined) {
        reconnectTimer = window.setTimeout(connect, retryMs)
      }
    }

    async function connect() {
      reconnectTimer = undefined
      disconnect?.()
      disconnect = undefined
      try {
        await initGatewayDiscovery()
        if (disposed) return
        let active = true
        // A queued gesture may start after DND was enabled or the stream replaced.
        const whisper: PetConnection['showWhisper'] = (...args) => {
          if (active && !isQuiet(presenceRef.current)) showWhisper(...args)
        }
        const close = connectGatewayStream({
          channelId: 'desktop:pet',
          onReady: ({ presence }) => {
            if (!active) return
            window.clearTimeout(reconnectTimer)
            reconnectTimer = undefined
            if (presence) receivePresence(presence)
            surface.resume()
          },
          onPresence: presence => {
            if (active) receivePresence(presence)
          },
          onBodyCue: cue => {
            if (!active) return
            applyBodyCue(cue, {
              pet: petRef.current,
              quiet: isQuiet(presenceRef.current),
              nextId,
              showWhisper: whisper,
            })
          },
          onOutbound: record => {
            const target = record.targetChannel || record.channelId
            if (target && target !== 'desktop:pet' && target !== 'pet') return
            if (record.text) whisper(record.text, record.taskId, 4800)
          },
          onSurfaceFocus: event => {
            if (active && event.target === 'main') void focusMainWindow()
          },
          onError: () => {
            if (active) retry()
          },
        })
        disconnect = () => {
          active = false
          close()
        }
      } catch (error) {
        console.warn('[pet] connection failed', error)
        retry()
      }
    }

    void connect()
    return () => {
      disposed = true
      refresh.current = null
      disconnect?.()
      surface.pause()
      window.clearTimeout(reconnectTimer)
    }
  }, [petRef, presenceRef, receivePresence, nextId, showWhisper])

  return useCallback(() => refresh.current?.(), [])
}
