import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AccountSafety, safetyPolicy, safetyDefaults, safetyLimits } from '../src/account-safety.js';
import { temporary } from './helpers.js';

// The limit tests opt into the former limits; the defaults themselves are all off.
function fixture(t, policy = safetyLimits) {
  const resources = [];
  t.after(() => { for (const resource of resources.reverse()) resource.close(); });
  const root = temporary(t), profile = join(root, 'profile'); mkdirSync(profile);
  let time = 1000000;
  const options = { root, clock: () => time, policy };
  const open = (overrides = {}) => { const resource = new AccountSafety('10001', { ...options, ...overrides }); resources.push(resource); return resource; };
  const safety = open();
  return { root, profile, options, safety, open, advance: ms => { time += ms; }, now: () => time };
}

test('account lock excludes different data profiles and is released on close', t => {
  const { root, safety } = fixture(t);
  assert.throws(() => new AccountSafety('10001', { root }), { code: 'ACCOUNT_IN_USE' });
  const otherAccount = new AccountSafety('10002', { root }); otherAccount.close();
  safety.close(); safety.close();
  const replacement = new AccountSafety('10001', { root }); replacement.close();
});

test('login budget survives restart; rejected attempts do not extend the deadline', t => {
  const { safety, profile, open, advance } = fixture(t);
  safety.beginLogin(profile, { version: 'test' }); safety.close();
  const next = open();
  assert.throws(() => next.beginLogin(profile, { version: 'test' }), { code: 'LOGIN_COOLDOWN' });
  advance(safetyLimits.loginMinIntervalMs);
  next.beginLogin(profile, { version: 'test' });
});

test('same account cannot silently switch directories or protocol identity', t => {
  const { safety, profile, root } = fixture(t, { loginMinIntervalMs: 0 });
  safety.beginLogin(profile, { version: 'test', appId: 1 });
  safety.beginLogin(profile, { appId: 1, version: 'test' }); // Field ordering is not a new identity.
  const other = join(root, 'other'); mkdirSync(other);
  assert.throws(() => safety.beginLogin(other, { version: 'test', appId: 1 }), { code: 'ACCOUNT_PROFILE_CHANGED' });
  assert.throws(() => safety.beginLogin(profile, { version: 'changed' }), { code: 'ACCOUNT_PROFILE_CHANGED' });
});

test('offline cooldown persists across restarts and policy reductions', t => {
  const { safety, profile, open, advance } = fixture(t);
  safety.beginLogin(profile, {}); safety.recordOffline('KICKED_SESSION_EXPIRED'); safety.close();
  const next = open({ policy: { ...safetyLimits, offlineCooldownMs: 0 } });
  advance(safetyLimits.loginMinIntervalMs);
  assert.throws(() => next.beginLogin(profile, {}), { code: 'LOGIN_COOLDOWN' });
  assert.equal(next.status().last_offline_category, 'KICKED_SESSION_EXPIRED');
  advance(safetyLimits.offlineCooldownMs);
  next.beginLogin(profile, {});
});

test('read frequency, mutation intervals and rolling budgets are enforced separately', t => {
  const { safety, advance } = fixture(t, { ...safetyLimits, mutationsPerMinute: 2 });
  safety.takeRpc('friends', []);
  assert.throws(() => safety.takeRpc('groups', []), { code: 'LOCAL_RATE_LIMIT' });
  advance(500); safety.takeRpc('send', ['private', '2', ['a']]);
  advance(500); safety.takeRpc('groups', []);
  advance(500); assert.throws(() => safety.takeRpc('invoke', ['set_group_name']), { code: 'LOCAL_RATE_LIMIT' });
  advance(2000); safety.takeRpc('invoke', ['set_group_name']);
  advance(3000); assert.throws(() => safety.takeRpc('recall', [{}]), { code: 'LOCAL_RATE_LIMIT' });
  advance(60000); safety.takeRpc('recall', [{}]);
});

test('duplicate sends and unknown-outcome cooldown survive a process restart', t => {
  const { safety, open, advance } = fixture(t, { ...safetyLimits, rpcMinIntervalMs: 0, mutationMinIntervalMs: 0 });
  const args = ['private', '2', [{ type: 'text', data: { text: 'same' } }]];
  safety.takeRpc('send', args); safety.recordUnknown(); safety.close();
  const next = open();
  assert.throws(() => next.takeRpc('send', args), { code: 'MUTATION_COOLDOWN' });
  next.takeRpc('friends', []); // An uncertain mutation must not block diagnostics.
  advance(60000); next.takeRpc('send', args);
  assert.throws(() => next.takeRpc('send', args), { code: 'DUPLICATE_ACTION' });
  next.takeRpc('send', ['group', '2', args[2]]);
  assert.ok(!JSON.stringify(next.state).includes('"text"'));
});

