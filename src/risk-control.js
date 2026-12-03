import { ApiError, isObject, safeNumber } from './util.js';
import { operations } from './operations.js';

// These are NeoLuna's own policy labels and local limits. They are not QQ's
// unpublished risk-control thresholds, and no local rule makes an unsanctioned
// protocol session indistinguishable from an official client.
export const riskDefaults = Object.freeze({
  enabled: false,
  activeHours: null,
  warmupMs: 120000,
  sessionMaxMs: 0,
  messagesPerHour: 120,
  messagesPerPeerPerHour: 20,
  jitterMs: 300,
  allowSensitive: false
});

// Mutations that an ordinary desktop chat client is very unlikely to perform,
// and that are the most visible to both the server and the group's members.
// QZone is included wholesale: the pinned AppInfo declares a Linux client, and
// QQ for Linux has no QZone surface at all.
const sensitiveOperations = new Set([
  'upload_group_file', 'upload_private_file',
  '_send_group_notice', '_del_group_notice',
  'set_essence_msg', 'delete_essence_msg',
  'create_group_file_folder', 'rename_group_file_folder', 'delete_group_folder',
  'delete_group_file', 'rename_group_file', 'move_group_file', 'set_group_file_permanent'
]);

const riskLevels = new Set(['read', 'message', 'management', 'sensitive']);

export function riskPolicy(input = {}) {
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(riskDefaults, key)))
    throw new Error('acidify.risk contains an unknown option or is not an object');
  const policy = { ...riskDefaults, ...input };
  if (typeof policy.enabled !== 'boolean') throw new Error('risk.enabled must be boolean');
  if (typeof policy.allowSensitive !== 'boolean') throw new Error('risk.allowSensitive must be boolean');
  if (policy.activeHours !== null) {
    const hours = policy.activeHours;
    if (!Array.isArray(hours) || hours.length !== 2) throw new Error('risk.activeHours must be null or [startHour, endHour]');
    const [start, end] = hours.map((value, index) => safeNumber(value, `risk.activeHours[${index}]`, 0));
    if (start > 23 || end < 1 || end > 24) throw new Error('risk.activeHours must use hours 0-23 for start and 1-24 for end');
    if (start === end) throw new Error('risk.activeHours must describe a nonempty window');
    policy.activeHours = [start, end];
  }
  for (const [key, min, max] of [['warmupMs', 0, 3600000], ['sessionMaxMs', 0, 86400000], ['jitterMs', 0, 5000]]) {
    policy[key] = safeNumber(policy[key], `risk.${key}`, min);
    if (policy[key] > max) throw new Error(`risk.${key} is too large`);
  }
  for (const [key, max] of [['messagesPerHour', 600], ['messagesPerPeerPerHour', 120]]) {
    policy[key] = safeNumber(policy[key], `risk.${key}`, 1);
    if (policy[key] > max) throw new Error(`risk.${key} is too large`);
  }
  return policy;
}

// One classification for every method that can reach the protocol worker.
export function rpcRisk(method, args = []) {
  if (method === 'send') return { level: 'message', mutates: true, scene: args[0], peer: args[1] === undefined ? undefined : String(args[1]) };
  if (method === 'recall') return { level: 'management', mutates: true };
  if (method !== 'invoke') return { level: 'read', mutates: false };
  const name = args[0], operation = operations[name];
  // The operation registry rejects unknown names before they reach the core;
  // classifying them as ordinary mutations keeps that error message intact.
  if (!operation) return { level: 'management', mutates: true };
  if (operation.category === 'qzone' || sensitiveOperations.has(name)) return { level: 'sensitive', mutates: !!operation.mutates };
  return { level: operation.mutates ? 'management' : 'read', mutates: !!operation.mutates };
}

