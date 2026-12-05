import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@acidify/core';
import { AcidifyAdapter, normalizeIncoming } from '../src/backends/acidify-adapter.js';
import { endpoint, loadConfig } from '../src/config.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporary } from './helpers.js';
import { ApiError } from '../src/util.js';

test('pinned package exports required public APIs and can snapshot its own empty session offline', () => {
  for (const key of ['Bot', 'AppInfo', 'SessionStore', 'CoroutineScope', 'SignResult', 'SignProvider', 'LogHandler', 'LogLevel']) assert.ok(core[key]);
  const session = core.SessionStore.empty();
  const roundtrip = core.SessionStore.fromJson(session.toJson());
  assert.equal(roundtrip.uin, 0n); assert.deepEqual(roundtrip.guid, session.guid);
  assert.equal(core.AppInfo.fromJson(core.AppInfo.Bundled.Linux_39038.toJson()).currentVersion, '3.2.19-39038');
});
test('actual Acidify Bot can be constructed and subscribed under a cancelled scope', async () => {
  const scope = new core.CoroutineScope(true);
  scope.cancel();
  let signCalls = 0;
  const signer = { [core.SignProvider.Symbol]: true, async sign() { signCalls++; throw new Error('No network in construction check'); } };
  const logger = { [core.LogHandler.Symbol]: true, handleLog() {} };
  try {
    const bot = core.Bot.create(core.AppInfo.Bundled.Linux_39038, core.SessionStore.empty(), signer, scope, core.LogLevel.ERROR, logger);
    const listener = bot.onMessageReceive(() => {});
    assert.equal(bot.isLoggedIn, false);
    assert.equal(bot.offMessageReceive(listener), true);
    assert.equal(signCalls, 0);
  } finally { scope.cancel(); }
});
test('adapter maps outgoing builders and keeps 64-bit values as decimal strings', async () => {
  const calls = [];
  const bot = { async sendGroupMessage(peer, build) {
    assert.equal(peer, 20001n);
    build({ text: x => calls.push(['text', x]), mention: (id, name) => calls.push(['at', id, name]), face: id => calls.push(['face', id]) });
    return { sequence: 9007199254740993n, sendTime: 100n };
  } };
  const adapter = new AcidifyAdapter(bot, '10001');
  const result = await adapter.send('group', '20001', [{ type: 'text', data: { text: 'hi' } }, { type: 'at', data: { qq: 'all' } }, { type: 'face', data: { id: '1' } }]);
  assert.equal(result.sequence, '9007199254740993'); assert.deepEqual(calls, [['text', 'hi'], ['at', null, '全体成员'], ['face', 1]]);
  await assert.rejects(() => adapter.send('group', '20001', [{ type: 'reply', data: { id: '1' } }]), { code: 'INVALID_REPLY' });
});
test('Acidify retains group sender details only in the group scene', () => {
  const extra = { nick: 'Alice', groupCard: 'A', role: core.GroupMemberRole.ADMIN, specialTitle: 'helper', level: 0 };
  const normalize = (name, extraInfo) => normalizeIncoming(core, { scene: { name }, peerUin: 22n, senderUin: 11n,
    sequence: 1n, clientSequence: 1n, messageUid: 1n, timestamp: 100n, random: 0, extraInfo,
    segments: { asJsReadonlyArrayView: () => [] } });
  const group = normalize('GROUP', extra);
  assert.equal(group.nickname, 'Alice');
  assert.deepEqual(group.senderAttributes, { card: 'A', level: '0', role: 'admin', title: 'helper' });
  assert.deepEqual(normalize('FRIEND', extra).senderAttributes, {});
  assert.deepEqual(normalize('GROUP', null).senderAttributes, {});
  assert.equal(Object.hasOwn(normalize('GROUP', { ...extra, role: { name: 'UNKNOWN' } }).senderAttributes, 'role'), false);
});

test('incoming conversion refuses partial text when an unsupported segment is present', () => {
  assert.throws(() => normalizeIncoming(core, { scene: { name: 'GROUP' }, segments: { asJsReadonlyArrayView: () => [{}] } }), { code: 'UNSUPPORTED_INCOMING' });
});

test('adapter rejects invalid destinations and content before invoking the core', async () => {
  let calls = 0;
  const bot = { sendFriendMessage() { calls++; }, sendGroupMessage() { calls++; } };
  const adapter = new AcidifyAdapter(bot, '10001');
  for (const args of [
    ['temporary', '2', 'hi'], ['private', 'bad', 'hi'], ['private', '9007199254740993', 'hi'],
    ['private', '2', []], ['private', '2', '[CQ:at,qq=all]'], ['group', '2', '[CQ:face,id=-1]'],
    ['group', '2', '[CQ:reply,id=1]']
  ]) await assert.rejects(() => adapter.send(...args), error => error instanceof ApiError && error.code !== 'OUTCOME_UNKNOWN');
  assert.equal(calls, 0);
});

test('core exceptions and invalid send receipts are unknown even when they are ApiErrors', async () => {
  for (const result of [
    { sequence: 1n, sendTime: 9007199254740993n }, { sendTime: 100n },
    { sequence: 9007199254740992, sendTime: 100n }, { sequence: 'secret', sendTime: 100n }, null,
    new ApiError(1400, 'secret post-send error', 'INVALID_NUMBER'), new Error('secret transport error')
  ]) {
    let calls = 0;
    const send = async () => { calls++; if (result instanceof Error) throw result; return result; };
    const adapter = new AcidifyAdapter({ sendFriendMessage: send, sendGroupMessage: send }, '10001');
    for (const scene of ['private', 'group']) {
      await assert.rejects(() => adapter.send(scene, '2', 'hi'), error =>
        error.retcode === 1504 && error.code === 'OUTCOME_UNKNOWN' && !error.message.includes('secret'));
    }
    assert.equal(calls, 2);
  }
});
test('configuration prevents implicit live networking, credential URLs and protocol mismatches', t => {
  const dir = temporary(t), path = join(dir, 'config.json');
  const config = { backend: 'acidify', account: '10001', reverseWs: { url: 'ws://127.0.0.1:6700/', tokenEnv: 'NEOLUNA_TEST_TOKEN' },
    acidify: { appInfoPath: 'appinfo.json', signer: { url: 'http://127.0.0.1:8081/', format: 'legacy', protocolVersion: 'wrong', unsignedCommands: [] } } };
  process.env.NEOLUNA_TEST_TOKEN = 'test-token'; t.after(() => { delete process.env.NEOLUNA_TEST_TOKEN; });
  writeFileSync(path, JSON.stringify(config)); writeFileSync(join(dir, 'appinfo.json'), '{"CurrentVersion":"expected"}');
  assert.throws(() => loadConfig(path), /--live/); assert.throws(() => loadConfig(path, true), /protocolVersion/);
  assert.throws(() => endpoint('http://user:pass@127.0.0.1:80/', ['http:']), /credentials/);
  assert.throws(() => endpoint('ws://example.org/ws', ['ws:']), /TLS/);
});
