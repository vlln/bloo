export interface AppViewDescriptor {
  readonly id: 'chat' | 'feed' | 'goals' | 'files' | 'notes' | 'memory' | 'agents' | 'settings'
  readonly label: string
  readonly uri: string
  readonly shortcut: string
  readonly optional?: boolean
  readonly doc: string
}

export type SettingsCategoryId = 'appearance' | 'channels' | 'capabilities'
export type SettingsSubViewId = 'root' | 'pet' | 'feishu'

export interface SettingsEntryDescriptor {
  readonly id: string
  readonly uri: string
  readonly category: SettingsCategoryId
  readonly subView: SettingsSubViewId
  readonly highlightItem?: 'vault' | 'mcp' | 'models'
  readonly label: string
  readonly doc: string
}

export declare const APP_VIEWS: readonly AppViewDescriptor[]
export declare const SETTINGS_MAP: readonly SettingsEntryDescriptor[]
export declare const VALID_APP_URIS: ReadonlySet<string>

export declare function resolveSettingsTarget(address: {
  kind?: string
  id?: string | null
  path?: string[] | null
} | null | undefined): {
  category: SettingsCategoryId
  subView: SettingsSubViewId
  highlightItem: 'vault' | 'mcp' | 'models' | null
}