// A local risk budget for one protocol session. State is per worker run on
// purpose: restarting the worker already costs a login and an offline gap.
export class RiskBudget {
  constructor({ policy, clock = Date.now, random = Math.random } = {}) {
    this.policy = riskPolicy(policy); this.clock = clock; this.random = random;
    this.sessionStartedAt = null; this.counts = { read: 0, message: 0, management: 0, sensitive: 0 };
    this.blocked = 0; this.sends = []; this.peers = new Map();
  }
  startSession(time = this.clock()) {
    this.sessionStartedAt = time;
    this.counts = { read: 0, message: 0, management: 0, sensitive: 0 };
    this.blocked = 0; this.sends = []; this.peers.clear();
  }
  inActiveHours(time) {
    const hours = this.policy.activeHours;
    if (!hours) return true;
    const [start, end] = hours;
    const hour = new Date(time).getHours();
    return start < end ? hour >= start && hour < end : hour >= start || hour < end;
  }
  // Throws before the request is sent. A rejected request never consumes a
  // budget, so the caller can retry after the stated condition clears.
  // exemptWarmup exists for replies a human just asked for: a person typing into
  // QQ seconds after a restart is the opposite of the machine-like burst the
  // warm-up is there to prevent.
  check(risk, time = this.clock(), { exemptWarmup = false } = {}) {
    if (!riskLevels.has(risk.level)) throw new Error('Unknown risk level');
    if (!this.policy.enabled) return { delayMs: 0 };
    const p = this.policy;
    const block = error => { this.blocked++; throw error; };
    if (risk.mutates && this.sessionStartedAt !== null && p.sessionMaxMs &&
      time - this.sessionStartedAt >= p.sessionMaxMs)
      block(new ApiError(1503, 'Configured online session length reached; stop the worker during an offline window and restart', 'SESSION_CYCLE_DUE'));
    if (risk.level === 'sensitive' && !p.allowSensitive)
      block(new ApiError(1405, 'Sensitive action is disabled by the local risk-control profile', 'SENSITIVE_ACTION_BLOCKED'));
    if (risk.mutates && !exemptWarmup && this.sessionStartedAt !== null && p.warmupMs && time - this.sessionStartedAt < p.warmupMs)
      block(new ApiError(1429, 'Account warm-up: only read-only requests are allowed right after login', 'RISK_WARMUP'));
    if (risk.mutates && !this.inActiveHours(time))
      block(new ApiError(1429, 'Outside the configured active hours; request was not sent', 'OUTSIDE_ACTIVE_HOURS'));
    if (risk.level === 'message') {
      const since = time - 3600000;
      if (this.sends.filter(at => at > since).length >= p.messagesPerHour)
        block(new ApiError(1429, 'Local hourly send budget exhausted; request was not sent', 'HOURLY_SEND_BUDGET'));
      const peer = this.peers.get(risk.peer) ?? [];
      if (peer.filter(at => at > since).length >= p.messagesPerPeerPerHour)
        block(new ApiError(1429, 'Local send budget for this conversation exhausted; request was not sent', 'PEER_SEND_BUDGET'));
    }
    return { delayMs: p.jitterMs ? Math.floor(this.random() * p.jitterMs) : 0 };
  }
  record(risk, time = this.clock()) {
    this.counts[risk.level]++;
    if (risk.level !== 'message') return;
    this.sends.push(time);
    this.sends = this.sends.filter(at => at > time - 3600000);
    const peer = (this.peers.get(risk.peer) ?? []).filter(at => at > time - 3600000);
    peer.push(time); this.peers.set(risk.peer, peer);
  }
  status(now = this.clock()) {
    const p = this.policy, since = now - 3600000;
    return { enabled: p.enabled, policy: p, session_started_at: this.sessionStartedAt,
      counts: { ...this.counts }, blocked: this.blocked,
      sends_last_hour: this.sends.filter(at => at > since).length,
      peers_last_hour: [...this.peers.values()].filter(list => list.some(at => at > since)).length,
      cycle_due: !!(p.enabled && p.sessionMaxMs && this.sessionStartedAt !== null && now - this.sessionStartedAt >= p.sessionMaxMs),
      active_now: this.inActiveHours(now),
      warmup_remaining_ms: p.enabled && p.warmupMs && this.sessionStartedAt !== null
        ? Math.max(0, this.sessionStartedAt + p.warmupMs - now) : 0 };
  }
}
