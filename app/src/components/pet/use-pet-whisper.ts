import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { focusMainWindow, sendBodyInteraction } from '../../lib/pet-gateway'
import { queryFullscreenSpace } from '../../lib/notifications'
import type { Pet } from './engine/pet.js'
import { nowSec } from './pet-runtime'

type Whisper = { text: string; taskId?: string; deadline: number }

export function usePetWhisper() {
  const [whisper, setWhisper] = useState<Whisper | null>(null)
  const whisperGeneration = useRef(0)
  const timer = useRef<number | undefined>(undefined)

  const invalidate = useCallback(() => {
    whisperGeneration.current++
    window.clearTimeout(timer.current)
  }, [])
  useEffect(() => invalidate, [invalidate])

  const clearWhisper = useCallback(() => {
    invalidate()
    setWhisper(null)
  }, [invalidate])

  const showWhisper = useCallback((text: string, taskId?: string, durationMs = 5200) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const generation = ++whisperGeneration.current
    void queryFullscreenSpace().then((fullscreen) => {
      if (fullscreen || generation !== whisperGeneration.current) return
      setWhisper({ text: trimmed.slice(0, 48), taskId, deadline: nowSec() + durationMs / 1000 })
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setWhisper(null), durationMs)
    })
  }, [])

  const handleBubbleClick = () => {
    const taskId = whisper?.taskId
    clearWhisper()
    void sendBodyInteraction({
      kind: 'bubble_click',
      tier: 'surface',
      surfaceId: 'desktop:pet',
      zone: 'bubble',
      payload: taskId ? { taskId } : undefined,
    }).catch(() => {})
    void focusMainWindow()
  }

  return { whisper, showWhisper, clearWhisper, handleBubbleClick }
}

export function usePetSpeech(petRef: RefObject<Pet | null>, visibleWhisper: Whisper | null) {
  const spokenWhisper = useRef<Whisper | null>(null)
  useEffect(() => {
    const pet = petRef.current
    if (!pet || !visibleWhisper || spokenWhisper.current === visibleWhisper) return
    const sync = () => {
      if (document.hidden) {
        pet.stopSpeaking(nowSec())
      } else if (spokenWhisper.current !== visibleWhisper) {
        // A status may briefly replace the bubble. Don't replay a line on return.
        spokenWhisper.current = visibleWhisper
        pet.speak(visibleWhisper.text, nowSec(), visibleWhisper.deadline)
      }
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      pet.stopSpeaking(nowSec())
    }
  }, [petRef, visibleWhisper])
}
