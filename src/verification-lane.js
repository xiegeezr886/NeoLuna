import { ApiError, isObject, safeNumber } from './util.js';

// The server's verification demand (NTLogin EasyLogin errCode 140022011 with a
// non-empty `unusualDeviceCheckSig`) is an answerable challenge: the pinned core
// turns the signature into TLV 0x11 on a QR login, and the phone confirms it.
// This lane is the local policy around that window — how long we wait, how many
// demands we accept per day, and what state the rest of the process must be in
// while a human is being asked. Every threshold below is NeoLuna's own; QQ
// publishes none of them.
export const verificationDefaults = Object.freeze({
  enabled: true,
  // A QR window is minutes, not hours. Past this, the session is treated as
  // unanswered and the process exits cleanly instead of idling on a dead socket.
  deadlineMs: 180000,
  // Both limits below are off (0) since 2026-12-05: the operator removed every
  // local login restriction. Set them to opt back in. A cooldown applies after a
  // challenge that produced no human answer, and never after a *completed* one:
  // a confirmed phone is an answer, not a reason to keep the socket idle.
  cooldownMs: 0,
  // A daily ceiling. Above it the route (not the parameter) has to change.
  maxPerDay: 0,
  // The QR state poll (0x12) is a login-service command, so the interval is part
  // of what the server sees. Polling every 3s for a 180s window spends 60
  // requests on one confirmation; 5s spends 36 and still confirms fast enough
  // for a human holding a phone.
  queryIntervalMs: 5000
});

export function verificationPolicy(input) {
  if (input === undefined) input = {};
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(verificationDefaults, key)))
    throw new Error('acidify.verification contains an unknown option or is not an object');
  const policy = { ...verificationDefaults, ...input };
  if (typeof policy.enabled !== 'boolean') throw new Error('verification.enabled must be boolean');
  for (const [key, min, max] of [['deadlineMs', 1000, 900000], ['cooldownMs', 0, 86400000],
    ['maxPerDay', 0, 64], ['queryIntervalMs', 1000, 30000]]) {
    policy[key] = safeNumber(policy[key], `verification.${key}`, min);
    if (policy[key] > max) throw new Error(`verification.${key} is too large`);
  }
  return policy;
}

export class VerificationLane {
  constructor({ policy, clock = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
    history = [], onChange = () => {} } = {}) {
    this.policy = verificationPolicy(policy);
    this.clock = clock; this.setTimer = setTimer; this.clearTimer = clearTimer; this.onChange = onChange;
    this.history = Array.isArray(history) ? history.filter(isObject).slice(-64) : [];
    this.state = this.policy.enabled ? 'idle' : 'disabled';
    this.startedAt = null; this.deadlineAt = null; this.source = null; this.serverCode = null;
    this.outcome = null; this.timer = undefined; this.reject = undefined;
  }
  recent() {
    const since = this.clock() - 86400000;
    return this.history.filter(entry => Number.isInteger(entry.at) && entry.at > since);
  }
  status() {
    const remaining = this.state === 'awaiting_user' && Number.isInteger(this.deadlineAt)
      ? Math.max(0, this.deadlineAt - this.clock()) : null;
    return { enabled: this.policy.enabled, state: this.state, blocking: this.state === 'awaiting_user',
      source: this.source, server_code: this.serverCode, started_at: this.startedAt, deadline_at: this.deadlineAt,
      remaining_ms: remaining, cooldown_remaining_ms: this.cooldownRemaining(), outcome: this.outcome,
      attempts_24h: this.recent().length,
      max_per_day: this.policy.maxPerDay, deadline_ms: this.policy.deadlineMs,
      query_interval_ms: this.policy.queryIntervalMs,
      last: this.history.at(-1) ?? null };
  }
  // Only an attempt that ended without a human starts the cooldown. A completed
  // challenge proves the phone is in reach; throttling that case would turn an
  // answerable demand into a kick, which is the exact failure v3 was written to
  // remove.
  cooldownRemaining(now = this.clock()) {
    const last = this.history.at(-1);
    if (!last || !Number.isInteger(last.at) || !['unanswered', 'abandoned'].includes(last.outcome)) return 0;
    return Math.max(0, last.at + this.policy.cooldownMs - now);
  }
  assertIdle() {
    if (this.state === 'awaiting_user')
      throw new ApiError(1503, 'A server verification challenge is pending; the session cannot send requests', 'VERIFICATION_REQUIRED');
  }
  // The caller has already established that this is an answerable demand. Rooms
  // where no human can answer are not worth opening: the lane refuses instead.
  // `context` is diagnostic only (ticket age, renewal count, recent traffic); it
  // is stored with the attempt so a later report can tell what preceded a demand
  // instead of guessing from the clock.
  begin({ source = 'renewal', serverCode = null, context = null } = {}) {
    if (!this.policy.enabled) throw new ApiError(1405, 'The verification lane is disabled; the session ends on a demand', 'VERIFICATION_DISABLED');
    if (this.state === 'awaiting_user') return this.status();
    const now = this.clock();
    const recent = this.recent();
    if (this.policy.maxPerDay > 0 && recent.length >= this.policy.maxPerDay)
      throw new ApiError(1429, `Local verification budget reached (${recent.length} in 24h); this route is no longer viable for the account`, 'VERIFICATION_BUDGET');
    const cooldown = this.cooldownRemaining(now);
    if (cooldown > 0)
      throw new ApiError(1429, `Local verification cooldown: ${cooldown} ms remain before another window opens`, 'VERIFICATION_COOLDOWN');
    this.state = 'awaiting_user'; this.source = source; this.serverCode = Number.isInteger(serverCode) ? serverCode : null;
    this.startedAt = now; this.deadlineAt = now + this.policy.deadlineMs;
    this.outcome = null;
    this.history.push({ at: this.startedAt, source: this.source, server_code: this.serverCode, outcome: 'pending',
      ...(isObject(context) ? { context } : {}) });
    // 64 is the configurable ceiling of `maxPerDay`; a shorter ring would silently
    // discard attempts and make the budget unenforceable above that count.
    this.history = this.history.slice(-64);
    this.change();
    return this.status();
  }
  // Resolves only to signal that the deadline passed; the caller races it against
  // the core's login promise, which resolves when the phone confirms.
  wait() {
    if (this.state !== 'awaiting_user') return Promise.resolve(this.status());
    return new Promise((resolve, reject) => {
      this.timer = this.setTimer(() => {
        const error = new ApiError(1503, 'The verification challenge was not answered before its deadline',
          'SESSION_VERIFICATION_UNANSWERED');
        this.settle('unanswered', error.code);
        reject(error);
      }, this.policy.deadlineMs);
    });
  }
  complete() { if (this.state === 'awaiting_user') this.settle('completed', null); return this.status(); }
  abandon(code = 'SESSION_VERIFICATION_FAILED') { if (this.state === 'awaiting_user') this.settle('abandoned', code); return this.status(); }
  settle(state, code) {
    this.state = state; this.outcome = code ?? state;
    if (this.timer !== undefined) { this.clearTimer(this.timer); this.timer = undefined; }
    const entry = this.history.at(-1);
    if (entry && entry.at === this.startedAt && entry.outcome === 'pending') entry.outcome = this.state;
    this.change();
  }
  change() { try { this.onChange(this.status()); } catch { /* Status reporting never decides the session. */ } }
  stop() {
    if (this.timer !== undefined) { this.clearTimer(this.timer); this.timer = undefined; }
  }
}
