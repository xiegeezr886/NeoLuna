import test from 'node:test';
import assert from 'node:assert/strict';
import { RiskBudget, riskDefaults, riskPolicy, rpcRisk } from '../src/risk-control.js';

const at = (hour, minute = 0) => new Date(2026, 0, 15, hour, minute).getTime();
const enabled = (overrides = {}) => ({ enabled: true, warmupMs: 0, jitterMs: 0, ...overrides });
const budget = (overrides = {}, options = {}) => new RiskBudget({ policy: enabled(overrides), ...options });

test('risk policy validates options and keeps all local thresholds explicit', () => {
  assert.deepEqual(riskPolicy(), riskDefaults);
  assert.deepEqual(riskPolicy({ enabled: true }), { ...riskDefaults, enabled: true });
  for (const policy of [null, { unknown: 1 }, { enabled: 'yes' }, { allowSensitive: 1 },
    { activeHours: [8] }, { activeHours: [24, 1] }, { activeHours: [8, 8] },
    { warmupMs: -1 }, { jitterMs: 5001 }, { messagesPerHour: 0 }, { messagesPerHour: 601 },
    { messagesPerPeerPerHour: 121 }, { sessionMaxMs: 86400001 }])
    assert.throws(() => riskPolicy(policy));
  assert.deepEqual(riskPolicy({ activeHours: [20, 3] }).activeHours, [20, 3]);
});

test('every worker method maps to one risk class', () => {
  assert.equal(rpcRisk('friends').level, 'read');
  assert.equal(rpcRisk('loginInfo').level, 'read');
  assert.deepEqual(rpcRisk('send', ['group', '123', []]), { level: 'message', mutates: true, scene: 'group', peer: '123' });
  assert.equal(rpcRisk('recall', [{}]).level, 'management');
  assert.equal(rpcRisk('invoke', ['get_group_info']).level, 'read');
  assert.equal(rpcRisk('invoke', ['set_group_name']).level, 'management');
  assert.equal(rpcRisk('invoke', ['send_qzone_msg']).level, 'sensitive');
  assert.equal(rpcRisk('invoke', ['get_qzone_msg_list']).level, 'sensitive');
  assert.equal(rpcRisk('invoke', ['upload_group_file']).level, 'sensitive');
  assert.equal(rpcRisk('invoke', ['no_such_operation']).level, 'management');
});

test('disabled policy leaves requests untouched', () => {
  const risk = new RiskBudget({ policy: { enabled: false } });
  assert.deepEqual(risk.check(rpcRisk('send', ['group', '1', []]), at(3)), { delayMs: 0 });
  risk.record(rpcRisk('invoke', ['send_qzone_msg']), at(3));
  assert.equal(risk.status(at(3)).counts.sensitive, 1);
});

test('warm-up blocks mutations but never reads', () => {
  const risk = budget({ warmupMs: 120000 });
  risk.startSession(at(10));
  assert.throws(() => risk.check(rpcRisk('send', ['group', '1', []]), at(10, 1)), { code: 'RISK_WARMUP' });
  assert.throws(() => risk.check(rpcRisk('invoke', ['set_group_name']), at(10, 1)), { code: 'RISK_WARMUP' });
  assert.deepEqual(risk.check(rpcRisk('friends'), at(10, 1)), { delayMs: 0 });
  assert.deepEqual(risk.check(rpcRisk('send', ['group', '1', []]), at(10, 2)), { delayMs: 0 });
  assert.equal(risk.status(at(10, 1)).warmup_remaining_ms, 60000);
});

test('sensitive surfaces are denied until explicitly allowed', () => {
  const denied = budget();
  denied.startSession(at(10));
  assert.throws(() => denied.check(rpcRisk('invoke', ['send_qzone_msg']), at(10, 5)), { code: 'SENSITIVE_ACTION_BLOCKED' });
  assert.equal(denied.status(at(10, 5)).blocked, 1);
  const allowed = budget({ allowSensitive: true });
  allowed.startSession(at(10));
  assert.deepEqual(allowed.check(rpcRisk('invoke', ['send_qzone_msg']), at(10, 5)), { delayMs: 0 });
});

