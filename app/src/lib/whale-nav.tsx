import * as React from 'react'
import { formatWhaleUri, isWhaleUri, parseWhaleUri, type WhaleAddress } from '../../../host/protocol/whale-uri.mjs'

export { formatWhaleUri, isWhaleUri, parseWhaleUri, type WhaleAddress }

/** Opens an in-app target (whale:// address or local path); rendered links stay inert when no provider is mounted (e.g. SSR tests). */
const WhaleNavContext = React.createContext<((uri: string) => void) | null>(null)

export const WhaleNavProvider = WhaleNavContext.Provider

export function useWhaleNav() {
  return React.useContext(WhaleNavContext)
}
