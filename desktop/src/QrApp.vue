<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import IconButton from './vendor/axolotl/buttons/IconButton.vue'
import CloseIcon from './vendor/axolotl/icons/x.svg'
import ClockIcon from './vendor/axolotl/icons/clock.svg'
import CheckCircleIcon from './vendor/axolotl/icons/check-circle.svg'
import MonitorSmartphoneIcon from './vendor/axolotl/icons/monitor-smartphone.svg'
import TriangleAlertIcon from './vendor/axolotl/icons/triangle-alert.svg'
import logo from './assets/logo.svg?url'
import { t } from './i18n'
import { fitQr } from './qr-scale'
import { closeWindow, currentQr, onQrState, type QrState } from './bridge'

const BOX = 320 // CSS pixels; the card's inner size
const state = ref<QrState | null>(null)
const natural = ref<{ width: number; height: number } | null>(null)
const now = ref(Date.now())

const fit = computed(() =>
  natural.value ? fitQr(natural.value.width, natural.value.height, BOX, window.devicePixelRatio || 1) : null,
)
const secondsLeft = computed(() => {
  const deadline = state.value?.deadline_at
  return deadline ? Math.max(0, Math.ceil((deadline - now.value) / 1000)) : null
})
// What kind of QR this window was opened for. The shell stops saying
// `challenge` once the QR file is gone, so it is remembered here: after the
// scan the title keeps the kind and loses the instruction to scan.
const kind = ref<'login' | 'challenge'>('login')
watch(
  () => (state.value?.present ? (state.value.challenge ? 'challenge' : 'login') : null),
  value => {
    if (value) kind.value = value
  },
  { immediate: true },
)
const scanning = computed(() => !!state.value?.present)
const title = computed(() => t(scanning.value ? `qr.${kind.value}` : `qr.${kind.value}Kind`))
const hint = computed(() => {
  if (!scanning.value) return state.value?.phase === 'checking' ? t('qr.confirmHint') : ''
  return t('qr.hint')
})
// The shell writes `checking` when the QR file is gone and waits to see whether
// the gateway came online before it calls the outcome confirmed or expired.
const outcome = computed(() => {
  switch (state.value?.phase) {
    case 'checking':
      return { icon: 'checking', text: t('qr.checking'), note: null as string | null }
    case 'confirmed':
      return { icon: 'confirmed', text: t('qr.confirmed'), note: null as string | null }
    case 'expired':
      return { icon: 'expired', text: t('qr.expired'), note: t('qr.expiredNote') }
    default:
      return { icon: 'waiting', text: t('qr.waiting'), note: null as string | null }
  }
})

function loaded(event: Event) {
  const image = event.target as HTMLImageElement
  natural.value = { width: image.naturalWidth, height: image.naturalHeight }
}
// A new QR is a new image with a size of its own.
watch(
  () => state.value?.image,
  () => {
    natural.value = null
  },
)

let timer: ReturnType<typeof setInterval> | undefined
let unlisten: (() => void) | undefined
onMounted(async () => {
  if ('__TAURI_INTERNALS__' in window) {
    // The window is shown before this page loads, so the first state may have
    // been announced already; ask for it instead of waiting for the next change.
    unlisten = await onQrState(next => (state.value = next))
    state.value = await currentQr()
  }
  timer = setInterval(() => (now.value = Date.now()), 250)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  unlisten?.()
})
</script>

<template>
  <div class="qr-shell">
    <header class="titlebar" data-tauri-drag-region>
      <div class="brand" data-tauri-drag-region>
        <img :src="logo" alt="" width="24" height="24" draggable="false" data-tauri-drag-region />
        <span data-tauri-drag-region>NeoLuna</span>
      </div>
      <IconButton :label="t('close')" type="quiet" @click="closeWindow">
        <CloseIcon />
      </IconButton>
    </header>
    <main class="qr-main">
      <div class="qr-card">
        <img
          v-if="state?.present && state.image"
          :key="state.since ?? 'qr'"
          :src="state.image"
          :alt="t('qr.imageAlt')"
          class="qr-image"
          :class="{ pixelated: fit?.pixelated }"
          :style="fit ? { width: `${fit.width}px`, height: `${fit.height}px` } : { visibility: 'hidden' }"
          draggable="false"
          @load="loaded"
        />
        <div v-else class="qr-outcome" :class="`outcome-${outcome.icon}`" role="status">
          <CheckCircleIcon v-if="outcome.icon === 'confirmed'" />
          <TriangleAlertIcon v-else-if="outcome.icon === 'expired'" />
          <ClockIcon v-else />
          <p>{{ outcome.text }}</p>
        </div>
      </div>
      <h1 class="qr-title" tabindex="-1">{{ title }}</h1>
      <p v-if="scanning && secondsLeft !== null" class="qr-countdown" role="timer">
        <ClockIcon />{{ t('qr.remaining', { n: secondsLeft }) }}
      </p>
      <p class="qr-hint">
        <MonitorSmartphoneIcon v-if="hint" />{{ hint }}
      </p>
      <p class="qr-note">{{ outcome.note ?? t('qr.note') }}</p>
    </main>
  </div>
</template>
