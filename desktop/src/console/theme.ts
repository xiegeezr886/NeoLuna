import { computed, ref, watch } from 'vue'
import { stored } from './stored'

export type ThemeMode = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

const system = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
const systemDark = ref(system?.matches ?? false)
system?.addEventListener('change', event => (systemDark.value = event.matches))

export const themeMode = stored<ThemeMode>('theme', 'system', (value): value is ThemeMode =>
  value === 'system' || value === 'light' || value === 'dark',
)

/** What is drawn, once "follow the system" is resolved. */
export const theme = computed<Theme>(() =>
  themeMode.value === 'system' ? (systemDark.value ? 'dark' : 'light') : themeMode.value,
)

// Every colour keyed to the theme reads this attribute; the colour scheme makes
// scroll bars and form controls follow it.
watch(theme, value => (document.documentElement.dataset.theme = value), { immediate: true })

/**
 * Applies a theme change behind a circle that grows out of the button pressed,
 * with the browser's own view transition. Where there is none, or where the
 * operator asked for no motion, the change is simply made.
 */
export function reveal(event: MouseEvent, apply: () => void) {
  const start = (document as Document & { startViewTransition?: (change: () => void) => unknown }).startViewTransition
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!start || still) {
    apply()
    return
  }
  // The circle reaches the furthest corner from where the choice was made; a
  // keyboard's click has no position, so the button's own middle is used.
  const pressed = event.currentTarget as HTMLElement | null
  const box = pressed?.getBoundingClientRect()
  const x = event.clientX || (box ? box.left + box.width / 2 : innerWidth / 2)
  const y = event.clientY || (box ? box.top + box.height / 2 : innerHeight / 2)
  const root = document.documentElement
  root.style.setProperty('--vt-x', `${x}px`)
  root.style.setProperty('--vt-y', `${y}px`)
  root.style.setProperty('--vt-r', `${Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))}px`)
  start.call(document, apply)
}
