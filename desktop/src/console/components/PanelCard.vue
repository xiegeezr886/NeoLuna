<script setup lang="ts">
import Icon from './Icon.vue'
import type { IconName } from '../icons'

// A card of the console: a titled box with the eyebrow above its title and
// whatever the page puts in its body. `tools` sits at the right of the title.
defineProps<{ eyebrow?: string; title: string; subtitle?: string; icon: IconName }>()
</script>

<template>
  <section class="card">
    <header class="card-head">
      <div class="card-head-row">
        <div class="card-heading">
          <span class="icon-chip" data-tone="primary"><Icon :name="icon" :size="16" /></span>
          <div class="card-titles">
            <p v-if="eyebrow" class="eyebrow">{{ eyebrow }}</p>
            <h2 class="card-title">{{ title }}</h2>
            <p v-if="subtitle" class="card-sub">{{ subtitle }}</p>
          </div>
        </div>
        <div v-if="$slots.tools" class="card-tools"><slot name="tools" /></div>
      </div>
    </header>
    <div class="card-body"><slot /></div>
  </section>
</template>
