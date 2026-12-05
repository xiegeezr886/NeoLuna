<script setup lang="ts">
import { computed } from 'vue'
import { reveal, themeMode, type ThemeMode } from '../theme'
import { t, type MessageKey } from '../../i18n'
import type { IconName } from '../icons'
import Icon from './Icon.vue'

// System, light or dark: the three states of the colour theme, chosen behind one
// disc that slides along them.
const modes: { value: ThemeMode; icon: IconName; label: MessageKey }[] = [
  { value: 'system', icon: 'monitor', label: 'theme.system' },
  { value: 'light', icon: 'sun', label: 'theme.light' },
  { value: 'dark', icon: 'moon', label: 'theme.dark' },
]

const at = computed(() => Math.max(0, modes.findIndex(mode => mode.value === themeMode.value)))
const style = computed(() => ({ '--at': at.value }))

// The new theme is drawn behind a circle growing out of the button pressed.
function choose(mode: ThemeMode, event: MouseEvent) {
  if (mode === themeMode.value) return
  reveal(event, () => (themeMode.value = mode))
}
</script>

<template>
  <div class="theme-switch" role="group" :aria-label="t('set.theme')">
    <span class="theme-pill" aria-hidden="true" :style="style" />
    <button
      v-for="mode in modes"
      :key="mode.value"
      type="button"
      :title="t(mode.label)"
      :aria-label="t(mode.label)"
      :aria-pressed="themeMode === mode.value"
      @click="choose(mode.value, $event)"
    >
      <span class="theme-knob"><Icon :name="mode.icon" :size="14" /></span>
    </button>
  </div>
</template>
