<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { axisLabel, niceScale } from '../format'

// The hours received, as one line. The box is measured, so the chart follows
// its card; the grid is drawn in the box's own units, one per pixel.
const props = defineProps<{ buckets: { at: number; count: number }[]; label: string; drawn?: string | number }>()
const HEIGHT = 236
const LEFT = 44
const RIGHT = 16
const TOP = 18
const BOTTOM = 208
const uid = useId()

const host = ref<HTMLElement | null>(null)
const width = ref(596)
let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(entries => {
    width.value = Math.max(200, Math.floor(entries[0]?.contentRect.width ?? width.value))
  })
  if (host.value) observer.observe(host.value)
})
onBeforeUnmount(() => observer?.disconnect())

const scale = computed(() => niceScale(Math.max(0, ...props.buckets.map(bucket => bucket.count))))

const geometry = computed(() => {
  const n = props.buckets.length
  const right = width.value - RIGHT
  return {
    right,
    x: (index: number) => LEFT + (n > 1 ? ((right - LEFT) * index) / (n - 1) : 0),
    y: (value: number) => BOTTOM - ((BOTTOM - TOP) * value) / scale.value.top,
  }
})

const points = computed(() =>
  props.buckets.map((bucket, index) => ({ x: geometry.value.x(index), y: geometry.value.y(bucket.count), count: bucket.count })),
)

// Flat at every hour: each run bends from one hour to the next and never past them.
const path = computed(() =>
  points.value.reduce((d, point, index) => {
    if (index === 0) return `M${point.x.toFixed(2)},${point.y.toFixed(2)}`
    const previous = points.value[index - 1]
    const third = (point.x - previous.x) / 3
    return `${d}C${(previous.x + third).toFixed(2)},${previous.y.toFixed(2)} ${(point.x - third).toFixed(2)},${point.y.toFixed(2)} ${point.x.toFixed(2)},${point.y.toFixed(2)}`
  }, ''),
)
const area = computed(() => `${path.value}L${points.value[points.value.length - 1]?.x},${BOTTOM}L${points.value[0]?.x},${BOTTOM}Z`)

const ticks = computed(() => {
  const values = []
  for (let value = 0; value <= scale.value.top; value += scale.value.step) values.push(value)
  return values
})

// An hour is named every so many hours: as many as fit 64 px apart, counted from the first.
const labels = computed(() => {
  const n = props.buckets.length
  const stride = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((geometry.value.right - LEFT) / 64))))
  return props.buckets.flatMap((bucket, index) => {
    if (index % stride !== 0) return []
    return [{ index, text: axisLabel(bucket.at), x: geometry.value.x(index), anchor: index === 0 ? 'start' : index + stride >= n ? 'end' : 'middle' }]
  })
})
const last = computed(() => points.value[points.value.length - 1])
const marked = computed(() => points.value.slice(0, -1).filter(point => point.count > 0))
</script>

<template>
  <div ref="host" class="chart">
    <svg :viewBox="`0 0 ${width} ${HEIGHT}`" role="img" :aria-label="label">
      <defs>
        <linearGradient :id="`${uid}-fill`" x1="0" y1="0" x2="0" y2="1">
          <stop stop-color="var(--primary)" stop-opacity=".3" />
          <stop offset="1" stop-color="var(--primary)" stop-opacity="0" />
        </linearGradient>
        <linearGradient :id="`${uid}-line`" x1="0" y1="0" x2="1" y2="0">
          <stop stop-color="var(--primary)" />
          <stop offset="1" stop-color="var(--violet)" />
        </linearGradient>
      </defs>
      <g v-for="tick in ticks" :key="tick">
        <line
          class="chart-grid"
          :x1="LEFT"
          :x2="geometry.right"
          :y1="geometry.y(tick)"
          :y2="geometry.y(tick)"
          :stroke-dasharray="tick === 0 ? undefined : '3 5'"
        />
        <text class="chart-label" :x="34" :y="geometry.y(tick) + 3.5" text-anchor="end">{{ tick }}</text>
      </g>
      <text v-for="item in labels" :key="item.index" class="chart-label" :x="item.x" y="228" :text-anchor="item.anchor">{{ item.text }}</text>
      <path :d="area" :fill="`url(#${uid}-fill)`" />
      <path :d="path" fill="none" stroke="var(--primary)" stroke-opacity=".16" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" />
      <path
        :key="drawn"
        class="chart-line"
        :d="path"
        pathLength="1"
        fill="none"
        :stroke="`url(#${uid}-line)`"
        stroke-width="2.5"
        stroke-dasharray="1 1"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <!-- The hours with a message get a dot; the last hour is marked whether or not it had one. -->
      <circle
        v-for="point in marked"
        :key="point.x"
        :cx="point.x"
        :cy="point.y"
        r="2.3"
        fill="var(--card)"
        stroke="var(--primary)"
        stroke-width="1.5"
      />
      <circle v-if="last" :cx="last.x" :cy="last.y" r="7" fill="var(--primary)" fill-opacity=".2" />
      <circle v-if="last" :cx="last.x" :cy="last.y" r="4" fill="var(--primary)" stroke="var(--card)" stroke-width="2" />
    </svg>
  </div>
</template>
