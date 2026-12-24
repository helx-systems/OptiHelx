import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Fuentes self-hosted: la app corre offline, un @import a Google Fonts no
// resuelve y ademas bloqueaba el render con dos round-trips externos.
import '@fontsource/space-grotesk/500.css'
import '@fontsource/space-grotesk/600.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/700.css'
import '@fontsource-variable/jetbrains-mono'
import './index.css'
import { language, startLanguage } from './lib/i18n.js'

// Un JSON por idioma: agregar uno es agregar el archivo.
const dicts = Object.fromEntries(Object.entries(import.meta.glob('../../locales/*.json', { eager: true, import: 'default' }))
  .map(([path, dict]) => [path.match(/([\w-]+)\.json$/)[1], dict]))
startLanguage(dicts)
document.documentElement.lang = language()

// Despues de elegir el idioma: los modulos de la app ya traducen al cargarse.
const { default: App } = await import('./App.jsx')

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
