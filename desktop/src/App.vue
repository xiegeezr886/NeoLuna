<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Button from './vendor/axolotl/buttons/Button.vue'
import HomeLaunchCard from './vendor/axolotl/HomeLaunchCard.vue'
import RefreshIcon from './vendor/axolotl/icons/refresh-cw.svg'
import LogOutIcon from './vendor/axolotl/icons/log-out.svg'
import TriangleAlertIcon from './vendor/axolotl/icons/triangle-alert.svg'
import logo from './assets/logo.svg?url'
import { t } from './i18n'
import { exitApp, hideToTray, retry, status, onCloseAsked, closeChoice, type CloseMode, type DesktopStatus } from './bridge'
import { refresh, store } from './console/data'
import { onEscape } from './console/escape'
import { pageForHash, type PageId } from './console/navigation'
import { editingNavigation, narrow, navOpen, pinned, presenting, refreshMs, collapsed } from './console/preferences'
import WindowControls from './vendor/axolotl/WindowControls.vue'
import CloseDialog from './components/CloseDialog.vue'
import AppSidebar from './console/components/AppSidebar.vue'
import AppTopbar from './console/components/AppTopbar.vue'
import ActionsPage from './console/pages/ActionsPage.vue'
import EventsPage from './console/pages/EventsPage.vue'
import NodePage from './console/pages/NodePage.vue'
import OverviewPage from './console/pages/OverviewPage.vue'
import SettingsPage from './console/pages/SettingsPage.vue'

// The shell, not this page, decides whether the console server is there. Until
// it is, the status card says what is happening; then the console takes over.
const native = '__TAURI_INTERNALS__' in window
const state = ref<DesktopStatus | null>(null)
// The close button asks once, and the answer can be remembered: this page owns
// the question, the shell owns the answer.
const asking = ref(false)
let offClose: (() => void) | undefined
function answerClose(mode: CloseMode, remember: boolean) {
  asking.value = false
  void closeChoice(mode, remember)
}
// The phases in which nothing will happen by itself: a warning is shown, and "Retry" offered.
const stuck = computed(() => !!state.value && ['failed', 'no-home', 'no-node'].includes(state.value.phase))
// Once the console has read something it stays up while the shell brings the
// server back, over the data read before, and says so.
const consoleUp = computed(() => {
  const phase = state.value?.phase
  return phase === 'up' || (store.overview !== null && (phase === 'connecting' || phase === 'starting'))
})

// The page is where the window's history says; its links are plain hash links.
const page = ref<PageId>(pageForHash(location.hash))
// Each page starts at its top: the scroller is the page's, not the page's content.
const scroller = ref<HTMLElement | null>(null)
function toTop() {
  if (scroller.value) scroller.value.scrollTop = 0
}
function follow() {
  page.value = pageForHash(location.hash)
  navOpen.value = false
}
function closeNavigation() {
  navOpen.value = false
}

let timer: ReturnType<typeof setInterval> | undefined
let reading: ReturnType<typeof setInterval> | undefined
let clock: ReturnType<typeof setInterval> | undefined
let offEscape: (() => void) | undefined
let wasUp = false

async function poll() {
  try {
    state.value = await status()
  } catch {
    // The shell is leaving, or this is the Vite preview in a plain browser.
    return
  }
  const up = state.value.phase === 'up'
  // Each time the server is back, the catalog comes with the first read.
  if (up && !wasUp) void refresh(true)
  wasUp = up
}

// How often the console server is read again; "only by hand" is no timer.
watch(
  refreshMs,
  ms => {
    clearInterval(reading)
    if (ms > 0) reading = setInterval(() => void refresh(), ms)
  },
  { immediate: true },
)
// A menu opened by hand is closed when the window grows wide enough not to need it.
watch(narrow, value => {
  if (!value) navOpen.value = false
})

