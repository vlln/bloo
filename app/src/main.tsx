/// <reference types="vite/client" />
import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { IconContext } from '@phosphor-icons/react'
import './styles/index.css'
import { App } from './App'
import { AppErrorBoundary } from './components/ui/view-state'
import { isTauriRuntime, openExternalTarget } from './lib/gateway'
import { UiShowcase } from './components/dev/UiShowcase'

// DEV-only: the conditional keeps the promo stage out of production bundles.
const PromoStage = import.meta.env.DEV
  ? lazy(() => import('./components/dev/PromoStage').then((m) => ({ default: m.PromoStage })))
  : () => null

const PetSurfaceApp = lazy(() =>
  import('./components/pet/PetSurfaceApp').then((m) => ({ default: m.PetSurfaceApp })),
)

const QuickCaptureApp = lazy(() =>
  import('./components/quick/QuickCaptureApp').then((m) => ({ default: m.QuickCaptureApp })),
)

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
if (surface === 'pet' || surface === 'quick') {
  document.documentElement.dataset.surface = surface
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <IconContext.Provider value={{ weight: 'regular' }}>
      <AppErrorBoundary>
        {surface === 'pet' ? (
          <Suspense fallback={null}>
            <PetSurfaceApp />
          </Suspense>
        ) : surface === 'quick' ? (
          <Suspense fallback={null}>
            <QuickCaptureApp />
          </Suspense>
        ) : import.meta.env.DEV && surface === 'showcase' ? (
          <UiShowcase />
        ) : import.meta.env.DEV && surface === 'promo' ? (
          <Suspense fallback={null}>
            <PromoStage />
          </Suspense>
        ) : (
          <App />
        )}
      </AppErrorBoundary>
    </IconContext.Provider>
  </StrictMode>,
)
