import { ApiError, isObject, safeNumber } from './util.js';

export function renewalPolicy(input = {}) {
  // A server security challenge is not evidence of ticket expiry. Extra
  // authentication remains opt-in until its effect is verified for this route.
  const defaults = { enabled: false, intervalMs: 7200000, timeoutMs: 90000, drainTimeoutMs: 30000 };
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(defaults, key)))
    throw new Error('acidify.sessionRenewal contains an unknown option or is not an object');
  const policy = { ...defaults, ...input };
  if (typeof policy.enabled !== 'boolean') throw new Error('sessionRenewal.enabled must be boolean');
  for (const [key, min, max] of [['intervalMs', 60000, 86400000], ['timeoutMs', 1000, 120000], ['drainTimeoutMs', 1000, 60000]]) {
    policy[key] = safeNumber(policy[key], `sessionRenewal.${key}`, min);
    if (policy[key] > max) throw new Error(`sessionRenewal.${key} is too large`);
  }
  return policy;
}

// Uses the credential issue time, never process uptime. A service restart must
// not postpone renewal of an already old ticket. No QR login or retry fallback.
export class SessionRenewal {
  constructor({ policy, credentials, drain, renew, onChange = () => {}, onFailure,
    clock = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    this.policy = renewalPolicy(policy); this.credentials = credentials; this.drain = drain; this.renew = renew;
    this.onChange = onChange; this.onFailure = onFailure; this.clock = clock;
    this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.phase = 'unstarted'; this.successes = 0; this.busy = false;
  }
  status() {
    return { enabled: this.policy.enabled, phase: this.phase, busy: this.busy, successes: this.successes,
      next_at: this.nextAt ?? null, last_attempt_at: this.lastAttemptAt ?? null,
      last_success_at: this.lastSuccessAt ?? null, last_failure: this.lastFailure ?? null };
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
    this.nextAt = issued === null ? this.clock() : issued + this.policy.intervalMs;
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
        (before !== null && after.issuedAt <= before) || after.issuedAt + this.policy.intervalMs <= this.clock())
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
