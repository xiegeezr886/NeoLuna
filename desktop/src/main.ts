import { createApp } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import App from './App.vue'
import QrApp from './QrApp.vue'
import { locale } from './i18n'
import './console/theme'
import './console/scroll'
import './style.css'
import './console/console.css'

// One bundle, two windows. The QR window is told apart by its label, so the
// page needs neither routing nor a query string. Without the shell (the Vite
// preview in a plain browser) both pages render with no data, and `#qr` picks
// the QR window's page.
const native = '__TAURI_INTERNALS__' in window
const label = native ? getCurrentWindow().label : location.hash === '#qr' ? 'qr' : 'main'

document.documentElement.lang = locale
;(label === 'qr' ? createApp(QrApp) : createApp(App)).mount('#app')
