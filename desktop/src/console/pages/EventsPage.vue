<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../../i18n'
import { exportEvents } from '../../bridge'
import { store } from '../data'
import { categories, inCategory, type Category } from '../events'
import EventRow from '../components/EventRow.vue'
import Icon from '../components/Icon.vue'
import PageBanners from '../components/PageBanners.vue'
import PanelCard from '../components/PanelCard.vue'

// The log: the last hundred events and diagnostics as one list, narrowed by
// type. "导出摘要" writes what is shown to a file.
const category = ref<Category>('all')
const events = computed(() => store.overview?.events ?? [])
const shown = computed(() => events.value.filter(event => inCategory(event, category.value)))

function countOf(group: Category): number {
  return events.value.filter(event => inCategory(event, group)).length
}

const exporting = ref(false)
const exported = ref<{ name: string } | { error: string } | null>(null)

async function exportShown() {
  if (!shown.value.length) return
  exporting.value = true
  exported.value = null
  // Named after the moment of the export, in the operator's own clock.
  const now = new Date()
  const two = (part: number) => String(part).padStart(2, '0')
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  const name = `neoluna-events-${stamp}.json`
  try {
    const path = await exportEvents(name, JSON.stringify(shown.value, null, 2))
    exported.value = { name: path.split(/[\\/]/).pop() || name }
  } catch (error) {
    exported.value = { error: error instanceof Error ? error.message : String(error) }
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <div class="console-inner">
    <PageBanners />
    <PanelCard eyebrow="ACTIVITY LOG" :title="t('log.title')" :subtitle="t('log.sub', { n: store.overview?.maxEvents ?? 100 })" icon="bell">
      <template #tools>
        <button class="btn" type="button" :disabled="!shown.length || exporting" @click="exportShown">
          <Icon name="download" :size="16" />{{ t('log.export') }}
        </button>
      </template>

      <div class="pills" role="group" :aria-label="t('log.filter')">
        <button
          v-for="group in categories"
          :key="group.id"
          class="pill"
          type="button"
          :aria-pressed="category === group.id"
          @click="category = group.id"
        >
          <span>{{ t(group.label) }}</span>
          <span class="count">{{ countOf(group.id) }}</span>
        </button>
      </div>

      <p v-if="exported && 'name' in exported" class="export-note" role="status">
        <Icon name="check" :size="14" /><span>{{ t('log.exported', { name: exported.name }) }}</span>
      </p>
      <p v-else-if="exported" class="export-note" role="alert">
        <Icon name="circle-alert" :size="14" /><span>{{ t('log.exportFailed', { reason: exported.error }) }}</span>
      </p>

      <ul v-if="shown.length" class="events">
        <EventRow v-for="event in shown" :key="event.key" :event="event" />
      </ul>
      <p v-else class="empty">{{ t('activity.empty') }}</p>
    </PanelCard>
  </div>
</template>
