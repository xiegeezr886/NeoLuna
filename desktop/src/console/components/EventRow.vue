<script setup lang="ts">
import { computed } from 'vue'
import type { ConsoleEvent } from '../../bridge'
import { store } from '../data'
import { chipsOf, iconOf, relative, titleOf, toneOf } from '../events'
import { stamp } from '../format'
import Icon from './Icon.vue'

// One event of the log: what kind it was and when, never what it said.
const props = defineProps<{ event: ConsoleEvent }>()
const chips = computed(() => chipsOf(props.event))
const ms = computed(() => props.event.time * 1000)
</script>

<template>
  <li class="event">
    <span class="icon-chip" :data-tone="toneOf[event.type]">
      <Icon :name="iconOf[event.type]" :size="16" :stroke-width="1.9" />
    </span>
    <div class="event-text">
      <p class="event-title">{{ titleOf(event) }}</p>
      <p v-if="chips.length" class="event-tags">
        <template v-for="(chip, index) in chips" :key="index">
          <span v-if="chip.tone" class="tag" :data-tone="chip.tone">{{ chip.text }}</span>
          <template v-else>{{ chip.text }}</template>
        </template>
      </p>
    </div>
    <time class="event-time" :datetime="new Date(ms).toISOString()"><b>{{ relative(ms, store.now) }}</b>{{ stamp(ms) }}</time>
  </li>
</template>
