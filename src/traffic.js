import { isObject } from './util.js';

// The only question this module answers: how many core requests does NeoLuna
// actually emit, per action, per hour, and how much of the repeat traffic did
// the read cache absorb. It deliberately does not estimate OIDB command codes —
// the OneBot action name is what the operator can act on.
const families = {
  members: new Set(['members', 'get_group_member_list', 'get_group_member_info']),
  profile: new Set(['login_info', 'loginInfo', 'get_stranger_info']),
  lists: new Set(['friends', 'groups', 'get_friend_list', 'get_group_list', 'get_group_info']),
  messages: new Set(['send', 'send_msg', 'send_private_msg', 'send_group_msg']),
  recall: new Set(['recall', 'delete_msg'])
};

export function trafficFamily(label) {
  for (const [family, names] of Object.entries(families)) if (names.has(label)) return family;
  return 'other';
}

// Guardrails for the report, not Tencent thresholds. SnowLuma's source records
// an account ban 7 days after one member-list command crossed ~1k requests per
// hour, so that number is the critical line and a third of it is the warning.
export const trafficThresholds = Object.freeze({ warnPerHour: 300, criticalPerHour: 1000, minSamples: 10 });

export class TrafficMeter {
  constructor({ clock = Date.now, bucketMs = 60000, buckets = 120 } = {}) {
    this.clock = clock; this.bucketMs = bucketMs; this.maxBuckets = buckets;
    this.startedAt = null; this.total = 0; this.byAction = new Map(); this.byFamily = new Map();
    this.ring = new Map();
  }
  start(time = this.clock()) { this.startedAt = time; }
  bucketOf(time) {
    const key = Math.floor(time / this.bucketMs);
    let bucket = this.ring.get(key);
    if (!bucket) { bucket = new Map(); this.ring.set(key, bucket); }
    return bucket;
  }
  record(label, time = this.clock()) {
    if (typeof label !== 'string' || !label) return;
    const family = trafficFamily(label);
    this.total++;
    this.byAction.set(label, (this.byAction.get(label) ?? 0) + 1);
    this.byFamily.set(family, (this.byFamily.get(family) ?? 0) + 1);
    const bucket = this.bucketOf(time);
    bucket.set(family, (bucket.get(family) ?? 0) + 1);
    // Bounded memory: drop whole minutes once the ring is longer than the window.
    if (this.ring.size > this.maxBuckets) {
      const oldest = Math.min(...this.ring.keys());
      this.ring.delete(oldest);
    }
  }
  snapshot(time = this.clock()) {
    const cutoff = Math.floor(time / this.bucketMs) - 60;
    const lastHour = new Map(), peak = new Map();
    for (const [key, bucket] of this.ring) {
      if (key <= cutoff) continue;
      for (const [family, count] of bucket) {
        lastHour.set(family, (lastHour.get(family) ?? 0) + count);
        if (count > (peak.get(family)?.count ?? 0)) peak.set(family, { count, bucket: key * this.bucketMs });
      }
    }
    const entries = map => Object.fromEntries([...map.entries()].sort((a, b) => b[1] - a[1]));
    return {
      started_at: this.startedAt, now: time,
      online_ms: this.startedAt === null ? null : Math.max(0, time - this.startedAt),
      total: this.total,
      by_action: entries(this.byAction),
      by_family: entries(this.byFamily),
      last_hour: Object.fromEntries(lastHour),
      peak_per_minute: Object.fromEntries([...peak.entries()].map(([family, value]) => [family, value]))
    };
  }
}

// Pure: the report script and the tests share one implementation.
export function summarizeTraffic(snapshot, thresholds = trafficThresholds) {
  if (!isObject(snapshot) || typeof snapshot.total !== 'number')
    throw new Error('Traffic snapshot is not usable');
  const hours = snapshot.online_ms && snapshot.online_ms > 0 ? snapshot.online_ms / 3600000 : null;
  const perHour = {};
  for (const [family, count] of Object.entries(snapshot.by_family ?? {}))
    perHour[family] = hours ? Math.round(count / hours) : null;
  const findings = [];
  const watched = ['members', 'profile', 'lists'];
  for (const family of watched) {
    const rate = snapshot.last_hour?.[family] ?? 0;
    if (rate >= thresholds.criticalPerHour)
      findings.push({ level: 'critical', family, count_last_hour: rate,
        message: `${family} 近一小时 ${rate} 次，已超过同类封号样例的量级（>${thresholds.criticalPerHour}/h）。提高对应 TTL 或让调用方使用 no_cache 之外的分页。` });
    else if (rate >= thresholds.warnPerHour)
      findings.push({ level: 'warn', family, count_last_hour: rate,
        message: `${family} 近一小时 ${rate} 次，接近风险区间，先确认调用方是否在每条消息上查询。` });
  }
  const cache = snapshot.cache ?? null;
  const served = cache ? (cache.hits ?? 0) + (cache.coalesced ?? 0) : 0;
  const requested = cache ? served + (cache.misses ?? 0) : 0;
  if (cache) findings.push({ level: 'info', family: 'cache',
    merge_ratio: requested ? Number((served / requested).toFixed(3)) : null,
    message: `读缓存吸收了 ${served}/${requested} 次重复查询（hits ${cache.hits}, coalesced ${cache.coalesced}, misses ${cache.misses}）。` });
  const total = snapshot.total ?? 0;
  const verdict = total < thresholds.minSamples ? 'insufficient_data'
    : findings.some(f => f.level === 'critical') ? 'fan_out_risk'
      : findings.some(f => f.level === 'warn') ? 'moderate' : 'no_fan_out';
  return { verdict, online_hours: hours === null ? null : Number(hours.toFixed(3)), total, per_hour: perHour,
    last_hour: snapshot.last_hour ?? {}, peak_per_minute: snapshot.peak_per_minute ?? {}, cache, findings,
    thresholds };
}
