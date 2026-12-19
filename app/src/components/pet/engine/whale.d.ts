import type { PetPose } from './pose'

export type PetZone = 'crown' | 'leftFin' | 'rightFin' | 'leftCheek' | 'rightCheek' | 'tail' | 'body'

export interface PetDrawFn {
  (pose: Readonly<PetPose>, cursor: { x: number; y: number }, immediate?: boolean): boolean
  hitCursor: { x: number; y: number }
  region: (cursor: { x: number; y: number }, hover?: boolean) => PetZone
  pick: (pose: Readonly<PetPose>, cursor: { x: number; y: number }) => PetZone | null
  dispose: () => void
}

export function createWhale(canvas: HTMLCanvasElement, options?: { antialias?: boolean }): Promise<PetDrawFn>
