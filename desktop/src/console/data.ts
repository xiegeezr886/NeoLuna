import { reactive } from 'vue'
import {
  actions as readActions,
  check as readCheck,
  overview as readOverview,
  type ConsoleAction,
  type ConsoleCheck,
  type ConsoleOverview,
} from '../bridge'

// Everything the pages show. The shell says whether the console server is
// there; what it answers is read through the shell, as often as the preference
// says. A read that fails leaves the previous data in place and says so.
export const store = reactive({
  overview: null as ConsoleOverview | null,
  actions: [] as ConsoleAction[],
  check: null as ConsoleCheck | null,
  /** The self-check was run in this window: its three answers are shown. */
  checked: false,
  interrupted: false,
  reading: false,
  checking: false,
  /** For relative times, between reads. */
  now: Date.now(),
})

let pending: Promise<void> | null = null

/** Reads the console server again. The action catalog comes with it only when asked. */
export function refresh(catalog = false): Promise<void> {
  if (pending) return pending
  store.reading = true
  const reads: Promise<unknown>[] = [
    readOverview().then(
      value => {
        store.overview = value
        store.interrupted = false
      },
      () => {
        store.interrupted = true
      },
    ),
  ]
  if (catalog) reads.push(readActions().then(value => (store.actions = value), () => undefined))
  // The self-check may wait for a port that does not answer; it holds up nothing.
  void readCheck().then(value => (store.check = value), () => undefined)
  pending = Promise.all(reads)
    .then(() => undefined)
    .finally(() => {
      store.reading = false
      pending = null
    })
  return pending
}

/** "运行连接自检": reads the self-check now and shows its answers. */
export function runCheck(): Promise<void> {
  store.checking = true
  return readCheck()
    .then(
      value => {
        store.check = value
        store.checked = true
      },
      () => undefined,
    )
    .finally(() => (store.checking = false))
}
