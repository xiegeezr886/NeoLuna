<script setup lang="ts">
import { computed } from 'vue'
import { icons, type IconName } from '../icons'

// One Lucide icon, drawn as Lucide does: strokes in a 24×24 box.
const props = withDefaults(defineProps<{ name: IconName; size?: number; strokeWidth?: number }>(), {
  size: 16,
  strokeWidth: 2,
})

const shape = computed(() =>
  icons[props.name].map(([tag, attrs]) => ({
    tag,
    // Lucide's own keys identify the nodes; they are not attributes.
    attrs: Object.fromEntries(Object.entries(attrs).filter(([name]) => name !== 'key')),
  })),
)
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <component :is="element.tag" v-for="(element, index) in shape" :key="index" v-bind="element.attrs" />
  </svg>
</template>
