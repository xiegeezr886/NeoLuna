<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { t } from '../../i18n'
import { setCloseMode, status, type CloseMode } from '../../bridge'
import { store } from '../data'
import { editingNavigation, pinned, REFRESH_CHOICES, refreshMs } from '../preferences'
import Icon from '../components/Icon.vue'
import PageBanners from '../components/PageBanners.vue'
import PanelCard from '../components/PanelCard.vue'
import ThemeSwitch from '../components/ThemeSwitch.vue'
import logo from '../../assets/logo.svg?url'
import axolotlGpl from '../../licenses/Axolotl-GPL-3.0.txt?raw'
import axolotlNotices from '../../licenses/Axolotl-COPYING.md?raw'
import lucide from '../../licenses/Lucide-LICENSE.txt?raw'
import modrinthAssets from '../../licenses/Modrinth-ASSETS-COPYING.md?raw'
import modrinthUi from '../../licenses/Modrinth-UI-COPYING.md?raw'

// What this app remembers of the operator's choices, and what it is. Nothing
// here reaches the console server.
const refreshOptions = REFRESH_CHOICES.map(ms => ({
  value: ms,
  label: ms === 0 ? t('set.refresh.manual') : t('set.refresh.every', { n: ms / 1000 }),
}))

function setRefresh(event: Event) {
  const value = Number((event.target as HTMLSelectElement).value)
  if ((REFRESH_CHOICES as readonly number[]).includes(value)) refreshMs.value = value
}

function togglePin(event: Event) {
  pinned.value = (event.target as HTMLInputElement).checked
}

function toggleEditing() {
  editingNavigation.value = !editingNavigation.value
}

// The licence texts travel inside the program; the page may fetch nothing.
const licences = [
  { name: 'Axolotl Launcher · GPL-3.0-only', text: axolotlGpl },
  { name: 'Axolotl Launcher · Copyright notices', text: axolotlNotices },
  { name: 'Modrinth UI · Copying notice', text: modrinthUi },
  { name: 'Modrinth Assets · Copying notice', text: modrinthAssets },
  { name: 'Lucide icons · ISC', text: lucide },
]
const licencesOpen = ref(false)

// The close button's behaviour lives in the shell, not in this page: the page
// reads it once and writes it back when the operator picks another answer.
const native = '__TAURI_INTERNALS__' in window
const closeMode = ref<CloseMode>('ask')
const closeOptions: { value: CloseMode; label: string }[] = [
  { value: 'ask', label: t('set.close.ask') },
  { value: 'tray', label: t('set.close.tray') },
  { value: 'quit', label: t('set.close.quit') },
]
function chooseCloseMode(event: Event) {
  const mode = (event.target as HTMLSelectElement).value as CloseMode
  closeMode.value = mode
  void setCloseMode(mode)
}
onMounted(() => {
  if (!native) return
  void status()
    .then(value => (closeMode.value = value.close_mode))
    .catch(() => {})
})
</script>

<template>
  <div class="console-inner">
    <PageBanners />

    <PanelCard eyebrow="PREFERENCES" :title="t('set.title')" :subtitle="t('set.sub')" icon="sliders-horizontal">
      <div class="rows">
        <div class="row">
          <span class="icon-chip"><Icon name="contrast" :size="16" /></span>
          <div class="row-text">
            <p class="row-title">{{ t('set.theme') }}</p>
            <p class="row-sub">{{ t('set.theme.sub') }}</p>
          </div>
          <div class="row-control"><ThemeSwitch /></div>
        </div>
        <div class="row">
          <span class="icon-chip"><Icon name="refresh-cw" :size="16" /></span>
          <div class="row-text">
            <p class="row-title">{{ t('set.refresh') }}</p>
            <p class="row-sub">{{ t('set.refresh.sub') }}</p>
          </div>
          <div class="row-control">
            <select class="select" :aria-label="t('set.refresh')" :value="refreshMs" @change="setRefresh">
              <option v-for="option in refreshOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </div>
        </div>
        <div v-if="native" class="row">
          <span class="icon-chip"><Icon name="x" :size="16" /></span>
          <div class="row-text">
            <p class="row-title">{{ t('set.close') }}</p>
            <p class="row-sub">{{ t('set.close.sub') }}</p>
          </div>
          <div class="row-control">
            <select class="select" :aria-label="t('set.close')" :value="closeMode" @change="chooseCloseMode">
              <option v-for="option in closeOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </div>
        </div>
        <div class="row">
          <span class="icon-chip"><Icon name="pin" :size="16" /></span>
          <div class="row-text">
            <p class="row-title">{{ t('set.pin') }}</p>
            <p class="row-sub">{{ t('set.pin.sub') }}</p>
          </div>
          <div class="row-control">
            <input
              class="switch"
              type="checkbox"
              role="switch"
              :checked="pinned"
              :aria-label="`${t('set.pin')} · ${t('set.pin.sub')}`"
              @change="togglePin"
            />
          </div>
        </div>
        <div class="row">
          <span class="icon-chip"><Icon name="list" :size="16" /></span>
          <div class="row-text">
            <p class="row-title">{{ t('set.nav') }}</p>
            <p class="row-sub">{{ t('set.nav.sub') }}</p>
          </div>
          <div class="row-control">
            <button class="btn" type="button" :aria-pressed="editingNavigation" @click="toggleEditing">
              <Icon :name="editingNavigation ? 'check' : 'pencil'" :size="14" />{{ t(editingNavigation ? 'nav.finish' : 'nav.edit') }}
            </button>
          </div>
        </div>
      </div>
    </PanelCard>

    <PanelCard :title="t('set.about')" icon="sparkles">
      <div class="about">
        <img class="about-logo" :src="logo" alt="" width="56" height="56" draggable="false" />
        <div>
          <p class="about-name">{{ t('set.about.name') }} {{ store.overview?.version ?? '' }}</p>
          <p class="about-text">{{ t('set.about.text') }}</p>
          <p class="about-text">{{ t('set.about.source') }}</p>
          <button class="about-link" type="button" :aria-expanded="licencesOpen" @click="licencesOpen = !licencesOpen">
            {{ t('set.about.licences') }}
          </button>
          <div v-if="licencesOpen" class="licences">
            <details v-for="licence in licences" :key="licence.name">
              <summary>{{ licence.name }}</summary>
              <pre>{{ licence.text }}</pre>
            </details>
          </div>
        </div>
      </div>
    </PanelCard>
  </div>
</template>
