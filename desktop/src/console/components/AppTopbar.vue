<script setup lang="ts">
import { computed } from 'vue'
import { t, type MessageKey } from '../../i18n'
import { store } from '../data'
import { page, type PageId } from '../navigation'
import { navOpen, narrow, presenting } from '../preferences'
import Icon from './Icon.vue'
import ThemeSwitch from './ThemeSwitch.vue'

// The bar above every page: which page this is, whether the console server is
// being read, and the theme, presentation mode and refresh.
defineProps<{ current: PageId }>()
const emit = defineEmits<{ refresh: [] }>()

function toggleNavigation() {
  navOpen.value = !navOpen.value
}
function present() {
  presenting.value = true
}
const connection = computed<MessageKey>(() => (store.interrupted ? 'pill.interrupted' : 'pill.connected'))
</script>

<template>
  <!-- The window has no native frame: this bar is its title bar. The bar and its
       plain text are drag regions (the attribute must be on the element pressed);
       the buttons are not. What it holds sits on the page's own measure. -->
  <header class="topbar" data-tauri-drag-region>
    <div class="topbar-inner" data-tauri-drag-region>
      <button v-if="narrow" class="icon-btn" type="button" :title="t('nav.menu')" :aria-label="t('nav.menu')" @click="toggleNavigation">
        <Icon name="list" :size="18" />
      </button>
      <!-- The page's name slides out and the next one slides in. -->
      <Transition name="heading" mode="out-in">
        <div :key="current" class="page-heading" data-tauri-drag-region>
          <span class="page-chip" data-tauri-drag-region><Icon :name="page(current).icon" :size="16" /></span>
          <h1 class="page-title" data-tauri-drag-region>{{ t(page(current).title) }}</h1>
          <span class="page-sub" data-tauri-drag-region>{{ t(page(current).subtitle) }}</span>
        </div>
      </Transition>
      <div class="topbar-tools">
        <span class="conn-pill" :data-tone="store.interrupted ? 'danger' : 'success'">
          <i class="dot" />{{ t(connection) }}
        </span>
        <ThemeSwitch />
        <button class="icon-btn" type="button" :title="t('top.presentTitle')" :aria-label="t('top.present')" @click="present">
          <Icon name="monitor" :size="18" />
        </button>
        <button
          class="icon-btn"
          :class="{ 'icon-btn--spin': store.reading }"
          type="button"
          :title="t('top.refresh')"
          :aria-label="t('top.refresh')"
          @click="emit('refresh')"
        >
          <Icon name="refresh-cw" :size="18" />
        </button>
      </div>
    </div>
  </header>
</template>
