import { ApiError, isObject, safeNumber } from './util.js';

// The read cache collapses repeats, but it cannot help when every key is new —
// a group scan, a member enumeration, a plugin walking a stranger list. SnowLuma
// bounds that case with a concurrency cap and a per-operation item limit; a
// gateway that hands work to one serialised worker needs the equivalent in the
// time dimension: a hard number of cache misses per family per minute.
//
// The defaults sit deliberately under the only magnitude we have evidence for
// (SnowLuma's source records a 7-day ban after one member-list command crossed
// ~1k/h, i.e. ~16/min). They are local guardrails, not published thresholds, and
// they are meant to be raised consciously rather than discovered after a ban.
export const readBudgetDefaults = Object.freeze({
  enabled: true,
  membersPerMinute: 15,
  profilePerMinute: 8,
  listsPerMinute: 15
});

// Buckets match the read cache's own kind names so one vocabulary covers both.
const kinds = new Set(['members', 'profile', 'list', 'other']);

export function readBudgetPolicy(input = {}) {
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(readBudgetDefaults, key)))
    throw new Error('acidify.readBudget contains an unknown option or is not an object');
  const policy = { ...readBudgetDefaults, ...input };
  if (typeof policy.enabled !== 'boolean') throw new Error('readBudget.enabled must be boolean');
  for (const key of ['membersPerMinute', 'profilePerMinute', 'listsPerMinute']) {
    policy[key] = safeNumber(policy[key], `readBudget.${key}`, 1);
    if (policy[key] > 6000) throw new Error(`readBudget.${key} is too large`);
  }
  return policy;
}

const limitKey = kind => kind === 'members' ? 'membersPerMinute' : kind === 'profile' ? 'profilePerMinute' : 'listsPerMinute';

export class ReadBudget {
  constructor({ policy, clock = Date.now, windowMs = 60000 } = {}) {
    this.policy = readBudgetPolicy(policy);
    this.clock = clock; this.windowMs = windowMs;
    this.taken = new Map(); this.refused = new Map();
  }
  limit(kind) { return this.policy[limitKey(kinds.has(kind) ? kind : 'other')]; }
  // Returns the ms to wait before this family is allowed again, or 0 when the
  // call may proceed. A refused call is NOT recorded, so a caller that backs off
  // is not punished twice.
  check(kind, time = this.clock()) {
    if (!this.policy.enabled) return 0;
    const bucket = kinds.has(kind) ? kind : 'other';
    const recent = (this.taken.get(bucket) ?? []).filter(at => at > time - this.windowMs);
    this.taken.set(bucket, recent);
    const limit = this.limit(bucket);
    if (recent.length < limit) return 0;
    this.refused.set(bucket, (this.refused.get(bucket) ?? 0) + 1);
    return Math.max(1, recent[0] + this.windowMs - time);
  }
  record(kind, time = this.clock()) {
    if (!this.policy.enabled) return;
    const bucket = kinds.has(kind) ? kind : 'other';
    const recent = (this.taken.get(bucket) ?? []).filter(at => at > time - this.windowMs);
    recent.push(time);
    this.taken.set(bucket, recent);
  }
  take(kind, time = this.clock()) {
    const wait = this.check(kind, time);
    if (wait) throw new ApiError(1429, `Local read budget for ${kind} is exhausted; retry in ${wait} ms or raise acidify.readBudget`, 'READ_BUDGET');
    this.record(kind, time);
  }
  status(time = this.clock()) {
    const usage = {};
    for (const bucket of kinds) {
      const recent = (this.taken.get(bucket) ?? []).filter(at => at > time - this.windowMs);
      usage[bucket] = { used_last_minute: recent.length, limit: this.limit(bucket), refused: this.refused.get(bucket) ?? 0 };
    }
    return { enabled: this.policy.enabled, policy: this.policy, window_ms: this.windowMs, usage };
  }
}