test('active hours gate mutations, support overnight windows and let reads through', () => {
  const day = budget({ activeHours: [8, 23] });
  day.startSession(at(9));
  assert.deepEqual(day.check(rpcRisk('send', ['private', '1', []]), at(9)), { delayMs: 0 });
  assert.throws(() => day.check(rpcRisk('send', ['private', '1', []]), at(23)), { code: 'OUTSIDE_ACTIVE_HOURS' });
  assert.throws(() => day.check(rpcRisk('send', ['private', '1', []]), at(7, 59)), { code: 'OUTSIDE_ACTIVE_HOURS' });
  assert.deepEqual(day.check(rpcRisk('groups'), at(3)), { delayMs: 0 });
  const night = budget({ activeHours: [20, 3] });
  night.startSession(at(21));
  assert.deepEqual(night.check(rpcRisk('send', ['private', '1', []]), at(2)), { delayMs: 0 });
  assert.throws(() => night.check(rpcRisk('send', ['private', '1', []]), at(4)), { code: 'OUTSIDE_ACTIVE_HOURS' });
  assert.equal(night.status(at(23)).active_now, true);
  assert.equal(night.status(at(12)).active_now, false);
});

test('hourly and per-conversation send budgets are enforced without consuming rejected attempts', () => {
  const risk = budget({ messagesPerHour: 2, messagesPerPeerPerHour: 1, activeHours: [0, 24] });
  risk.startSession(at(12));
  const send = peer => rpcRisk('send', ['group', peer, []]);
  risk.record(send('1'), at(12, 1));
  assert.throws(() => risk.check(send('1'), at(12, 2)), { code: 'PEER_SEND_BUDGET' });
  risk.record(send('2'), at(12, 2));
  assert.throws(() => risk.check(send('3'), at(12, 3)), { code: 'HOURLY_SEND_BUDGET' });
  assert.equal(risk.status(at(12, 3)).blocked, 2);
  // One hour after the first send, that attempt expires and the budget reopens.
  assert.deepEqual(risk.check(send('3'), at(13, 1)), { delayMs: 0 });
  assert.equal(risk.status(at(12, 4)).sends_last_hour, 2);
});

test('session length cap marks the cycle and blocks mutations only', () => {
  const risk = budget({ sessionMaxMs: 3600000, activeHours: [0, 24] });
  risk.startSession(at(9));
  assert.deepEqual(risk.check(rpcRisk('send', ['private', '1', []]), at(9, 59)), { delayMs: 0 });
  assert.throws(() => risk.check(rpcRisk('send', ['private', '1', []]), at(10)), { code: 'SESSION_CYCLE_DUE' });
  assert.deepEqual(risk.check(rpcRisk('friends'), at(10)), { delayMs: 0 });
  assert.equal(risk.status(at(10)).cycle_due, true);
  assert.equal(risk.status(at(9, 30)).cycle_due, false);
});

test('jitter is bounded by the configured maximum', () => {
  const half = new RiskBudget({ policy: enabled({ jitterMs: 400 }), random: () => 0.5 });
  half.startSession(at(12));
  assert.deepEqual(half.check(rpcRisk('friends'), at(12)), { delayMs: 200 });
  const never = new RiskBudget({ policy: enabled({ jitterMs: 400 }), random: () => 0 });
  assert.deepEqual(never.check(rpcRisk('friends'), at(12)), { delayMs: 0 });
});

test('a new session resets per-run counters but keeps the configured policy', () => {
  const risk = budget({ messagesPerHour: 1, activeHours: [0, 24] });
  risk.startSession(at(12));
  risk.record(rpcRisk('send', ['private', '1', []]), at(12, 1));
  assert.equal(risk.status(at(12, 1)).counts.message, 1);
  risk.startSession(at(15));
  assert.equal(risk.status(at(15)).counts.message, 0);
  assert.equal(risk.status(at(15)).sends_last_hour, 0);
  assert.equal(risk.status(at(15)).session_started_at, at(15));
});

test('a human-requested status reply may skip the warm-up; ordinary mutations may not', () => {
  const budget = new RiskBudget({ policy: { enabled: true, warmupMs: 60000 }, clock: () => 1000 });
  budget.startSession(1000);
  const send = { level: 'message', mutates: true, peer: '1' };
  assert.throws(() => budget.check(send, 2000), error => error.code === 'RISK_WARMUP');
  assert.doesNotThrow(() => budget.check(send, 2000, { exemptWarmup: true }));
  // Sharing a peer key means the exemption cannot be used to prime a budget.
  assert.equal(budget.status(2000).counts.message, 0, 'checking alone must not consume the send budget');
});
