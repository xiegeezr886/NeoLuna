import { ApiError, isObject, safeNumber } from './util.js';

export function renewalPolicy(input = {}) {
  // Renewal is the only maintenance step that talks to the login service, and the
  // only machine-readable place where the server can say "confirm this device"
  // (SessionRenewalException with an unusualSig). Leaving it off — the v2 default
  // — does not remove the demand; it removes the process's ability to see and
  // answer it, and leaves blind kicks as the only inbound signal.
  const defaults = { enabled: true, intervalMs: 7200000, minIntervalMs: 0, jitterMs: 600000, timeoutMs: 90000, drainTimeoutMs: 30000 };
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(defaults, key)))
    throw new Error('acidify.sessionRenewal contains an unknown option or is not an object');
  const policy = { ...defaults, ...input };
  if (typeof policy.enabled !== 'boolean') throw new Error('sessionRenewal.enabled must be boolean');
  for (const [key, min, max] of [['intervalMs', 60000, 86400000], ['minIntervalMs', 0, 86400000], ['jitterMs', 0, 3600000],
    ['timeoutMs', 1000, 120000], ['drainTimeoutMs', 1000, 60000]]) {
    policy[key] = safeNumber(policy[key], `sessionRenewal.${key}`, min);
    if (policy[key] > max) throw new Error(`sessionRenewal.${key} is too large`);
  }
  if (policy.minIntervalMs > policy.intervalMs)
    throw new Error('sessionRenewal.minIntervalMs must not be larger than intervalMs');
  return policy;
}

// Uses the credential issue time, never process uptime. A service restart must
// not postpone renewal of an already old ticket. No QR login or retry fallback.
export class SessionRenewal {
  constructor({ policy, credentials, drain, renew, onChange = () => {}, onFailure,
    ttlHint = () => null, random = Math.random, clock = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    this.policy = renewalPolicy(policy); this.credentials = credentials; this.drain = drain; this.renew = renew;
    this.onChange = onChange; this.onFailure = onFailure; this.clock = clock;
    this.ttlHint = ttlHint; this.random = random;
    this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.phase = 'unstarted'; this.successes = 0; this.busy = false;
  }
  status() {
    return { enabled: this.policy.enabled, phase: this.phase, busy: this.busy, successes: this.successes,
      next_at: this.nextAt ?? null, last_attempt_at: this.lastAttemptAt ?? null, jitter_ms: this.policy.jitterMs,
      last_success_at: this.lastSuccessAt ?? null, last_failure: this.lastFailure ?? null };
  }
  // A fixed `issued + interval` is a machine signature: every renewal lands the
  // same distance from the ticket timestamp, every time. Two knobs make the
  // schedule less regular without ever moving it later:
  //  - `ttlHint()` is the shortest ticket lifetime this account has already been
  //    observed to survive (from offline-history). Renewing at 80% of it keeps a
  //    margin before the boundary instead of aiming at the old 2h default.
  //  - jitter is subtracted, never added. Arriving after the ticket expired is
  //    the one outcome the timer exists to prevent.
  nextAtDelay() {
    let base = this.policy.intervalMs;
    const hint = this.ttlHint();
    if (Number.isFinite(hint) && hint > 0) base = Math.min(base, Math.floor(hint * 0.8));
    // Jitter may take at most half of the base. A window wider than the interval
    // (or than a short observed lifetime) would otherwise land every renewal on
    // the one-minute floor, which is the opposite of an irregular schedule.
    const early = this.policy.jitterMs ? Math.floor(this.random() * Math.min(this.policy.jitterMs, base / 2)) : 0;
    // The lifetime hint can pull the schedule far below the configured interval
    // when several sessions ended early; every renewal is a login the server sees,
    // so a floor keeps a bad week from turning into a login every half hour.
    return Math.max(60000, this.policy.minIntervalMs ?? 0, base - early);
  }
  change(phase) { this.phase = phase; this.onChange(this.status()); }
  start() {
    if (this.phase !== 'unstarted') throw new Error('Session renewal can only be started once');
    this.schedule();
  }
  schedule() {
    if (this.stopped) return;
    if (!this.policy.enabled) { this.change('disabled'); return; }
    const credentials = this.credentials();
    if (!credentials.hasA1) { this.change('unavailable'); return; }
    const issued = credentials.issuedAt;
    if (issued !== null && (!Number.isSafeInteger(issued) || issued < 0 || issued > this.clock() + 300000))
      return this.fail(new ApiError(1503, 'Credential issue time is invalid', 'SESSION_CLOCK_INVALID'));
    this.nextAt = issued === null ? this.clock() : issued + this.nextAtDelay();
    this.change('scheduled');
    this.timer = this.setTimer(() => { this.task = this.run(); }, Math.max(0, this.nextAt - this.clock()));
  }
  async deadline(operation, timeoutMs, code) {
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(operation), new Promise((_, reject) => {
        timer = this.setTimer(() => reject(new ApiError(1503, 'Session maintenance deadline exceeded', code)), timeoutMs);
      })]);
    } finally { this.clearTimer(timer); }
  }
  async run() {
    if (this.stopped || this.busy) return;
    this.busy = true; this.nextAt = null; this.lastAttemptAt = this.clock();
    try {
      this.change('draining');
      await this.deadline(this.drain, this.policy.drainTimeoutMs, 'SESSION_RENEWAL_DRAIN_TIMEOUT');
      if (this.stopped) return;
      const before = this.credentials().issuedAt;
      this.change('renewing');
      await this.deadline(this.renew, this.policy.timeoutMs, 'SESSION_RENEWAL_TIMEOUT');
      if (this.stopped) return;
      const after = this.credentials();
      if (!after.hasA1 || after.issuedAt === null || !Number.isSafeInteger(after.issuedAt) || after.issuedAt > this.clock() + 300000 ||
        (before !== null && after.issuedAt <= before) || after.issuedAt + this.nextAtDelay() <= this.clock())
        throw new ApiError(1503, 'Renewal returned without fresh credentials', 'SESSION_RENEWAL_NO_FRESH_TICKET');
      this.lastSuccessAt = this.clock(); this.successes++; this.busy = false;
      this.schedule();
    } catch (error) { if (!this.stopped) this.fail(error); }
  }
  fail(error) {
    this.busy = false; this.nextAt = null; this.lastFailure = error.code ?? 'SESSION_RENEWAL_FAILED';
    this.stopped = true; this.clearTimer(this.timer); this.change('failed'); this.onFailure(error);
  }
  stop() { this.stopped = true; this.clearTimer(this.timer); }
}
