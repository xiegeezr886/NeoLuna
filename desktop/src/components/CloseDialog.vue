<script setup lang="ts">
// The close button's question, in the shape Axolotl Launcher asks it: two ways
// out side by side, and one checkbox that stops the asking. The answer goes back
// through the bridge, which also decides whether it is worth remembering.
import { ref } from 'vue'

import Button from '../vendor/axolotl/buttons/Button.vue'
import { t } from '../i18n'

const emit = defineEmits<{ answer: [mode: 'quit' | 'tray', remember: boolean]; cancel: [] }>()

const remember = ref(false)
</script>

<template>
  <div class="close-root">
    <div class="close-veil" role="dialog" aria-modal="true" :aria-label="t('close.title')" @keydown.esc="emit('cancel')">
      <div class="close-card">
        <div class="close-head">
          <h2 class="close-title">{{ t('close.title') }}</h2>
          <button class="close-x" type="button" :aria-label="t('close.hint')" @click="emit('cancel')">✕</button>
        </div>
        <p class="close-sub">{{ t('close.sub') }}</p>
        <div class="close-actions">
          <Button type="colored" color="red" size="lg" @click="emit('answer', 'quit', remember)">
            {{ t('close.quit') }}
          </Button>
          <Button type="base" size="lg" @click="emit('answer', 'tray', remember)">
            {{ t('close.tray') }}
          </Button>
        </div>
        <label class="close-remember">
          <input v-model="remember" type="checkbox" />
          <span>{{ t('close.remember') }}</span>
        </label>
        <p class="close-hint">{{ t('close.hint') }}</p>
      </div>
    </div>
  </div>
</template>
