import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Hud } from './components/Hud'
import { VoiceBar } from './components/VoiceBar'
import { CompanionOverlay } from './components/CompanionOverlay'
import './styles.css'

const view = window.location.hash.slice(1)
if (view === 'hud' || view === 'voice' || view === 'companion') {
  document.body.classList.add('hud-body')
  document.documentElement.classList.add('overlay-root')
}

function Root(): React.JSX.Element {
  if (view === 'hud') return <Hud />
  if (view === 'voice') return <VoiceBar />
  if (view === 'companion') return <CompanionOverlay />
  return <App />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
)
