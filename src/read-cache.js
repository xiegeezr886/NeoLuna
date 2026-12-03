import { isObject, safeNumber } from './util.js';

// A busy OneBot application can call one identity query per inbound message.
// SnowLuma's source records the outcome of exactly that pattern against OIDB
// 0xfe7_3: sustained >1k/h trips Tencent risk-control and bans the account for
// seven days. Pacing alone cannot fix it — 500 ms between calls still allows
// 7200 queries an hour. The fan-out has to be collapsed before it leaves the
// process, which is what this cache does: a freshness window plus single-flight
// de-duplication of concurrent callers.
//
// These TTLs are NeoLuna's own choice, not a published Tencent threshold.
export const readCacheDefaults = Object.freeze({
  enabled: true,
  listTtlMs: 120000,
  memberListTtlMs: 60000,
  profileTtlMs: 300000,
  maxEntries: 512
});

const kinds = new Set(['list', 'members', 'profile']);

export function readCachePolicy(input = {}) {
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(readCacheDefaults, key)))
    throw new Error('acidify.readCache contains an unknown option or is not an object');
  const policy = { ...readCacheDefaults, ...input };
  if (typeof policy.enabled !== 'boolean') throw new Error('readCache.enabled must be boolean');
  for (const key of ['listTtlMs', 'memberListTtlMs', 'profileTtlMs']) {
    policy[key] = safeNumber(policy[key], `readCache.${key}`, 0);
    if (policy[key] > 86400000) throw new Error(`readCache.${key} is too large`);
  }
  policy.maxEntries = safeNumber(policy.maxEntries, 'readCache.maxEntries', 1);
  if (policy.maxEntries > 100000) throw new Error('readCache.maxEntries is too large');
  return policy;
}

export class ReadCache {
  constructor({ policy, clock = Date.now, budget } = {}) {
    this.policy = readCachePolicy(policy);
    this.clock = clock; this.budget = budget;
    this.fresh = new Map(); this.inflight = new Map();
    this.hits = 0; this.misses = 0; this.coalesced = 0; this.failures = 0; this.evictions = 0;
  }
  ttl(kind) {
    if (!kinds.has(kind)) throw new Error('Unknown read cache kind');
    return this.policy[kind === 'members' ? 'memberListTtlMs' : kind === 'profile' ? 'profileTtlMs' : 'listTtlMs'];
  }
  // A rejected loader is never cached: the next caller retries. Concurrent
  // callers share one in-flight load so a burst cannot become a burst of queries.
  // Async so every refusal (including the read budget) arrives as a rejection
  // rather than a synchronous throw from a call site that expects a promise.
  async get(key, kind, load, { force = false } = {}) {
    if (!this.policy.enabled) return Promise.resolve().then(load);
    const ttl = this.ttl(kind);
    if (!force && ttl > 0) {
      const hit = this.fresh.get(key);
      if (hit && this.clock() - hit.at < ttl) {
        this.hits++;
        // Refresh recency so the bounded map evicts genuinely cold keys.
        this.fresh.delete(key); this.fresh.set(key, hit);
        return Promise.resolve(hit.value);
      }
    }
    const existing = this.inflight.get(key);
    if (existing) { this.coalesced++; return existing; }
    // A call that joins an in-flight load costs nothing extra; only a call that
    // would put a new request on the wire is charged against the family budget.
    if (this.budget) this.budget.take(kind, this.clock());
    this.misses++;
    const task = (async () => {
      try {
        const value = await load();
        if (ttl > 0) { this.store(key, value, kind); }
        return value;
      } catch (error) { this.failures++; throw error; }
      finally { this.inflight.delete(key); }
    })();
    this.inflight.set(key, task);
    return task;
  }
  store(key, value, kind) {
    if (this.policy.maxEntries && this.fresh.size >= this.policy.maxEntries && !this.fresh.has(key)) {
      // Insertion order is recency order here, so the first key is the coldest.
      const oldest = this.fresh.keys().next();
      if (!oldest.done) { this.fresh.delete(oldest.value); this.evictions++; }
    }
    this.fresh.delete(key);
    this.fresh.set(key, { at: this.clock(), value, kind });
  }
  clear() { this.fresh.clear(); this.inflight.clear(); }
  status() {
    return { enabled: this.policy.enabled, policy: this.policy, entries: this.fresh.size,
      in_flight: this.inflight.size, hits: this.hits, misses: this.misses, coalesced: this.coalesced,
      failures: this.failures, evictions: this.evictions, budget: this.budget?.status(this.clock()) ?? null };
  }
}
