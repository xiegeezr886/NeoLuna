import type { ConsoleEvent, EventType } from '../bridge'
import { t, type MessageKey } from '../i18n'
import type { IconName } from './icons'
import type { Tone } from './labels'

/** The event types as the log groups them: "other" is what the gateway itself reports. */
export type Category = 'all' | 'message' | 'request' | 'notice' | 'diagnostic' | 'other'

export const categories: readonly { id: Category; label: MessageKey; types: readonly EventType[] }[] = [
  { id: 'all', label: 'filter.all', types: ['message', 'notice', 'request', 'event', 'diagnostic'] },
  { id: 'message', label: 'filter.message', types: ['message'] },
  { id: 'request', label: 'filter.request', types: ['request'] },
  { id: 'notice', label: 'filter.notice', types: ['notice'] },
  { id: 'diagnostic', label: 'filter.diagnostic', types: ['diagnostic'] },
  { id: 'other', label: 'filter.other', types: ['event'] },
]

export function inCategory(event: ConsoleEvent, category: Category): boolean {
  return categories.find(group => group.id === category)?.types.includes(event.type) ?? true
}

export const toneOf: Record<EventType, Tone> = {
  message: 'primary',
  notice: 'violet',
  request: 'amber',
  event: 'teal',
  diagnostic: 'neutral',
}
export const iconOf: Record<EventType, IconName> = {
  message: 'message-circle',
  notice: 'bell',
  request: 'user-plus',
  event: 'network',
  diagnostic: 'stethoscope',
}

const titles: Record<EventType, MessageKey> = {
  message: 'ev.message',
  notice: 'ev.notice',
  request: 'ev.request',
  event: 'ev.event',
  diagnostic: 'ev.diagnostic',
}

export function titleOf(event: ConsoleEvent): string {
  if (event.type === 'message' && event.scene === 'group') return t('ev.message.group')
  if (event.type === 'message' && event.scene === 'private') return t('ev.message.private')
  return t(titles[event.type])
}

export interface Chip {
  text: string
  /** `null` for plain text. */
  tone: Tone | null
}

/** The small labels under a title: which message, and whether it was delivered. */
export function chipsOf(event: ConsoleEvent): Chip[] {
  const chips: Chip[] = []
  if (event.messageId !== null) chips.push({ text: t('chip.message', { id: event.messageId }), tone: null })
  if (event.written === true) {
    // That a notice went out needs no saying; whether a message did is the point.
    if (event.type !== 'notice') chips.push({ text: t('chip.written'), tone: 'success' })
  } else if (event.written === false) chips.push({ text: t('chip.pending'), tone: 'amber' })
  else chips.push({ text: t('chip.diagnostic'), tone: 'neutral' })
  return chips
}

/** `刚刚`, `3 小时前`, `2 天前`. */
export function relative(ms: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - ms) / 60000))
  if (minutes < 1) return t('rel.now')
  if (minutes < 60) return t('rel.minutes', { n: minutes })
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? t('rel.hours', { n: hours }) : t('rel.days', { n: Math.floor(hours / 24) })
}
