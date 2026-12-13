import type { PetLane } from '../../../lib/pet-gateway'
import type { PetZone } from './whale'

export class Pet {
  mode: string
  since: number
  region: PetZone
  nextBlink: number
  press: { x: number; y: number; now: number; region: PetZone } | null
  lane: PetLane | null
  walk: { x: number; y: number; horizontalOnly: boolean; duration: number } | null
  events: Array<{ event: string; action?: string; id?: number; interrupted?: boolean }>
  gestures: {
    head: unknown
    gaze: unknown
    expression: unknown
    energy: unknown
    layers: string[]
    expire(now: number): void
  }
  rest: {
    wake: unknown
    lastActive: number
    wakeUp(now: number): void
    reset(now: number): void
  }
  tick(now: number, gazeX: number, gazeY: number): unknown
  pointer(
    x: number,
    y: number,
    inside: boolean,
    now: number,
    width: number,
    height: number,
    region?: PetZone | null,
  ): void
  down(x: number, y: number, now: number, region?: PetZone): void
  trackDrag(x: number, y: number, now: number): void
  up(now: number, cancel?: boolean): void
  stopWalking(now: number): void
  request(action: string, now: number, id?: number, options?: Record<string, unknown>): void
}
