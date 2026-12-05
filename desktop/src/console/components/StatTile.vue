<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import { count } from '../format'
import type { IconName } from '../icons'
import Sparkline from './Sparkline.vue'

// One of the four counts above the cards. The count is `null` until there is a
// database to count in, and the first tile carries the day's shape. Each tile
// carries a hue; a queue keeps the neutral one until something is in it.
const props = defineProps<{
  icon: IconName
  label: string
  value: number | null
  desc: string
  tone?: 'primary' | 'violet' | 'amber' | 'teal' | 'neutral'
  buckets?: { at: number; count: number }[]
}>()
const shape = computed(() => props.buckets ?? [])
</script>

<template>
  <div class="tile" :data-tone="tone ?? 'primary'" role="group" :aria-label="label">
    <span class="tile-chip"><Icon :name="icon" :size="20" /></span>
    <div class="tile-text">
      <p class="tile-label">{{ label }}</p>
      <p class="tile-value">{{ value === null ? '—' : count(value) }}</p>
      <p class="tile-desc">{{ desc }}</p>
    </div>
    <Sparkline v-if="buckets" class="tile-spark" :buckets="shape" />
  </div>
</template>
