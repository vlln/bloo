/// <reference types="vite/client" />
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { IconContext } from '@phosphor-icons/react'
import './styles/index.css'
import { App } from './App'
import { isTauriRuntime, openExternalTarget } from './lib/gateway'
import { PetSurfaceApp } from './components/pet/PetSurfaceApp'
import { PetStudioApp } from './components/pet/PetStudioApp'
import { UiShowcase } from './components/dev/UiShowcase'

// Tauri WKWebView ignores `<a target="_blank">`; intercept all external http(s) links
// globally and delegate them to the OS default browser via `open_path`.
if (typeof document !== 'undefined') {
  document.addEventListener('click', (event) => {
    if (!isTauriRuntime()) return
    const target = event.target as HTMLElement | null
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!anchor) return
    const href = anchor.getAttribute('href')?.trim() || ''
    if (!/^https?:\/\//i.test(href)) return
    event.preventDefault()
    void openExternalTarget(href)
  })
}

const surface = new URLSearchParams(window.location.search).get('surface')
if (surface === 'pet') {
  document.documentElement.dataset.surface = 'pet'
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <IconContext.Provider value={{ weight: 'regular' }}>
      {surface === 'pet' ? (
        <PetSurfaceApp />
      ) : import.meta.env.DEV && surface === 'pet-studio' ? (
        <PetStudioApp />
      ) : import.meta.env.DEV && surface === 'showcase' ? (
        <UiShowcase />
      ) : (
        <App />
      )}
    </IconContext.Provider>
  </StrictMode>,
)
