import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadBudget, readBudgetPolicy, readBudgetDefaults } from '../src/read-budget.js';
import { ReadCache } from '../src/read-cache.js';

const now = { t: 1000000 };
const clock = () => now.t;

test('read budget policy rejects unknown keys and out-of-range limits', () => {
  assert.deepEqual(readBudgetPolicy(), readBudgetDefaults);
  assert.throws(() => readBudgetPolicy({ members: 1 }), /unknown option/);
  assert.throws(() => readBudgetPolicy({ enabled: 'yes' }), /must be boolean/);
  assert.throws(() => readBudgetPolicy({ membersPerMinute: 0 }), /readBudget.membersPerMinute/);
  assert.throws(() => readBudgetPolicy({ profilePerMinute: 6001 }), /too large/);
});

test('a family is capped inside the rolling minute and recovers as entries age out', () => {
  now.t = 1000000;
  const budget = new ReadBudget({ policy: { membersPerMinute: 3 }, clock });
  for (let i = 0; i < 3; i++) budget.take('members', now.t + i);
  assert.ok(budget.check('members', now.t + 3) > 0, 'a fourth call inside the window is refused');
  now.t += 60001;
  assert.equal(budget.check('members'), 0, 'the window slid past the oldest entry');
});

test('families are budgeted independently and a refused call is not recorded', () => {
  now.t = 2000000;
  const budget = new ReadBudget({ policy: { membersPerMinute: 1, profilePerMinute: 1 }, clock });
  budget.take('members');
  for (let i = 0; i < 5; i++) assert.throws(() => budget.take('members'), error => error.code === 'READ_BUDGET');
  assert.equal(budget.status().usage.members.used_last_minute, 1);
  assert.equal(budget.status().usage.members.refused, 5);
  // Backing off must not extend the ban: exactly one minute after the single
  // allowed call, the family is usable again.
  now.t += 60001;
  budget.take('members');
  assert.equal(budget.status().usage.members.used_last_minute, 1);
  budget.take('profile');
  assert.equal(budget.status().usage.profile.used_last_minute, 1);
});

test('a disabled budget never refuses', () => {
  now.t = 3000000;
  const budget = new ReadBudget({ policy: { enabled: false, membersPerMinute: 1 }, clock });
  for (let i = 0; i < 50; i++) assert.equal(budget.check('members'), 0);
  budget.take('members');
  assert.equal(budget.status().enabled, false);
});

test('the cache charges only calls that would reach the core', async () => {
  now.t = 4000000;
  const budget = new ReadBudget({ policy: { membersPerMinute: 2 }, clock });
  const cache = new ReadCache({ policy: {}, clock, budget });
  let loads = 0;
  const load = async () => { loads++; return { n: loads }; };

  await cache.get('m|1', 'members', load);          // miss -> charged
  await cache.get('m|1', 'members', load);          // hit  -> free
  await cache.get('m|2', 'members', load);          // miss -> charged (2/2)
  assert.equal(loads, 2);
  assert.equal(cache.status().budget.usage.members.used_last_minute, 2);
  await assert.rejects(() => cache.get('m|3', 'members', load), error => error.code === 'READ_BUDGET');
  assert.equal(loads, 2, 'a refused call must not reach the core');
  assert.equal(cache.status().misses, 2, 'a refused call is not a miss');
});

test('callers joining an in-flight load are free', async () => {
  now.t = 5000000;
  const budget = new ReadBudget({ policy: { listsPerMinute: 1 }, clock });
  const cache = new ReadCache({ policy: {}, clock, budget });
  let loads = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const load = async () => { loads++; await gate; return 'v'; };
  const pending = [cache.get('l|1', 'list', load), cache.get('l|1', 'list', load), cache.get('l|1', 'list', load, { force: true })];
  release();
  assert.deepEqual(await Promise.all(pending), ['v', 'v', 'v']);
  assert.equal(loads, 1);
  assert.equal(cache.status().budget.usage.list.used_last_minute, 1);
});

test('a forced refresh still pays the budget', async () => {
  now.t = 6000000;
  const budget = new ReadBudget({ policy: { profilePerMinute: 1 }, clock });
  const cache = new ReadCache({ policy: {}, clock, budget });
  let loads = 0;
  const load = async () => ++loads;
  await cache.get('p|1', 'profile', load);
  await assert.rejects(() => cache.get('p|1', 'profile', load, { force: true }), error => error.code === 'READ_BUDGET');
  assert.equal(loads, 1);
});


