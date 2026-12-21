import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { registerMediaWorker } from './utils/mediaStream'

// Streams big encrypted videos a slice at a time (see public/sw.js).
window.addEventListener('load', () => void registerMediaWorker())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
