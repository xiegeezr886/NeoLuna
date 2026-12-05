import type { ConsoleCheck, ObservationState, StorageState } from '../bridge'
import { t, type MessageKey } from '../i18n'
import { stamp } from './format'

/** A colour role: `data-tone` on an element picks it out of the palette. */
export type Tone = 'primary' | 'violet' | 'amber' | 'teal' | 'neutral' | 'success' | 'danger' | 'warning' | 'muted'

export const stateLabel: Record<ObservationState, MessageKey> = {
  online: 'state.online',
  offline: 'state.offline',
  unknown: 'state.unknown',
}
export const stateTone: Record<ObservationState, Tone> = { online: 'success', offline: 'danger', unknown: 'muted' }

/** The line under the state: when it was last seen so. */
export function stateNote(state: ObservationState, at: number | null): string {
  if (at !== null && state === 'online') return t('state.onlineAt', { time: stamp(at) })
  if (at !== null && state === 'offline') return t('state.offlineAt', { time: stamp(at) })
  return t('state.unknownAt')
}

export const storageLabel: Record<StorageState, MessageKey> = {
  ready: 'storage.ready',
  missing: 'storage.missing',
  unavailable: 'storage.unavailable',
}
export const storageTone: Record<StorageState, Tone> = { ready: 'success', missing: 'muted', unavailable: 'danger' }

export const tcpLabel: Record<ConsoleCheck['tcp'], MessageKey> = {
  reachable: 'check.tcp.reachable',
  unreachable: 'check.tcp.unreachable',
  skipped: 'check.tcp.skipped',
}
export const tcpTone: Record<ConsoleCheck['tcp'], Tone> = { reachable: 'success', unreachable: 'danger', skipped: 'muted' }
