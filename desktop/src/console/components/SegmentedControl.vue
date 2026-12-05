<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

// A choice drawn as one pill per option. The chosen one is a single highlight
// that slides to it — as in the web console — so the script measures where the
// chosen option is, since only the browser knows.
const props = defineProps<{ options: readonly { value: string | number; label: string; title?: string }[]; modelValue: string | number; label: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string | number] }>()

const group = ref<HTMLElement | null>(null)
const at = ref({ x: 0, width: 0, shown: false })
// The first placing is not a move: the highlight is simply where it belongs.
const settled = ref(false)
const style = computed(() => ({ '--at': `${at.value.x}px`, '--size': `${at.value.width}px` }))

function measure() {
  const list = group.value
  const chosen = list?.querySelector<HTMLElement>('button[aria-pressed="true"]')
  if (!list || !chosen) {
    at.value = { ...at.value, shown: false }
    return
  }
  const box = list.getBoundingClientRect()
  const one = chosen.getBoundingClientRect()
  at.value = { x: one.left - box.left, width: one.width, shown: true }
}

let observer: ResizeObserver | undefined
onMounted(async () => {
  await nextTick()
  measure()
  requestAnimationFrame(() => (settled.value = true))
  if (group.value) observer = new ResizeObserver(() => measure())
  if (group.value && observer) observer.observe(group.value)
})
onBeforeUnmount(() => observer?.disconnect())
// Another choice, or another set of choices, moves it.
watch(
  () => [props.modelValue, props.options] as const,
  async () => {
    await nextTick()
    measure()
  },
)
</script>

<template>
  <div ref="group" class="segmented" role="group" :aria-label="label">
    <span class="seg-pill" aria-hidden="true" :data-settled="settled" :data-shown="at.shown" :style="style" />
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      :title="option.title"
      :aria-pressed="option.value === modelValue"
      @click="emit('update:modelValue', option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>
