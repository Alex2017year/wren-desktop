import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Hud } from './components/Hud'
import './styles.css'

const isHud = window.location.hash === '#hud'
if (isHud) document.body.classList.add('hud-body')

createRoot(document.getElementById('root')!).render(<StrictMode>{isHud ? <Hud /> : <App />}</StrictMode>)
