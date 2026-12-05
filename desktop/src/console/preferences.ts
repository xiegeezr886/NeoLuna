import { computed, ref } from 'vue'
import { isPage, pages, type PageId } from './navigation'
import { stored } from './stored'

/** How often the console server is read again; 0 is only by hand. */
export const REFRESH_CHOICES = [0, 5000, 15000, 30000] as const
const refreshValues: readonly number[] = REFRESH_CHOICES
export const refreshMs = stored<number>('refresh', 5000, value => typeof value === 'number' && refreshValues.includes(value))

/** How many hours the traffic chart shows. */
export type Range = 6 | 12 | 24
export const range = stored<Range>('range', 24, (value): value is Range => value === 6 || value === 12 || value === 24)

/** The sidebar stands beside the page, open by default. Unpinned, it is an icon rail that opens on hover. */
export const pinned = stored<boolean>('pinned', true, (value): value is boolean => typeof value === 'boolean')

export interface Navigation {
  order: PageId[]
  hidden: PageId[]
}
const defaultNavigation = (): Navigation => ({ order: pages.map(page => page.id), hidden: [] })
export const navigation = stored<Navigation>('nav', defaultNavigation(), (value): value is Navigation => {
  if (!value || typeof value !== 'object') return false
  const { order, hidden } = value as Partial<Navigation>
  return (
    Array.isArray(order) &&
    Array.isArray(hidden) &&
    order.length === pages.length &&
    new Set(order).size === pages.length &&
    order.every(isPage) &&
    hidden.every(isPage)
  )
})

// For as long as the window is open.
/** The page alone, without sidebar and top bar. */
export const presenting = ref(false)
/** The sidebar is out: an icon rail opened by hover, or on a narrow window the menu. */
export const navOpen = ref(false)
export const editingNavigation = ref(false)

const media = typeof matchMedia === 'function' ? matchMedia('(max-width: 900px)') : null
/** Too narrow for a sidebar beside the page. */
export const narrow = ref(media?.matches ?? false)
media?.addEventListener('change', event => (narrow.value = event.matches))

/** The sidebar is only the icon rail while it is neither pinned nor peeking open; editing its order forces it open. */
export const collapsed = computed(() => !pinned.value && !narrow.value && !navOpen.value && !editingNavigation.value)

