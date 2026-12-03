import * as React from 'react'
import { isWhaleUri, parseWhaleUri, type WhaleAddress } from '../../../host/protocol/whale-uri.mjs'

export { isWhaleUri, parseWhaleUri, type WhaleAddress }

/** Opens a whale:// address in the App; rendered links stay inert when no provider is mounted (e.g. SSR tests). */
const WhaleNavContext = React.createContext<((uri: string) => void) | null>(null)

export const WhaleNavProvider = WhaleNavContext.Provider

export function useWhaleNav() {
  return React.useContext(WhaleNavContext)
}
