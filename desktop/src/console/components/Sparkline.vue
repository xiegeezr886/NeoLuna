<script setup lang="ts">
import { computed } from 'vue'

// A day of hourly counts as bars, no axes: the shape of the first tile.
const props = defineProps<{ buckets: { at: number; count: number }[] }>()
const HEIGHT = 44

const bars = computed(() => {
  const max = Math.max(1, ...props.buckets.map(bucket => bucket.count))
  return props.buckets.map((bucket, index) => {
    // An hour without a message is a stub, not a gap.
    const height = Math.max(2, Math.round((bucket.count / max) * HEIGHT))
    return { x: index * 5, y: HEIGHT - height, height }
  })
})
</script>

<template>
  <svg width="120" height="44" viewBox="0 0 120 44" aria-hidden="true">
    <rect v-for="(bar, index) in bars" :key="index" :x="bar.x" :y="bar.y" width="3.2" :height="bar.height" rx="1.6" fill="var(--primary)" />
  </svg>
</template>
