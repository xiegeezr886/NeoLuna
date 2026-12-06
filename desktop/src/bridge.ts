import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Phase } from './i18n'

/** What the window's close button does. `ask` shows the dialog. */
export type CloseMode = 'ask' | 'tray' | 'quit'

/** What `/api/qr` of the console server reports, plus the phase the shell adds. */
export interface QrState {
  present: boolean
  since: number | null
  challenge: boolean
  deadline_at: number | null
  /** A PNG data URL. The page never learns the file's path. */
  image: string | null
  phase: 'scanning' | 'checking' | 'confirmed' | 'expired'
}

export interface DesktopStatus {
  phase: Phase
  /** The console server's own last output, when it refused to start. */
  detail: string | null
  port: number
  console_url: string | null
  close_to_tray: boolean
  /** What the close button does: ask, go to the tray, or quit. */
  close_mode: CloseMode
  minimize_to_tray: boolean
  qr_sound: boolean
  version: string
}

export type ObservationState = 'online' | 'offline' | 'unknown'
export type StorageState = 'ready' | 'missing' | 'unavailable'
export type EventType = 'message' | 'notice' | 'request' | 'event' | 'diagnostic'

/** One line of the event log: what kind of event it was, never what it said. */
export interface ConsoleEvent {
  key: string
  /** Seconds since the epoch. */
  time: number
  type: EventType
  scene: 'group' | 'private' | null
  messageId: number | null
  /** Whether it was written to the OneBot connection; `null` where that does not apply. */
  written: boolean | null
}

/** `/api/overview`: everything the console server knows, which is counts and metadata. */
export interface ConsoleOverview {
  version: string
  at: number
  backend: string
  /** Masked: four dots and the last four digits. */
  account: string
  observation: { state: ObservationState; at: number | null }
  storage: StorageState
  /** `null` until the message database can be read. */
  totals: { received: number; pending: number; requests: number; actions: number } | null
  /** Twenty-four hours, oldest first; `at` is where the hour starts, in milliseconds. */
  buckets: { at: number; count: number }[]
  events: ConsoleEvent[]
  maxEvents: number
}

export interface ConsoleAction {
  name: string
  mode: 'read' | 'write'
  params: { name: string; required: boolean }[]
}

/** `/api/check`: the self-check of the node page. */
export interface ConsoleCheck {
  tcp: 'reachable' | 'unreachable' | 'skipped'
  storage: StorageState
  state: ObservationState
  at: number
}

// Every request to the console server goes through the shell: the server
// refuses callers that are not its own page, and what the shell passes on is
// listed in Rust. Nothing here can write to the gateway.
export const status = () => invoke<DesktopStatus>('desktop_status')
export const retry = () => invoke<void>('desktop_retry')
export const hideToTray = () => invoke<void>('desktop_hide')
export const exitApp = () => invoke<void>('desktop_exit')
/** The answer from the close dialog; `remember` stops the question next time. */
export const closeChoice = (mode: CloseMode, remember: boolean) =>
  invoke<void>('desktop_close_choice', { mode, remember })
/** What the close button should do from now on; `ask` brings the dialog back. */
export const setCloseMode = (mode: CloseMode) => invoke<void>('desktop_set_close_mode', { mode })
export const currentQr = () => invoke<QrState>('qr_current')
export const overview = () => invoke<ConsoleOverview>('console_overview')
export const actions = () => invoke<ConsoleAction[]>('console_actions')
export const check = () => invoke<ConsoleCheck>('console_check')
/** Writes the events under `data/desktop/exports/` and returns the file's path. */
export const exportEvents = (name: string, json: string) => invoke<string>('console_export_events', { name, json })

/** `handler` runs again whenever the shell polls a change. */
export const onQrState = (handler: (state: QrState) => void): Promise<UnlistenFn> =>
  listen<QrState>('qr://state', event => handler(event.payload))

/** The window's close button was pressed and the shell is asking what to do. */
export const onCloseAsked = (handler: () => void): Promise<UnlistenFn> =>
  listen('desktop://close-asked', () => handler())

export const closeWindow = () => getCurrentWindow().close()
