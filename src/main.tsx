import './styles/fonts.css'
import '@fontsource-variable/geist/wght.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import './styles/tokens.css'
import './styles/app.css'
import './styles/admin-navigation.css'
import './styles/components.css'
import './styles/pages-nav.css'
import './styles/pages-expiry.css'
import './styles/pages-shares.css'
import './styles/pages-apps.css'
import './styles/pages-adminshares.css'
import './styles/pages-users.css'
import './styles/pages-admin.css'
import './styles/pages-catalog.css'
import './styles/pages-delivery.css'
import './styles/pages-system.css'
import './styles/pages-tickets.css'
import './styles/pages-kb.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

import './styles/user-shell.css'
import './styles/pages-user-d.css'
import './styles/pages-plans-me.css'

import './styles/controls.css'
import './styles/content-ui.css'
import './styles/timeline.css'

import './styles/admin-desktop.css'
