export type PetZone = 'crown' | 'leftFin' | 'rightFin' | 'leftCheek' | 'rightCheek' | 'body'

export interface PetDrawFn {
  (pose: unknown, cursor: { x: number; y: number }, immediate?: boolean): boolean
  hitCursor: { x: number; y: number }
  region: (cursor: { x: number; y: number }) => PetZone
  dispose: () => void
}

export function createWhale(canvas: HTMLCanvasElement): Promise<PetDrawFn>
