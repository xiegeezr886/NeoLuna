import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AccountSafety, safetyPolicy, safetyDefaults } from '../src/account-safety.js';
import { temporary } from './helpers.js';

function fixture(t, policy = {}) {
  const resources = [];
  t.after(() => { for (const resource of resources.reverse()) resource.close(); });
  const root = temporary(t), profile = join(root, 'profile'); mkdirSync(profile);
  let time = 1000000;
  const options = { root, clock: () => time, policy };
  const open = (overrides = {}) => { const resource = new AccountSafety('10001', { ...options, ...overrides }); resources.push(resource); return resource; };
  const safety = open();
  return { root, profile, options, safety, open, advance: ms => { time += ms; } };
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
  advance(safetyDefaults.loginMinIntervalMs);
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
  const next = open({ policy: { offlineCooldownMs: 0 } });
  advance(safetyDefaults.loginMinIntervalMs);
  assert.throws(() => next.beginLogin(profile, {}), { code: 'LOGIN_COOLDOWN' });
  assert.equal(next.status().last_offline_category, 'KICKED_SESSION_EXPIRED');
  advance(safetyDefaults.offlineCooldownMs);
  next.beginLogin(profile, {});
});

test('read frequency, mutation intervals and rolling budgets are enforced separately', t => {
  const { safety, advance } = fixture(t, { mutationsPerMinute: 2 });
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
  const { safety, open, advance } = fixture(t, { rpcMinIntervalMs: 0, mutationMinIntervalMs: 0 });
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

test('policy validation rejects typos, zero budgets and excessive values', () => {
  assert.deepEqual(safetyPolicy(), safetyDefaults);
  for (const policy of [null, { unknown: 1 }, { mutationsPerMinute: 0 }, { rpcMinIntervalMs: -1 }, { offlineCooldownMs: 86400001 }])
    assert.throws(() => safetyPolicy(policy));
});
