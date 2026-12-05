import { ref, watch, type Ref } from 'vue'

// What the app remembers between starts lives in the WebView2 profile, which
// the shell keeps with NeoLuna's other data. The web console's own preferences
// are another program's and are not read.
const PREFIX = 'neoluna.desktop.'

function read<T>(name: string, fallback: T, accepts: (value: unknown) => boolean): T {
  try {
    const raw = localStorage.getItem(PREFIX + name)
    if (raw !== null) {
      const value: unknown = JSON.parse(raw)
      if (accepts(value)) return value as T
    }
  } catch {
    // No storage, or a value in a shape this version does not know: the default.
  }
  return fallback
}

/** A piece of state that is written down whenever it changes. */
export function stored<T>(name: string, fallback: T, accepts: (value: unknown) => boolean): Ref<T> {
  const state = ref(read(name, fallback, accepts)) as Ref<T>
  watch(state, value => {
    try {
      localStorage.setItem(PREFIX + name, JSON.stringify(value))
    } catch {
      // Not remembered; in effect until the window closes.
    }
  })
  return state
}
