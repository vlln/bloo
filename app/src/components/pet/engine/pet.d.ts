import type { PetLane } from '../../../lib/pet-gateway'
import type { PetZone } from './whale'
import type { PetPose } from './pose'

export class Pet {
  quiet: boolean
  reducedMotion: boolean
  drawRate(now: number, cursorMoved: boolean): number
  setQuiet(quiet: boolean, now: number): void
  speak(text: string, now: number, deadline: number): void
  stopSpeaking(now: number): void
  mode: string
  since: number
  region: PetZone
  nextBlink: number
  readonly press: Readonly<{ x: number; y: number; now: number; region: PetZone }> | null
  lane: PetLane | null
  walk: { x: number; y: number; horizontalOnly: boolean; duration: number } | null
  gestures: {
    head: unknown
    gaze: unknown
    expression: unknown
    energy: unknown
    tail: unknown
    layers: string[]
    expire(now: number): void
  }
  rest: {
    wake: unknown
    lastActive: number
    attend(now: number): void
    reset(now: number): void
  }
  tick(now: number, gazeX: number, gazeY: number): PetPose
  present(): void
  pointer(
    x: number,
    y: number,
    inside: boolean,
    now: number,
    width: number,
    height: number,
    region?: PetZone | null,
  ): PetZone | undefined
  down(x: number, y: number, now: number, region?: PetZone): void
  trackDrag(x: number, y: number, now: number): void
  up(now: number, cancel?: boolean): PetZone | null
  stopWalking(now: number): void
  cancelPending(): void
  request(action: string, now: number, id?: number, options?: Record<string, unknown>): void
}
