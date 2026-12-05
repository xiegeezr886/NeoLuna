<script setup lang="ts">
import { computed } from 'vue'
import { t } from '../../i18n'
import { store } from '../data'
import { range, type Range } from '../preferences'
import { average, count, hourOf } from '../format'
import { page } from '../navigation'
import EventRow from '../components/EventRow.vue'
import GatewayCard from '../components/GatewayCard.vue'
import Icon from '../components/Icon.vue'
import PageBanners from '../components/PageBanners.vue'
import PanelCard from '../components/PanelCard.vue'
import SegmentedControl from '../components/SegmentedControl.vue'
import StatTile from '../components/StatTile.vue'
import TrafficChart from '../components/TrafficChart.vue'

// The overview: four counts, the day's traffic, the gateway, and what came in last.
const overview = computed(() => store.overview)
const totals = computed(() => overview.value?.totals ?? null)
const recent = computed(() => (overview.value?.events ?? []).slice(0, 4))

// The hours the chart shows, and what is said about them.
const rangeOptions = [6, 12, 24].map(hours => ({ value: hours, label: `${hours}h`, title: t('traffic.rangeTitle', { n: hours }) }))
function chooseRange(value: string | number) {
  range.value = value as Range
}
const hours = computed(() => (overview.value?.buckets ?? []).slice(-range.value))
const total = computed(() => hours.value.reduce((sum, bucket) => sum + bucket.count, 0))
// The first hour with the most; ties keep the earlier one.
const peak = computed(() => hours.value.reduce((best, bucket) => (bucket.count > best.count ? bucket : best), hours.value[0]))
const mean = computed(() => (hours.value.length ? total.value / hours.value.length : 0))
const current = computed(() => hours.value[hours.value.length - 1]?.count ?? 0)
// Without a database there is no chart, only the reason.
const noChart = computed(() => t((overview.value?.storage ?? 'missing') === 'missing' ? 'banner.missing' : 'banner.unavailable'))
// A queue earns its hue only once something is in it; until then it stays quiet.
const pendingTone = computed<'amber' | 'neutral'>(() => ((totals.value?.pending ?? 0) > 0 ? 'amber' : 'neutral'))
const requestsTone = computed<'teal' | 'neutral'>(() => ((totals.value?.requests ?? 0) > 0 ? 'teal' : 'neutral'))
</script>

<template>
  <div class="console-inner">
    <PageBanners />

    <div class="stats">
      <StatTile
        icon="message-circle"
        tone="primary"
        :label="t('stat.received')"
        :value="totals?.received ?? null"
        :desc="t('stat.received.sub')"
        :buckets="overview?.buckets"
      />
      <StatTile icon="activity" tone="violet" :label="t('stat.actions')" :value="totals?.actions ?? null" :desc="t('stat.actions.sub')" />
      <StatTile icon="inbox" :tone="pendingTone" :label="t('stat.pending')" :value="totals?.pending ?? null" :desc="t('stat.pending.sub')" />
      <StatTile icon="user-plus" :tone="requestsTone" :label="t('stat.requests')" :value="totals?.requests ?? null" :desc="t('stat.requests.sub')" />
    </div>

    <div class="overview-rows">
      <div class="overview-split">
        <PanelCard eyebrow="TRAFFIC" :title="t('traffic.title')" :subtitle="t('traffic.sub')" icon="sparkles">
          <template #tools>
            <SegmentedControl :model-value="range" :options="rangeOptions" :label="t('traffic.range')" @update:model-value="chooseRange" />
          </template>
          <template v-if="totals">
            <div class="traffic-figures">
              <p class="traffic-amount">{{ count(total) }}<span>{{ t('traffic.received') }}</span></p>
              <dl class="traffic-facts">
                <div>{{ t('traffic.peak') }} <b>{{ count(peak?.count ?? 0) }}</b> · {{ peak ? hourOf(peak.at) : '' }}</div>
                <div>{{ t('traffic.hour') }} <b>{{ count(current) }}</b></div>
                <div>{{ t('traffic.average') }} <b>{{ average(mean) }}</b> {{ t('traffic.perHour') }}</div>
              </dl>
            </div>
            <TrafficChart :buckets="hours" :label="t('traffic.chart', { n: total })" :drawn="range" />
          </template>
          <div v-else class="chart-note">
            <span class="icon-chip" data-tone="muted"><Icon name="inbox" :size="18" /></span>
            <span>{{ noChart }}</span>
          </div>
        </PanelCard>
        <GatewayCard />
      </div>

      <PanelCard eyebrow="ACTIVITY" :title="t('activity.title')" icon="bell">
        <template #tools>
          <a class="card-link" :href="page('logs').hash">{{ t('activity.all') }} →</a>
        </template>
        <ul v-if="recent.length" class="events">
          <EventRow v-for="event in recent" :key="event.key" :event="event" />
        </ul>
        <p v-else class="empty">{{ t('activity.empty') }}</p>
      </PanelCard>
    </div>
  </div>
</template>