onMounted(() => {
  window.addEventListener('hashchange', follow)
  offEscape = onEscape(() => {
    if (asking.value) asking.value = false
    else if (presenting.value) presenting.value = false
  })
  if (!native) return
  void poll()
  timer = setInterval(poll, 1000)
  // Between reads, "3 小时前" keeps up with the clock.
  clock = setInterval(() => (store.now = Date.now()), 30000)
  void onCloseAsked(() => (asking.value = true)).then(off => (offClose = off))
})
onBeforeUnmount(() => {
  window.removeEventListener('hashchange', follow)
  offEscape?.()
  offClose?.()
  clearInterval(timer)
  clearInterval(reading)
  clearInterval(clock)
})
</script>

<template>
  <!-- The window has no native frame: its controls are the page's, as in Axolotl. -->
  <WindowControls v-if="native" class="window-controls" />

  <div v-if="!consoleUp" class="app-shell">
    <!-- Nothing in the top strip but room to drag the window by. -->
    <div class="drag-strip" data-tauri-drag-region />
    <main>
      <HomeLaunchCard class="status-card" :data-phase="state?.phase ?? 'connecting'">
        <template #icon>
          <img class="app-logo" :src="logo" alt="" width="112" height="112" draggable="false" />
        </template>
        <h1 class="project-wordmark" tabindex="-1">NeoLuna</h1>
        <p class="status-line" role="status">
          <span class="status-dot" />
          <TriangleAlertIcon v-if="stuck" class="status-icon" />
          <span>{{ state ? t(`phase.${state.phase}`) : t('loading') }}</span>
        </p>
        <p v-if="state?.console_url" class="console-address">
          <span>{{ t('consoleAt') }}</span>
          <code>{{ state.console_url }}</code>
        </p>
        <template #footer>
          <div class="card-actions">
            <Button v-if="stuck" type="colored" color="brand" size="lg" @click="retry">
              <RefreshIcon />{{ t('retry') }}
            </Button>
            <Button type="quiet" @click="hideToTray">{{ t('hideToTray') }}</Button>
            <Button type="quiet" @click="exitApp">
              <LogOutIcon />{{ t('exit') }}
            </Button>
          </div>
          <p v-if="stuck && state?.detail" class="status-detail" role="alert">{{ state.detail }}</p>
        </template>
      </HomeLaunchCard>
    </main>
    <footer class="app-footer">
      <span>NeoLuna Desktop {{ state?.version ?? '' }}</span>
      <span>{{ t('trayHint') }}</span>
    </footer>
  </div>

  <div
    v-else
    class="console"
    :data-collapsed="collapsed"
    :data-narrow="narrow"
    :data-nav-open="navOpen || editingNavigation"
    :data-editing="editingNavigation"
    :data-presenting="presenting"
  >
    <button v-if="narrow && navOpen" class="nav-backdrop" type="button" :aria-label="t('nav.close')" @click="closeNavigation" />
    <AppSidebar :current="page" :version="state?.version ?? ''" @navigate="closeNavigation" />
    <div class="console-body">
      <AppTopbar :current="page" @refresh="refresh()" />
      <main ref="scroller" class="console-main">
        <div class="console-page">
          <!-- One page leaves, the next one rises in after it. -->
          <Transition name="page" mode="out-in" @before-enter="toTop">
            <OverviewPage v-if="page === 'overview'" />
            <NodePage v-else-if="page === 'node'" />
            <EventsPage v-else-if="page === 'logs'" />
            <ActionsPage v-else-if="page === 'actions'" />
            <SettingsPage v-else />
          </Transition>
        </div>
      </main>
    </div>
    <!-- Presentation mode has no top bar; this strip is the title bar again. -->
    <div v-if="presenting" class="drag-strip" data-tauri-drag-region>
      <button class="present-exit" type="button" @click="presenting = false">{{ t('top.exitPresent') }}</button>
    </div>
    <!-- The close button's question, over everything. -->
    <CloseDialog v-if="asking" @answer="answerClose" @cancel="asking = false" />
  </div>
</template>
