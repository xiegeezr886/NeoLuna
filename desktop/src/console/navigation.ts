import type { MessageKey } from '../i18n'
import type { IconName } from './icons'

export type PageId = 'overview' | 'node' | 'logs' | 'actions' | 'settings'

export interface Page {
  id: PageId
  /** Where the page lives in the window's history. */
  hash: string
  icon: IconName
  title: MessageKey
  subtitle: MessageKey
  /** Part of every navigation: it cannot be hidden. */
  always: boolean
}

/** The console's pages, in the order its navigation lists them. */
export const pages: readonly Page[] = [
  { id: 'overview', hash: '#/', icon: 'layout-dashboard', title: 'nav.overview', subtitle: 'nav.overview.sub', always: true },
  { id: 'node', hash: '#/config', icon: 'server', title: 'nav.node', subtitle: 'nav.node.sub', always: false },
  { id: 'logs', hash: '#/logs', icon: 'scroll-text', title: 'nav.logs', subtitle: 'nav.logs.sub', always: false },
  { id: 'actions', hash: '#/debug', icon: 'braces', title: 'nav.actions', subtitle: 'nav.actions.sub', always: false },
  { id: 'settings', hash: '#/settings', icon: 'sliders-horizontal', title: 'nav.settings', subtitle: 'nav.settings.sub', always: true },
]

export function page(id: PageId): Page {
  return pages.find(candidate => candidate.id === id) ?? pages[0]
}

export function isPage(value: unknown): value is PageId {
  return pages.some(candidate => candidate.id === value)
}

/** The page a hash names; anything else is the overview. */
export function pageForHash(hash: string): PageId {
  return pages.find(candidate => candidate.hash === hash)?.id ?? 'overview'
}
