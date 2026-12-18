import { laneToPetGeometry, movePetWindow, type PetLane } from '../../lib/pet-gateway'
import type { Pet } from './engine/pet.js'
import { nowSec } from './pet-runtime'

// Own the single in-flight move and the geometry timer for one canvas lifetime.
export function createWindowMotion(pet: Pet, reportGeometry: () => void) {
  let disposed = false
  let moving = false
  let refreshLane = false
  let nextLaneQuery = 0
  let lastGeometryKey = ''
  let geometryTimer: number | null = null
  const reportLaneGeometry = (lane: PetLane, immediate = false) => {
    const key = JSON.stringify(laneToPetGeometry(lane))
    if (geometryTimer !== null) window.clearTimeout(geometryTimer)
    if (key === lastGeometryKey) return
    const flush = () => {
      if (disposed) return
      lastGeometryKey = key
      reportGeometry()
    }
    if (immediate) {
      geometryTimer = null
      flush()
    } else {
      geometryTimer = window.setTimeout(flush, 280)
    }
  }

  const syncWindowMove = (anchor: [number, number] | null, destination: [number, number] | null, horizontalOnly: boolean) => {
    if (moving) return
    nextLaneQuery = nowSec() + 0.5
    moving = true
    void movePetWindow({ anchor, destination, horizontalOnly })
      .then((lane) => {
        if (disposed) return
        pet.lane = lane
        if (lane) {
          // Report immediately on first lane query, debounced after drags/walks settle.
          reportLaneGeometry(lane, destination === null && anchor === null && !lastGeometryKey)
        }
      })
      .finally(() => {
        moving = false
      })
  }

  const refresh = () => { refreshLane = true }
  window.addEventListener('resize', refresh)

  return {
    start() {
      syncWindowMove(null, null, false)
    },
    refresh,
    update(time: number, previousMode: string) {
      if (previousMode === 'drag' && pet.mode !== 'drag') refreshLane = true
      if (pet.mode === 'drag' && pet.press) {
        syncWindowMove([pet.press.x, pet.press.y], null, false)
      } else if (pet.walk) {
        syncWindowMove(null, [pet.walk.x, pet.walk.y], pet.walk.horizontalOnly)
      } else if (!moving && (refreshLane || (!pet.lane && time >= nextLaneQuery))) {
        refreshLane = false
        syncWindowMove(null, null, false)
      }
    },
    dispose() {
      disposed = true
      if (geometryTimer) window.clearTimeout(geometryTimer)
      window.removeEventListener('resize', refresh)
    },
  }
}
