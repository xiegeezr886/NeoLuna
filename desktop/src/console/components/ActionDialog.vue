<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { ConsoleAction } from '../../bridge'
import { t } from '../../i18n'
import { template } from '../actions'
import { onEscape } from '../escape'
import Icon from './Icon.vue'

// One action's details and the request template. Copying is all that happens
// here: a template is never sent.
const props = defineProps<{ action: ConsoleAction }>()
const emit = defineEmits<{ close: [] }>()

const code = computed(() => template(props.action))
const panel = ref<HTMLElement | null>(null)
const copied = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let offEscape: (() => void) | undefined

async function copy() {
  const text = code.value
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Without the Clipboard API: a field of our own, selected and copied the old way.
    const field = document.createElement('textarea')
    field.value = text
    field.setAttribute('readonly', '')
    field.style.position = 'fixed'
    field.style.opacity = '0'
    document.body.append(field)
    field.select()
    document.execCommand('copy')
    field.remove()
  }
  copied.value = true
  clearTimeout(timer)
  timer = setTimeout(() => (copied.value = false), 1600)
}

onMounted(async () => {
  offEscape = onEscape(() => emit('close'))
  await nextTick()
  panel.value?.querySelector<HTMLElement>('.dialog-close')?.focus()
})
onBeforeUnmount(() => {
  offEscape?.()
  clearTimeout(timer)
})
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <section ref="panel" class="dialog" role="dialog" aria-modal="true" :aria-label="t('act.dialog')">
      <header class="dialog-head">
        <p class="eyebrow">ONEBOT ACTION</p>
        <button class="icon-btn dialog-close" type="button" :title="t('act.close')" :aria-label="t('act.close')" @click="emit('close')">
          <Icon name="x" :size="18" />
        </button>
      </header>
      <h2 class="dialog-name">{{ action.name }}</h2>
      <div v-if="action.params.length" class="dialog-params">
        <span v-for="param in action.params" :key="param.name" class="param" :data-required="param.required">
          {{ t(param.required ? 'act.required' : 'act.optional', { name: param.name }) }}
        </span>
      </div>
      <pre class="dialog-code"><button class="dialog-copy" type="button" @click="copy"><Icon :name="copied ? 'check' : 'copy'" :size="14" />{{ t(copied ? 'act.copied' : 'act.copy') }}</button>{{ code }}</pre>
    </section>
  </div>
</template>
