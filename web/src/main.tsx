import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
// Astryx first so the app's own index.css still wins where they overlap.
import '@astryxdesign/core/reset.css'
import '@astryxdesign/core/astryx.css'
import { Theme } from '@astryxdesign/core/theme'
import { themes, defaultThemeSlug } from './astryx-themes'
import '@fontsource-variable/archivo/wdth.css'
import './index.css'
import App from './App.tsx'

type Mode = 'light' | 'dark'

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
      <App theme={mode} onToggleTheme={toggle} />
    </Theme>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
