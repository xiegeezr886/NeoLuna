<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { t, type MessageKey } from '../../i18n'
import { store } from '../data'
import { stateLabel, stateTone } from '../labels'
import { page, pages, type PageId } from '../navigation'
import { collapsed, editingNavigation, narrow, navOpen, navigation, pinned } from '../preferences'
import type { IconName } from '../icons'
import Icon from './Icon.vue'
import logo from '../../assets/logo.svg?url'

// The navigation. Pinned it stands beside the page; otherwise it is an icon
// rail that opens beside the page on hover, and on a narrow window the top
// bar's menu button brings it over. "Edit navigation" lets sections be dragged
// into another order or hidden; the overview and the settings cannot be.
const props = defineProps<{ current: PageId; version: string }>()
const emit = defineEmits<{ navigate: [] }>()

const hidden = computed(() => new Set(navigation.value.hidden))

// The pages in their saved order. One the saved order does not name, because
// it was added since, goes last.
const ordered = computed<PageId[]>(() => {
  const order = navigation.value.order.filter(id => pages.some(candidate => candidate.id === id))
  for (const candidate of pages) if (!order.includes(candidate.id)) order.push(candidate.id)
  return order
})
// While editing, a hidden page is listed too, so that it can be brought back.
const listed = computed(() => ordered.value.filter(id => editingNavigation.value || !hidden.value.has(id)))

function setHidden(id: PageId, value: boolean) {
  const next = new Set(navigation.value.hidden)
  if (value) next.add(id)
  else next.delete(id)
  navigation.value = { order: navigation.value.order, hidden: [...next] }
}

function togglePin() {
  pinned.value = !pinned.value
}
const pinLabel = computed<MessageKey>(() => (pinned.value ? 'nav.unpin' : 'nav.pin'))

function finishEditing() {
  editingNavigation.value = false
}

// Only the rail opens by hover. A menu opened by hand stays until it is left
// some other way, and so does the editing view.
function hover(entering: boolean) {
  if (!pinned.value && !narrow.value && !editingNavigation.value) navOpen.value = entering
}

// So does a keyboard focus, which would otherwise move through links it cannot
// see. A click's focus must not: it lingers after the pointer has gone, and the
// rail would stay open.
function focusIn(event: FocusEvent) {
  if (pinned.value || narrow.value || editingNavigation.value) return
  if ((event.target as HTMLElement | null)?.matches(':focus-visible')) navOpen.value = true
}
function focusOut(event: FocusEvent) {
  if (pinned.value || narrow.value || editingNavigation.value) return
  const into = event.relatedTarget as Node | null
  if (into && (event.currentTarget as HTMLElement).contains(into)) return
  navOpen.value = false
}

// The highlight for the current page: one element that moves from item to item,
// so it glides instead of blinking. Where the item is, only the browser knows.
const nav = ref<HTMLElement | null>(null)
const highlight = ref({ x: 0, y: 0, width: 0, height: 0, shown: false })
// The first placing is not a move: the highlight is simply there.
const settled = ref(false)
const style = computed(() => ({
  transform: `translate(${highlight.value.x}px, ${highlight.value.y}px)`,
  width: `${highlight.value.width}px`,
  height: `${highlight.value.height}px`,
}))

function place() {
  const list = nav.value
  const item = list?.querySelector<HTMLElement>('.nav-item[aria-current="page"]')
  if (!list || !item) {
    highlight.value = { ...highlight.value, shown: false }
    return
  }
  const box = list.getBoundingClientRect()
  const at = item.getBoundingClientRect()
  // In the rail the highlight covers the icon column only, as in the web console.
  highlight.value = collapsed.value
    ? { x: at.left - box.left + 2, y: at.top - box.top, width: 44, height: at.height, shown: true }
    : { x: at.left - box.left, y: at.top - box.top, width: at.width, height: at.height, shown: true }
}

let observer: ResizeObserver | undefined
onMounted(async () => {
  await nextTick()
  place()
  requestAnimationFrame(() => (settled.value = true))
  if (nav.value) observer = new ResizeObserver(() => place())
  if (nav.value && observer) observer.observe(nav.value)
})
onBeforeUnmount(() => observer?.disconnect())
watch([collapsed, () => props.current, listed], async () => {
  await nextTick()
  place()
})

// Dragging a section to another place.
const dragging = ref<PageId | null>(null)
const drop = ref<{ id: PageId; where: 'before' | 'after' } | null>(null)

