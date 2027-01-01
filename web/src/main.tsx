import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from '@/App'
import { AppProviders } from '@/components/shared/AppProviders'
import PageViews from '@/components/shared/PageViews'
import './index.css'
import { applyBrand, applyColorTheme } from '@/lib/colorTheme'

// Before the first paint, so a theme never flashes Lunal's colors first.
applyColorTheme()
applyBrand()

// The browser tab says so while you're on another one.
const title = document.title
const nameTab = () => {
  document.title = document.hidden ? 'Lunal is waiting' : title
}
document.addEventListener('visibilitychange', nameTab)
// Back from the browser's page cache.
window.addEventListener('pageshow', nameTab)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <PageViews />
      <AppProviders>
        <App />
      </AppProviders>
    </BrowserRouter>
  </StrictMode>,
)
