<script setup lang="ts">
import Icon from './Icon.vue'

// One line above a page: why the numbers below are missing or from before.
defineProps<{ tone: 'warning' | 'danger'; text: string }>()
</script>

<template>
  <div class="banner" :data-tone="tone" role="status">
    <Icon name="circle-alert" :size="18" />
    <span>{{ text }}</span>
  </div>
</template>