function dragStart(id: PageId, event: DragEvent) {
  dragging.value = id
  if (event.dataTransfer) {
    event.dataTransfer.setData('text/plain', id)
    event.dataTransfer.effectAllowed = 'move'
  }
}
function dragOver(id: PageId, event: DragEvent) {
  if (!dragging.value || !editingNavigation.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (id === dragging.value) {
    drop.value = null
    return
  }
  const target = event.currentTarget as HTMLElement
  const box = target.getBoundingClientRect()
  drop.value = { id, where: event.clientY < box.top + box.height / 2 ? 'before' : 'after' }
}
function dragEnd() {
  dragging.value = null
  drop.value = null
}
function dropHere() {
  const from = dragging.value
  const to = drop.value
  dragEnd()
  if (!from || !to || to.id === from) return
  const order = ordered.value.filter(id => id !== from)
  order.splice(order.indexOf(to.id) + (to.where === 'after' ? 1 : 0), 0, from)
  navigation.value = { ...navigation.value, order }
}

const observation = computed(() => store.overview?.observation.state ?? 'unknown')
</script>

<template>
  <aside
    class="sidebar"
    @mouseenter="hover(true)"
    @mouseleave="hover(false)"
    @focusin="focusIn"
    @focusout="focusOut"
  >
    <!-- Laid out at its open width whatever the rail is: the aside clips it and
         the labels fade, so nothing moves while the width animates. -->
    <div class="side-inner">
      <!-- The brand is part of the window's title bar: dragging it moves the window. -->
      <div class="side-brand" data-tauri-drag-region>
        <img class="side-logo" :src="logo" alt="" width="36" height="36" draggable="false" data-tauri-drag-region />
        <div class="side-brand-text" data-tauri-drag-region>
          <p class="side-brand-name" data-tauri-drag-region>NeoLuna<span class="side-brand-version" data-tauri-drag-region>v{{ version }}</span></p>
          <p class="side-brand-tagline" data-tauri-drag-region>{{ t('sidebar.tagline') }}</p>
        </div>
      </div>

      <div v-if="editingNavigation" class="nav-edit">
        <span>{{ t('nav.edit') }}</span>
        <button class="nav-done" type="button" @click="finishEditing">
          <Icon name="check" :size="14" />{{ t('nav.finish') }}
        </button>
      </div>
      <p v-else class="nav-label">{{ t('nav.label') }}</p>

      <nav ref="nav" class="nav" :aria-label="t('nav.label')">
        <span
          class="nav-pill"
          aria-hidden="true"
          :data-settled="settled"
          :data-shown="highlight.shown"
          :style="style"
        />
        <a
          v-for="id in listed"
          :key="id"
          class="nav-item"
          :class="{ 'nav-item--hidden': hidden.has(id) }"
          :href="page(id).hash"
          :aria-current="id === current ? 'page' : undefined"
          :title="collapsed ? t(page(id).title) : undefined"
          :draggable="editingNavigation"
          :data-drop="drop?.id === id ? drop.where : undefined"
          @dragstart="dragStart(id, $event)"
          @dragover="dragOver(id, $event)"
          @dragleave="drop = null"
          @drop.prevent="dropHere"
          @dragend="dragEnd"
          @click="emit('navigate')"
        >
          <span class="nav-icon"><Icon :name="page(id).icon" :size="20" /></span>
          <span class="nav-text">
            <span class="nav-title">{{ t(page(id).title) }}</span>
            <span class="nav-sub">{{ t(page(id).subtitle) }}</span>
          </span>
          <span v-if="editingNavigation" class="nav-tools">
            <span v-if="page(id).always" class="nav-tool" :title="t('nav.always', { name: t(page(id).title) })">
              <Icon name="lock" :size="14" />
            </span>
            <button
              v-else
              class="nav-tool"
              type="button"
              :title="t(hidden.has(id) ? 'nav.show' : 'nav.hide', { name: t(page(id).title) })"
              @click.prevent="setHidden(id, !hidden.has(id))"
            >
              <Icon :name="hidden.has(id) ? 'eye-off' : 'eye'" :size="14" />
            </button>
            <span class="nav-tool nav-grip"><Icon name="grip-vertical" :size="14" /></span>
          </span>
        </a>
      </nav>
      <p v-if="editingNavigation" class="nav-hint">{{ t('nav.hint') }}</p>

      <div class="sidebar-foot">
        <a class="side-status" :href="page('node').hash" :data-tone="stateTone[observation]" @click="emit('navigate')">
          <i class="dot" />
          <span class="side-state">{{ t(stateLabel[observation]) }}</span>
          <span class="side-label">{{ t('sidebar.account') }}</span>
        </a>
        <div class="side-footline">
          <span class="side-footer">{{ t('sidebar.footer') }}</span>
          <button class="side-pin" type="button" :title="t(pinLabel)" :aria-label="t(pinLabel)" @click="togglePin">
            <Icon :name="pinned ? 'pin-off' : 'pin'" :size="14" />
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>
