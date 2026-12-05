<script setup lang="ts">
import { computed } from 'vue'
import { t, type MessageKey } from '../../i18n'
import { store } from '../data'
import StatusBanner from './StatusBanner.vue'

// What every page says first when its numbers are missing or from before:
// the service is not answering, or there is no message database to read.
const banner = computed<{ tone: 'warning' | 'danger'; text: MessageKey } | null>(() => {
  if (store.interrupted) return { tone: 'danger', text: 'banner.unreachable' }
  const storage = store.overview?.storage ?? 'missing'
  if (storage === 'missing') return { tone: 'warning', text: 'banner.missing' }
  if (storage === 'unavailable') return { tone: 'danger', text: 'banner.unavailable' }
  return null
})
</script>

<template>
  <StatusBanner v-if="banner" :tone="banner.tone" :text="t(banner.text)" />
</template>