test('repeated kicks double the offline backoff within one day and are capped', t => {
  const { safety, open, advance, now } = fixture(t);
  const base = safetyLimits.offlineCooldownMs, cap = safetyLimits.maxOfflineCooldownMs;
  for (const [index, cooldown] of [base, base * 2, base * 4, base * 8, cap, cap].entries()) {
    const at = now();
    safety.recordOffline('KICKED_SESSION_EXPIRED');
    const status = safety.status();
    assert.equal(status.offline_not_before, at + cooldown);
    assert.equal(status.offline_count_24h, index + 1);
    advance(cooldown); // Consume the cooldown before the next incident.
  }
  safety.close();
  const restarted = open();
  assert.equal(restarted.status().offline_count_24h, 6);
  advance(86400000);
  restarted.recordOffline('KICKED_SESSION_EXPIRED');
  assert.equal(restarted.status().offline_count_24h, 1);
  assert.equal(restarted.status().offline_not_before, now() + base);
});

test('policy validation rejects typos and excessive values; zero is the off default', () => {
  assert.deepEqual(safetyPolicy(), safetyDefaults);
  assert.deepEqual(safetyDefaults, Object.fromEntries(Object.keys(safetyLimits).map(key => [key, 0])));
  assert.equal(safetyPolicy({ mutationsPerMinute: 0 }).mutationsPerMinute, 0);
  for (const policy of [null, { unknown: 1 }, { rpcMinIntervalMs: -1 }, { offlineCooldownMs: 86400001 },
    { offlineCooldownMs: 3600000, maxOfflineCooldownMs: 1800000 }, { mutationsPerMinute: -1 }])
    assert.throws(() => safetyPolicy(policy));
});

test('nothing restricts login or sends unless a limit is configured', t => {
  const { safety, profile, now } = fixture(t, {});
  for (let i = 0; i < 6; i++) { safety.beginLogin(profile, {}); safety.recordOffline('KICKED_SESSION_EXPIRED', { onlineMs: 60000 }); }
  safety.beginLogin(profile, {}); // neither a kick nor a short session delays the next login
  const status = safety.status();
  assert.equal(status.offline_count_24h, 6); assert.equal(status.logins_last_hour, 7);
  assert.equal(status.short_session_kicks, 0); assert.equal(status.last_offline_category, 'KICKED_SESSION_EXPIRED');
  assert.ok(status.login_not_before <= now(), 'the bookkeeping still runs; it just never blocks');
  const text = ['private', '2', [{ type: 'text', data: { text: 'same' } }]];
  for (let i = 0; i < 50; i++) safety.takeRpc('send', text); // no interval, no per-minute budget
  safety.recordUnknown(); safety.takeRpc('send', text); safety.takeRpc('send', text); safety.takeRpc('friends', []);
});

test('a session cut short is treated as a refusal and jumps straight to the ceiling', t => {
  const { safety, advance, now } = fixture(t, { offlineCooldownMs: 60000, maxOfflineCooldownMs: 3600000, shortSessionMs: 600000 });
  safety.recordOffline('KICKED_SESSION_EXPIRED', { onlineMs: 3 * 60000 });
  const short = safety.status();
  assert.equal(short.short_session_kicks, 1);
  assert.equal(short.offline_not_before, now() + 3600000, 'short session goes to max, not the base cooldown');
  // A session that ran longer than the threshold keeps the ordinary doubling.
  advance(3600001);
  safety.recordOffline('KICKED_SESSION_EXPIRED', { onlineMs: 110 * 60000 });
  const long = safety.status();
  assert.equal(long.short_session_kicks, 1);
  assert.equal(long.offline_not_before, now() + 120000, 'second kick doubles the 60s base cooldown');
});

test('repeated logins inside an hour are refused before the core is constructed', t => {
  const { safety, profile, advance } = fixture(t, { loginMinIntervalMs: 0, loginsPerHour: 2 });
  safety.beginLogin(profile, { version: 'test' });
  safety.beginLogin(profile, { version: 'test' });
  assert.equal(safety.status().logins_last_hour, 2);
  assert.throws(() => safety.beginLogin(profile, { version: 'test' }), { code: 'LOGIN_BUDGET' });
  advance(3600001);
  safety.beginLogin(profile, { version: 'test' });
  assert.equal(safety.status().logins_last_hour, 1, 'the window slid past the older attempts');
});
