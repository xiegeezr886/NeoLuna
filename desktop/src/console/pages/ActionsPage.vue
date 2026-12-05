<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ConsoleAction } from '../../bridge'
import { t } from '../../i18n'
import { store } from '../data'
import { matches } from '../actions'
import ActionDialog from '../components/ActionDialog.vue'
import Icon from '../components/Icon.vue'
import PageBanners from '../components/PageBanners.vue'
import PanelCard from '../components/PanelCard.vue'
import SegmentedControl from '../components/SegmentedControl.vue'

// The action catalog as one list, found by name or parameter and narrowed by
// what an action does: read, or write to the account.
type Mode = 'all' | 'read' | 'write'
const modes = [
  { value: 'all', label: t('act.all') },
  { value: 'read', label: t('act.read') },
  { value: 'write', label: t('act.write') },
]
const query = ref('')
const mode = ref<Mode>('all')
const opened = ref<ConsoleAction | null>(null)

function chooseMode(value: string | number) {
  mode.value = value as Mode
}

const shown = computed(() =>
  store.actions.filter(action => (mode.value === 'all' || action.mode === mode.value) && matches(action, query.value)),
)
</script>

<template>
  <div class="console-inner">
    <PageBanners />
    <PanelCard eyebrow="ACTION LIBRARY" :title="t('nav.actions')" :subtitle="t('act.sub')" icon="braces">
      <template #tools>
        <span class="tally">{{ shown.length }} / {{ store.actions.length }}</span>
      </template>

      <div class="action-search">
        <label class="search-box">
          <Icon name="search" :size="15" />
          <input v-model="query" type="search" :placeholder="t('act.search')" :aria-label="t('act.search')" />
        </label>
        <SegmentedControl :model-value="mode" :options="modes" :label="t('act.type')" @update:model-value="chooseMode" />
      </div>
      <p class="action-count">{{ t('act.showing', { shown: shown.length, total: store.actions.length }) }}</p>

      <ul v-if="shown.length" class="action-list">
        <li v-for="action in shown" :key="action.name">
          <button
            class="action-row"
            type="button"
            :aria-label="`${action.name} · ${t('act.params', { n: action.params.length })} · ${t(action.mode === 'write' ? 'act.write' : 'act.read')}`"
            @click="opened = action"
          >
            <span class="icon-chip" :data-tone="action.mode === 'write' ? 'amber' : 'primary'">
              <Icon :name="action.mode === 'write' ? 'pencil' : 'eye'" :size="14" />
            </span>
            <code class="action-name">{{ action.name }}</code>
            <span class="action-params">{{ t('act.params', { n: action.params.length }) }}</span>
            <span class="tag" :data-tone="action.mode === 'write' ? 'amber' : 'primary'">
              {{ t(action.mode === 'write' ? 'act.write' : 'act.read') }}
            </span>
            <Icon name="chevron-right" :size="14" />
          </button>
        </li>
      </ul>
      <p v-else class="action-none">{{ t('act.none') }}</p>
    </PanelCard>

    <ActionDialog v-if="opened" :action="opened" @close="opened = null" />
  </div>
</template>
