import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadCache, readCachePolicy, readCacheDefaults } from '../src/read-cache.js';
import { AcidifyAdapter } from '../src/backends/acidify-adapter.js';

const member = uin => ({ uin, nickname: `u${uin}`, card: '', joinedAt: 1, lastSpokeAt: 2, level: 1,
  role: { name: 'MEMBER' }, specialTitle: '' });

test('read cache policy rejects unknown keys and out-of-range windows', () => {
  assert.deepEqual(readCachePolicy(), readCacheDefaults);
  assert.throws(() => readCachePolicy({ ttl: 1 }), /unknown option/);
  assert.throws(() => readCachePolicy({ enabled: 'yes' }), /must be boolean/);
  assert.throws(() => readCachePolicy({ listTtlMs: -1 }), /readCache.listTtlMs/);
  assert.throws(() => readCachePolicy({ maxEntries: 0 }), /readCache.maxEntries/);
  assert.throws(() => readCachePolicy({ memberListTtlMs: 86400001 }), /too large/);
});

test('a fresh entry is served without touching the loader and expires on time', async () => {
  let now = 1000;
  const cache = new ReadCache({ policy: { memberListTtlMs: 60000 }, clock: () => now });
  let loads = 0;
  const load = async () => { loads++; return { n: loads }; };
  assert.deepEqual(await cache.get('members|1', 'members', load), { n: 1 });
  now += 59999;
  assert.deepEqual(await cache.get('members|1', 'members', load), { n: 1 });
  assert.equal(loads, 1);
  now += 2;
  assert.deepEqual(await cache.get('members|1', 'members', load), { n: 2 });
  assert.equal(loads, 2);
  assert.equal(cache.status().hits, 1);
  assert.equal(cache.status().misses, 2);
});

test('concurrent callers share one in-flight load even with force', async () => {
  const cache = new ReadCache({ policy: {} });
  let loads = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const load = async () => { loads++; await gate; return 'v'; };
  const pending = [cache.get('k', 'list', load), cache.get('k', 'list', load, { force: true }), cache.get('k', 'list', load)];
  release();
  assert.deepEqual(await Promise.all(pending), ['v', 'v', 'v']);
  assert.equal(loads, 1);
  assert.equal(cache.status().coalesced, 2);
});

test('a rejected load is never cached and clears the in-flight slot', async () => {
  const cache = new ReadCache({ policy: {} });
  let attempts = 0;
  const load = async () => { attempts++; if (attempts === 1) throw new Error('boom'); return 'ok'; };
  await assert.rejects(() => cache.get('k', 'list', load), /boom/);
  assert.equal(await cache.get('k', 'list', load), 'ok');
  assert.equal(attempts, 2);
  assert.equal(cache.status().failures, 1);
  assert.equal(cache.status().in_flight, 0);
});

test('a bounded cache evicts the coldest key instead of growing without limit', async () => {
  const cache = new ReadCache({ policy: { maxEntries: 2 } });
  await cache.get('a', 'list', async () => 1);
  await cache.get('b', 'list', async () => 2);
  await cache.get('a', 'list', async () => 9);   // refresh a's recency, must not load
  await cache.get('c', 'list', async () => 3);   // evicts b, the coldest
  assert.equal(cache.status().entries, 2);
  assert.equal(cache.status().evictions, 1);
  let loads = 0;
  assert.equal(await cache.get('a', 'list', async () => { loads++; return 1; }), 1);
  assert.equal(loads, 0, 'a stayed cached');
  assert.equal(await cache.get('b', 'list', async () => { loads++; return 2; }), 2);
  assert.equal(loads, 1, 'b had to be reloaded after eviction');
});

test('disabled cache passes every call through', async () => {
  const cache = new ReadCache({ policy: { enabled: false } });
  let loads = 0;
  const load = async () => ++loads;
  await cache.get('k', 'list', load); await cache.get('k', 'list', load);
  assert.equal(loads, 2);
  assert.equal(cache.status().entries, 0);
});

test('adapter collapses repeated member and profile queries into one core call', async () => {
  const calls = { members: 0, member: 0, stranger: 0 };
  const bot = {
    async getGroupMembers(group, forceUpdate) { calls.members++; assert.equal(group, 20001n); return [member(10002)]; },
    async getGroupMember(group, uin) { calls.member++; return { uin, nickname: 'x', card: '', joinedAt: 1, lastSpokeAt: 2, level: 1, role: { name: 'MEMBER' }, specialTitle: '' }; },
    async fetchUserInfoByUin(uin) { calls.stranger++; return { nickname: 'stranger' }; }
  };
  const cache = new ReadCache({ policy: {} });
  const adapter = new AcidifyAdapter(bot, '10001', { cache });
  await adapter.members('20001');
  await adapter.members('20001');
  await adapter.members('20001', true);
  assert.equal(calls.members, 2, 'a forced refresh must still reach the core');
  await adapter.invoke('get_group_member_info', { group_id: '20001', user_id: '10002', no_cache: false });
  await adapter.invoke('get_group_member_info', { group_id: '20001', user_id: '10002', no_cache: false });
  assert.equal(calls.member, 1);
  await adapter.invoke('get_stranger_info', { user_id: '10002', no_cache: false });
  await adapter.invoke('get_stranger_info', { user_id: '10002', no_cache: true });
  assert.equal(calls.stranger, 2);
});

test('adapter without a cache keeps every call going to the core', async () => {
  let calls = 0;
  const bot = { async getGroupMembers() { calls++; return []; } };
  const adapter = new AcidifyAdapter(bot, '10001');
  await adapter.members('20001'); await adapter.members('20001');
  assert.equal(calls, 2);
});
