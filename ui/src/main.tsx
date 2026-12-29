import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-600.css'
import 'dockview-react/dist/styles/dockview.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import * as store from './store'
import { call } from './backend'
import { errText, setZone } from './lib/format'
import { loadSize } from './lib/size'

// Both are asked for before the first picture, so that it neither jumps nor shows wrong times. If the
// backend does not answer, `boot` says so.
const zone = call('app.zone').then(setZone, () => {})
void Promise.all([zone, loadSize().catch(() => {})]).then(() => {
  createRoot(document.getElementById('root')!).render(<App />)
  // Handle for the end-to-end tests and for poking at state from devtools.
  Object.assign(window, { studio: { ...store, call } })
  store.boot().catch((e) => store.toast('error', errText(e)))
})
