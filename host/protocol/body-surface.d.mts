export type BodyCueCategory =
  | 'greet'
  | 'ack'
  | 'alert'
  | 'celebrate'
  | 'emotion'
  | 'move'
  | 'point'
  | 'gaze'
  | 'reject'
  | 'body'

export interface BodyCueCapability {
  readonly name: string
  readonly category: BodyCueCategory
  readonly channel: string
  readonly description: string
}

export interface DesktopPetBodyCapabilities {
  readonly coreStates: readonly ('idle' | 'working' | 'waiting_user' | 'dnd')[]
  readonly extendedActivities: readonly string[]
  readonly supportedMoods: readonly string[]
  readonly supportsWhisper: boolean
  readonly supportedCues: readonly BodyCueCapability[]
  readonly supportedInteractions: readonly string[]
  readonly interactionZones: readonly string[]
}

export const DESKTOP_PET_BODY_CAPABILITIES: DesktopPetBodyCapabilities
