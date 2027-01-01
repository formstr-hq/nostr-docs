import './index.css'
import { isDesktopApp } from './lib/storage/desktop'
import { initStorage } from './lib/storage/kv'
import { preloadDraft } from './lib/draftStore'

// The desktop app loads what this device stores from its files first: the signer reads its accounts as soon as
// its module loads, so the app is imported only after that (on the website this returns at once).
async function start(): Promise<void> {
  try {
    await initStorage()
    await preloadDraft()
  } catch (error) {
    // Desktop only. Starting anyway would keep accounts in the web view instead of the app's files.
    console.error("Could not open this device's storage.", error)
    const root = document.getElementById('root')!
    root.textContent = `Formstr Pages couldn't open the files it keeps on this computer: ${
      error instanceof Error ? error.message : String(error)
    }. Close the app and open it again.`
    root.style.cssText = 'padding: 48px; font: 16px/1.5 system-ui, sans-serif; max-width: 640px'
    return
  }

  const [{ StrictMode }, { createRoot }, { default: App }, { registerMediaWorker }] = await Promise.all([
    import('react'),
    import('react-dom/client'),
    import('./App.tsx'),
    import('./utils/mediaStream'),
  ])

  // Streams big encrypted videos a slice at a time (see public/sw.js).
  if (document.readyState === 'complete') void registerMediaWorker()
  else window.addEventListener('load', () => void registerMediaWorker())

  if (isDesktopApp()) document.documentElement.dataset.desktop = 'true'
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void start()
