import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { InstanceLock } from './instance-lock.js';
import { ApiError, isObject, safeNumber } from './util.js';
import { operations } from './operations.js';

// Opt-in limits, listed so a cautious operator can turn the former set back on
// (`acidify.safety` in a config, or `policy: safetyLimits` in code). None is
// active by default: on 2026-12-05 the operator removed every local login and
// send restriction, so the account stands or falls with the server's judgement.
export const safetyLimits = Object.freeze({
  loginMinIntervalMs: 300000, offlineCooldownMs: 1800000, maxOfflineCooldownMs: 21600000,
  // A session that dies before it ever got going was refused, not expired. Five
  // logins in three hours on 2026-12-03 turned a 110-minute session into a
  // 3-minute one; both limits exist to stop that spiral.
  shortSessionMs: 600000, loginsPerHour: 2,
  rpcMinIntervalMs: 500, mutationMinIntervalMs: 3000,
  mutationsPerMinute: 10, duplicateWindowMs: 60000, unknownCooldownMs: 60000
});
// Zero means off. What stays active without any limit does not restrict the
// account: the lock, the profile binding and the bookkeeping `pnpm report` reads.
export const safetyDefaults = Object.freeze(Object.fromEntries(Object.keys(safetyLimits).map(key => [key, 0])));

export function safetyPolicy(input = {}) {
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(safetyDefaults, key)))
    throw new Error('acidify.safety contains an unknown option or is not an object');
  const policy = { ...safetyDefaults, ...input };
  for (const key of Object.keys(policy)) {
    policy[key] = safeNumber(policy[key], `safety.${key}`);
    if (policy[key] > (key === 'mutationsPerMinute' ? 120 : 86400000)) throw new Error(`safety.${key} is too large`);
  }
  if (policy.maxOfflineCooldownMs < policy.offlineCooldownMs)
    throw new Error('safety.maxOfflineCooldownMs must not be smaller than offlineCooldownMs');
  return policy;
}

const hash = value => createHash('sha256').update(value).digest('hex');
const fingerprint = value => hash(JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() :
  isObject(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item));
// Exported so the explicit migration tool and this guard cannot drift apart.
export const accountProfileFingerprint = value => fingerprint(value);
export const mutatingRpc = (method, args) => ['send', 'recall'].includes(method) ||
  (method === 'invoke' && operations[args[0]]?.mutates === true);

