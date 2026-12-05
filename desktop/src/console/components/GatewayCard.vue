<script setup lang="ts">
import { computed } from 'vue'
import { t } from '../../i18n'
import { store, runCheck } from '../data'
import { stateLabel, stateNote, stateTone, storageLabel, storageTone, tcpLabel, tcpTone } from '../labels'
import type { ObservationState, StorageState } from '../../bridge'
import Icon from './Icon.vue'
import PanelCard from './PanelCard.vue'

// The gateway as the console server sees it: backend, account, storage and,
// once asked for, the self-check of the local port, the store and the account.
const overview = computed(() => store.overview)
const state = computed<ObservationState>(() => overview.value?.observation.state ?? 'unknown')
const storage = computed<StorageState>(() => overview.value?.storage ?? 'missing')
const at = computed(() => overview.value?.observation.at ?? null)
const backend = computed(() =>
  !overview.value || overview.value.backend === 'acidify' ? t('node.backend.acidify') : String(overview.value.backend),
)
</script>

<template>
  <PanelCard eyebrow="GATEWAY" :title="t('nav.node')" :subtitle="t('gateway.sub')" icon="server">
    <div class="gateway-status" :data-tone="stateTone[state]" role="status">
      <i class="dot" />
      <div>
        <p class="gateway-state">{{ t(stateLabel[state]) }}</p>
        <p class="gateway-note">{{ stateNote(state, at) }}</p>
      </div>
    </div>
    <dl class="gateway-list">
      <div>
        <dt>{{ t('node.backend') }}</dt>
        <dd>{{ backend }}</dd>
      </div>
      <div>
        <dt>{{ t('node.account') }}</dt>
        <dd class="mono">{{ overview?.account ?? '—' }}</dd>
      </div>
      <div>
        <dt>{{ t('node.protocol') }}</dt>
        <dd>OneBot v11</dd>
      </div>
      <div>
        <dt>{{ t('node.storage') }}</dt>
        <dd>{{ t(storageLabel[storage]) }}</dd>
      </div>
    </dl>
    <div class="gateway-actions">
      <button class="btn" type="button" :disabled="store.checking || !overview" @click="runCheck">
        <Icon name="refresh-cw" :size="16" />{{ t('node.runCheck') }}
      </button>
    </div>
    <ul v-if="store.checked && store.check" class="checks">
      <li class="check">
        <p class="check-label">{{ t('check.tcp') }}</p>
        <p class="check-value" :data-tone="tcpTone[store.check.tcp]"><i class="dot" />{{ t(tcpLabel[store.check.tcp]) }}</p>
      </li>
      <li class="check">
        <p class="check-label">{{ t('node.storage') }}</p>
        <p class="check-value" :data-tone="storageTone[store.check.storage]"><i class="dot" />{{ t(storageLabel[store.check.storage]) }}</p>
      </li>
      <li class="check">
        <p class="check-label">{{ t('check.state') }}</p>
        <p class="check-value" :data-tone="stateTone[store.check.state]"><i class="dot" />{{ t(stateLabel[store.check.state]) }}</p>
      </li>
    </ul>
  </PanelCard>
</template>
