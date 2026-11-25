/// <reference types="vite/client" />
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/index.css'
import { App } from './App'
import { PetSurfaceApp } from './components/pet/PetSurfaceApp'
import { PetStudioApp } from './components/pet/PetStudioApp'
import { UiShowcase } from './components/dev/UiShowcase'

const surface = new URLSearchParams(window.location.search).get('surface')
if (surface === 'pet') {
  document.documentElement.dataset.surface = 'pet'
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {surface === 'pet' ? (
      <PetSurfaceApp />
    ) : import.meta.env.DEV && surface === 'pet-studio' ? (
      <PetStudioApp />
    ) : import.meta.env.DEV && surface === 'showcase' ? (
      <UiShowcase />
    ) : (
      <App />
    )}
  </StrictMode>,
)