// Owned by the protocol worker, so a parent crash cannot release the account lock
// while the old worker still has a live session. State survives gateway restarts.
export class AccountSafety {
  constructor(account, { root = join(homedir(), '.neoluna', 'accounts'), clock = Date.now, policy } = {}) {
    this.clock = clock; this.policy = safetyPolicy(policy);
    const directory = join(root, hash(String(account)));
    try { this.lock = new InstanceLock(directory, 'protocol'); }
    catch (error) {
      if (error.code === 'INSTANCE_IN_USE') throw new ApiError(1509, 'Another NeoLuna protocol worker owns this account', 'ACCOUNT_IN_USE');
      throw error;
    }
    try {
      this.db = new DatabaseSync(join(directory, 'safety.sqlite'));
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS safety (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);');
      this.state = JSON.parse(this.db.prepare('SELECT body FROM safety WHERE id=1').get()?.body ?? '{}');
      if (!isObject(this.state)) throw new Error('Invalid account safety state');
    } catch (error) { this.close(); throw error; }
  }
  save() { this.db.prepare('INSERT INTO safety VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(JSON.stringify(this.state)); }
  beginLogin(dataDir, appInfo) {
    const time = this.clock(), s = this.state;
    const profile = { directory: realpathSync(dataDir), appInfo: fingerprint(appInfo) };
    if (s.profile && (s.profile.directory !== profile.directory || s.profile.appInfo !== profile.appInfo))
      throw new ApiError(1509, 'Use the existing account data directory and protocol identity; migrate the profile explicitly before changing either', 'ACCOUNT_PROFILE_CHANGED');
    const until = Math.max(s.loginNotBefore ?? 0, s.offlineNotBefore ?? 0);
    if (time < until) throw new ApiError(1429, `Account login cooldown: retry after ${until - time} ms`, 'LOGIN_COOLDOWN');
    // Repeated logins are themselves the signal. Count attempts, including ones
    // that end in an expired QR: the server saw those too.
    const recent = (s.loginHistory ?? []).filter(at => at > time - 3600000);
    if (this.policy.loginsPerHour > 0 && recent.length >= this.policy.loginsPerHour)
      throw new ApiError(1429, `Local login budget reached (${recent.length} in the last hour); wait before trying again`, 'LOGIN_BUDGET');
    s.loginHistory = [...recent, time].slice(-64);
    s.profile = profile;
    s.loginNotBefore = time + this.policy.loginMinIntervalMs;
    this.save(); // Commit before constructing the core, whose constructor starts TCP.
  }
  recordOffline(category, { onlineMs } = {}) {
    const time = this.clock(), s = this.state, p = this.policy;
    // Every confirmed kick within the same day doubles the next backoff. Relogging
    // on a fixed short interval after repeated kicks is the behaviour that most
    // clearly turns one incident into an account-level problem.
    const history = (s.offlineHistory ?? []).filter(at => at > time - 86400000);
    history.push(time);
    s.offlineHistory = history.slice(-16);
    let cooldown = Math.min(p.offlineCooldownMs * 2 ** Math.max(0, history.length - 1), p.maxOfflineCooldownMs);
    // A session cut short before it could be used is a refusal, not an expiry:
    // retrying in 30 minutes would be refused the same way, and each retry makes
    // the next one worse. Go straight to the ceiling instead.
    const short = Number.isFinite(onlineMs) && p.shortSessionMs > 0 && onlineMs < p.shortSessionMs;
    if (short) {
      cooldown = p.maxOfflineCooldownMs;
      s.shortSessionKicks = (s.shortSessionKicks ?? 0) + 1;
    }
    s.offlineNotBefore = Math.max(s.offlineNotBefore ?? 0, time + cooldown);
    s.offlineCategory = category;
    s.offlineCount24h = history.length;
    this.save();
  }
  takeRpc(method, args) {
    const time = this.clock(), s = this.state, p = this.policy;
    const mutates = mutatingRpc(method, args);
    if (mutates && time < (s.unknownNotBefore ?? 0))
      throw new ApiError(1429, 'An earlier operation has an unknown outcome; inspect it before sending more changes', 'MUTATION_COOLDOWN');
    if (time < (s.rpcNotBefore ?? 0) || (mutates && time < (s.mutationNotBefore ?? 0)))
      throw new ApiError(1429, 'Local operation frequency limit reached; request was not sent', 'LOCAL_RATE_LIMIT');
    const recent = (s.mutations ?? []).filter(at => at > time - 60000);
    if (mutates && p.mutationsPerMinute > 0 && recent.length >= p.mutationsPerMinute)
      throw new ApiError(1429, 'Local mutation budget exhausted; request was not sent', 'LOCAL_RATE_LIMIT');
    const duplicates = (s.duplicates ?? []).filter(entry => entry.expires > time);
    // Only message sends are deduplicated. Identical management calls may be
    // intentional (e.g. mute, unmute, mute); their frequency is still limited.
    const key = method === 'send' ? fingerprint(args.slice(0, 3)) : undefined;
    if (key && duplicates.some(entry => entry.key === key))
      throw new ApiError(1429, 'Identical recent send was already attempted; request was not sent', 'DUPLICATE_ACTION');
    s.rpcNotBefore = time + p.rpcMinIntervalMs;
    s.mutations = recent; s.duplicates = duplicates;
    if (mutates) { s.mutationNotBefore = time + p.mutationMinIntervalMs; s.mutations.push(time); }
    if (key && p.duplicateWindowMs) s.duplicates.push({ key, expires: time + p.duplicateWindowMs });
    this.save(); // Reserve the budget before dispatch; failed attempts also count.
  }
  recordUnknown() {
    this.state.unknownNotBefore = Math.max(this.state.unknownNotBefore ?? 0, this.clock() + this.policy.unknownCooldownMs);
    this.save();
  }
  status() {
    return { policy: this.policy, account_lock: true, profile_bound: !!this.state.profile,
      login_not_before: Math.max(this.state.loginNotBefore ?? 0, this.state.offlineNotBefore ?? 0),
      offline_not_before: this.state.offlineNotBefore ?? 0,
      offline_count_24h: this.state.offlineCount24h ?? 0,
      short_session_kicks: this.state.shortSessionKicks ?? 0,
      logins_last_hour: (this.state.loginHistory ?? []).filter(at => at > this.clock() - 3600000).length,
      mutation_not_before: Math.max(this.state.mutationNotBefore ?? 0, this.state.unknownNotBefore ?? 0),
      last_offline_category: this.state.offlineCategory ?? null };
  }
  close() { try { this.db?.close(); } finally { this.db = undefined; this.lock?.close(); this.lock = undefined; } }
}
