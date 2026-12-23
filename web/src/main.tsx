import { lazy, StrictMode, Suspense, useState } from 'react'
import { createRoot } from 'react-dom/client'
// Astryx first so the app's own index.css still wins where they overlap.
import '@astryxdesign/core/reset.css'
import '@astryxdesign/core/astryx.css'
import { Theme } from '@astryxdesign/core/theme'
import { themes, defaultThemeSlug } from './astryx-themes'
import '@fontsource-variable/archivo/wdth.css'
import './index.css'
import Home from './Home'
import { APPLICATION_DESIGN_PATH, changesDesign, SYSTEM_DESIGN_PATH, systemDesignURL } from './navigation'

type Mode = 'light' | 'dark'
const SystemDesign = lazy(() => import('./App'))
const ApplicationDesign = lazy(() => import('./ApplicationDesign'))
const designURL = systemDesignURL(location)
const isApplicationDesign = location.pathname === APPLICATION_DESIGN_PATH

if (designURL) {
  if (location.pathname !== SYSTEM_DESIGN_PATH) history.replaceState(history.state, '', designURL)
  document.title = 'System Design | Headroom'
}
if (isApplicationDesign) document.title = 'Application Design | Headroom'

// A share link pasted into an open tab changes only the hash, so the browser keeps the page as it is.
window.addEventListener('hashchange', (e) => {
  if (changesDesign(e.oldURL, e.newURL)) location.reload()
})

// Theme owns <html data-theme>; index.html sets it before first paint.
function Root() {
  const [mode, setMode] = useState<Mode>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'))
  const toggle = () => {
    const next = mode === 'light' ? 'dark' : 'light'
    localStorage.setItem('headroom:theme', next)
    setMode(next)
  }
  return (
    <Theme theme={themes[defaultThemeSlug]} mode={mode}>
      {designURL || isApplicationDesign ? (
        <Suspense fallback={<main className="boot">Loading workspace…</main>}>
          {isApplicationDesign ? <ApplicationDesign theme={mode} onToggleTheme={toggle} /> :
            <SystemDesign theme={mode} onToggleTheme={toggle} />}
        </Suspense>
      ) : (
        <Home theme={mode} onToggleTheme={toggle} />
      )}
    </Theme>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
