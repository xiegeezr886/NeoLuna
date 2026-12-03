import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppInfo } from '@acidify/core';
import { AcidifyBackend } from '../src/backends/acidify.js';
import { Actions } from '../src/actions.js';
import { Store, SessionVault } from '../src/store.js';
import { InstanceLock } from '../src/instance-lock.js';
import { Gateway } from '../src/gateway.js';
import { WebSocketServer } from 'ws';
import { temporary, until } from './helpers.js';

const fastSafety = { loginMinIntervalMs: 0, offlineCooldownMs: 0, rpcMinIntervalMs: 0,
  mutationMinIntervalMs: 0, mutationsPerMinute: 120, duplicateWindowMs: 0, unknownCooldownMs: 0 };
function backendFor(t, mode, { directory = temporary(t), safety = fastSafety, risk, offlineMarker, sendLog,
  sessionRenewal = { enabled: mode.startsWith('renewal-') } } = {}) {
  const backend = new AcidifyBackend({ account: '10001', dataDir: directory, acidify: {
    appInfo: JSON.parse(AppInfo.Bundled.Linux_39038.toJson()), signer: {}, loginTimeoutMs: 1000, safety, sessionRenewal,
    ...(risk ? { risk } : {})
  } }, { forkWorker: (file, args, options) => fork(file, args, { ...options,
    execArgv: ['--import', new URL('./fixtures/worker-core-stub.js', import.meta.url).href],
    env: { ...options.env, USERPROFILE: join(directory, 'home'), HOME: join(directory, 'home'), NEOLUNA_TEST_WORKER_MODE: mode,
      ...(offlineMarker ? { NEOLUNA_TEST_OFFLINE_MARKER: offlineMarker } : {}),
      ...(sendLog ? { NEOLUNA_TEST_SEND_LOG: sendLog } : {}) }
  }) });
  return { directory, backend };
}
test('worker buffers events during login, flushes after identity confirmation and removes its QR', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'online'); const messages = [];
  backend.on('message', message => messages.push(message));
  try {
    await backend.start(); await until(() => backend.status().online && messages.length === 1);
    assert.equal(messages[0].message[0].data.text, 'arrived before login resolved');
    assert.equal(messages[0].meta.messageUid, '18446744073709551615');
    assert.equal(existsSync(join(directory, 'login-qr.png')), false);
    assert.equal(existsSync(join(directory, 'credentials.sqlite')), true);
  } finally { await backend.stop(); }
});

test('worker renews an old ticket, persists the fresh issue time, and never requests another QR', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'renewal-success'); let qrs = 0;
  backend.on('qr', () => qrs++);
  try {
    await backend.start(); await until(() => backend.status().neoluna.session_renewal?.successes === 1);
    assert.equal(backend.status().online, true); assert.equal(qrs, 1);
    const vault = new SessionVault(join(directory, 'credentials.sqlite'));
    try { assert.ok(Number(JSON.parse(vault.read('10001').snapshot).credentialsUpdatedAtEpochSeconds) > Date.now() / 1000 - 10); }
    finally { vault.close(); }
    const health = JSON.parse(readFileSync(join(directory, 'session-health.json'), 'utf8'));
    assert.equal(health.renewal.successes, 1); assert.ok(!JSON.stringify(health).includes('encryptedA1'));
  } finally { await backend.stop(); }
});

test('worker persists bounded transport evidence with the offline snapshot without raw exceptions', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'transport-diagnostics'); const events = [];
  backend.on('session_transport', event => events.push(event));
  try {
    await backend.start(); await until(() => backend.status().online);
    await assert.rejects(backend.friends(), { code: 'OUTCOME_UNKNOWN' });
    await backend.exited;
    const snapshot = JSON.parse(readFileSync(join(directory, 'last-offline.json'), 'utf8'));
    assert.equal(snapshot.category, 'KICKED_VERIFICATION_REQUIRED');
    assert.ok(snapshot.session_health.online_since > 0);
    assert.equal(snapshot.session_health.renewal.enabled, false);
    assert.equal(snapshot.session_health.transport.retries, 1);
    assert.equal(snapshot.session_health.transport.heartbeat_failures, 2);
    assert.equal(snapshot.session_health.transport.last_event.server_code, -100);
    assert.equal(events.length, 3);
    assert.ok(!JSON.stringify([snapshot, events, backend.status()]).includes('private-session-material'));
  } finally { await backend.stop(); }
});

test('worker refuses new operations during renewal without terminating the session', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'renewal-slow');
  try {
    await backend.start(); await until(() => backend.status().neoluna.session_renewal?.busy);
    assert.throws(() => backend.friends(), { code: 'SESSION_RENEWING' });
    await until(() => backend.status().neoluna.session_renewal?.successes === 1);
    assert.deepEqual(await backend.friends(), []);
  } finally { await backend.stop(); }
});

test('renewal waits for an in-flight send and preserves its successful receipt', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'renewal-during-send');
  try {
    await backend.start(); await until(() => backend.status().online);
    const sent = backend.send('private', '10002', [{ type: 'text', data: { text: 'finish before renewal' } }], {});
    await until(() => backend.status().neoluna.session_renewal?.phase === 'draining');
    assert.throws(() => backend.friends(), { code: 'SESSION_RENEWING' });
    assert.equal((await sent).sequence, '1');
    await until(() => backend.status().neoluna.session_renewal?.successes === 1);
    assert.equal(backend.status().online, true);
  } finally { await backend.stop(); }
});

test('server device-verification requirement stops renewal without QR fallback', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'renewal-verify'); let qrs = 0;
  backend.on('qr', () => qrs++);
  try {
    await backend.start(); await until(() => backend.status().neoluna.terminal_failure === 'SESSION_VERIFICATION_REQUIRED');
    assert.equal(backend.status().online, false); assert.equal(qrs, 1);
    assert.equal(backend.status().neoluna.session_renewal.phase, 'failed');
  } finally { await backend.stop(); }
});

test('cancelled first QR retains the device identity for the next launch', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'cancel');
  await backend.start(); await until(() => backend.status().neoluna.terminal_failure === 'QR_CANCELLED');
  await backend.stop();
  const vault = new SessionVault(join(directory, 'credentials.sqlite'));
  const before = JSON.parse(vault.read('10001').snapshot); vault.close();
  const next = backendFor(t, 'cancel', { directory }).backend;
  try {
    await next.start(); await until(() => next.status().neoluna.terminal_failure === 'QR_CANCELLED'); await next.stop();
    const reopened = new SessionVault(join(directory, 'credentials.sqlite'));
    try { assert.deepEqual(JSON.parse(reopened.read('10001').snapshot), before); }
    finally { reopened.close(); }
  } finally { await next.stop(); }
});

test('worker enforces send deduplication at the RPC boundary', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'online', { safety: { ...fastSafety, duplicateWindowMs: 60000 } });
  const message = [{ type: 'text', data: { text: 'only once' } }];
  try {
    await backend.start(); await until(() => backend.status().online);
    await backend.send('private', '10002', message, {});
    await assert.rejects(backend.send('private', '10002', message, {}), { code: 'DUPLICATE_ACTION', retcode: 1429 });
    assert.equal(backend.status().online, true);
    assert.equal(backend.status().neoluna.account_safety.profile_bound, true);
  } finally { await backend.stop(); }
});

test('worker closes the QQ session cleanly instead of dropping the socket', { timeout: 10000 }, async t => {
  const marker = join(temporary(t), 'graceful-offline.marker');
  const { backend } = backendFor(t, 'online', { offlineMarker: marker });
  try {
    await backend.start(); await until(() => backend.status().online);
    await backend.stop();
    assert.equal(readFileSync(marker, 'utf8'), 'graceful');
    assert.equal(backend.status().online, false);
    assert.equal(backend.status().neoluna.terminal_failure ?? null, null);
  } finally { await backend.stop(); }
});

test('worker applies the risk profile before any protocol request is sent', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'online', { risk: { enabled: true, warmupMs: 60000 } });
  try {
    await backend.start(); await until(() => backend.status().online);
    await assert.rejects(backend.send('private', '10002', [{ type: 'text', data: { text: 'too early' } }], {}),
      { code: 'RISK_WARMUP', retcode: 1429 });
    assert.deepEqual(await backend.friends(), []);
    const risk = backend.status().neoluna.risk_control;
    assert.equal(risk.enabled, true);
    assert.equal(risk.blocked, 1);
    assert.equal(risk.counts.message, 0);
    assert.equal(risk.counts.read, 1);
  } finally { await backend.stop(); }
});

test('worker denies sensitive surfaces by default and exposes the local policy', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'online', { risk: { enabled: true, warmupMs: 0 } });
  try {
    await backend.start(); await until(() => backend.status().online);
    await assert.rejects(backend.invoke('send_qzone_msg', { content: 'not from a Linux desktop QQ' }, {}),
      { code: 'SENSITIVE_ACTION_BLOCKED', retcode: 1405 });
    const risk = backend.status().neoluna.risk_control;
    assert.equal(risk.policy.allowSensitive, false);
    assert.equal(risk.counts.sensitive, 0);
    assert.equal(risk.blocked, 1);
  } finally { await backend.stop(); }
});

test('an unknown core send pauses subsequent changes while allowing queries', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'unknown-send', { safety: { ...fastSafety, unknownCooldownMs: 60000 } });
  try {
    await backend.start(); await until(() => backend.status().online);
    await assert.rejects(backend.send('private', '10002', [{ type: 'text', data: { text: 'first' } }], {}), { code: 'OUTCOME_UNKNOWN' });
    await assert.rejects(backend.send('private', '10002', [{ type: 'text', data: { text: 'second' } }], {}), { code: 'MUTATION_COOLDOWN' });
    assert.deepEqual(await backend.friends(), []);
  } finally { await backend.stop(); }
});

test('worker restart during an offline cooldown stops before generating a QR', { timeout: 10000 }, async t => {
  const safety = { ...fastSafety, offlineCooldownMs: 60000 };
  const { directory, backend } = backendFor(t, 'offline-login', { safety });
  await backend.start(); await until(() => backend.status().neoluna.terminal_failure === 'ACCOUNT_OFFLINE'); await backend.stop();
  const next = backendFor(t, 'online', { directory, safety }).backend;
  try {
    await assert.rejects(next.start(), /LOGIN_COOLDOWN/);
    assert.equal(next.status().neoluna.terminal_failure, 'LOGIN_COOLDOWN');
    assert.equal(existsSync(join(directory, 'login-qr.png')), false);
  } finally { await next.stop(); }
});
for (const [mode, failure] of [['timeout', 'LOGIN_TIMEOUT'], ['cancel', 'QR_CANCELLED'], ['signer-fail', 'SIGNER_INVALID_REQUEST'],
  ['expired-race', 'QR_EXPIRED'], ['cancel-race', 'QR_CANCELLED'], ['private-failure', 'LOGIN_FAILED']]) {
  test(`worker ${mode} terminates login and removes the generated QR`, { timeout: 10000 }, async t => {
    const { directory, backend } = backendFor(t, mode);
    try {
      await backend.start(); await until(() => backend.status().neoluna.last_failure === failure);
      await backend.stop();
      assert.equal(backend.status().online, false); assert.equal(existsSync(join(directory, 'login-qr.png')), false);
    } finally { await backend.stop(); }
  });
}

test('confirmed offline during login terminates the worker without flushing unconfirmed messages', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'offline-login'), messages = [], states = [], diagnostics = [];
  backend.on('message', message => messages.push(message)); backend.on('state', state => states.push(state));
  backend.on('diagnostic', d => diagnostics.push(d.code));
  try {
    await backend.start(); await until(() => backend.status().neoluna.terminal_failure === 'ACCOUNT_OFFLINE');
    await backend.exited;
    assert.equal(backend.status().online, false); assert.ok(!states.includes('online'));
    assert.deepEqual(messages, []); assert.equal(existsSync(join(directory, 'login-qr.png')), false);
    // The server's reason text goes to the account directory only; the log receives its category.
    assert.ok(diagnostics.includes('KICKED_REASON_UNCLASSIFIED')); assert.equal(diagnostics.includes('private account reason'), false);
    const saved = JSON.parse(readFileSync(join(directory, 'last-offline.json'), 'utf8'));
    assert.deepEqual([saved.category, saved.reason], ['KICKED_REASON_UNCLASSIFIED', 'private account reason']);
    assert.ok(Number.isInteger(saved.time));
    const lock = new InstanceLock(directory, 'protocol'); lock.close();
  } finally { await backend.stop(); }
});

for (const mode of ['offline-query', 'offline-send']) {
  test(`confirmed ${mode} terminates the actual worker and settles in-flight calls`, { timeout: 10000 }, async t => {
    const { directory, backend } = backendFor(t, mode);
    const store = new Store(':memory:', 'acidify:10001'), actions = new Actions(backend, store);
    try {
      await backend.start(); await until(() => backend.status().online);
      if (mode === 'offline-query') {
        const response = await actions.handle({ action: 'send_private_msg', params: { user_id: 10002, message: 'acknowledged first' } });
        assert.equal(response.status, 'ok');
        await assert.rejects(backend.friends(), { code: 'OUTCOME_UNKNOWN' });
        assert.equal(store.db.prepare('SELECT state FROM actions').get().state, 'succeeded');
        assert.equal(store.getMessage(response.data.message_id).message[0].data.text, 'acknowledged first');
      }
      else {
        const response = await actions.handle({ action: 'send_private_msg', params: { user_id: 10002, message: 'hi' }, echo: 'send' });
        assert.equal(response.wording, 'OUTCOME_UNKNOWN'); assert.equal(response.echo, 'send');
        assert.equal(store.db.prepare('SELECT state FROM actions').get().state, 'unknown');
        assert.equal(store.db.prepare('SELECT COUNT(*) n FROM messages').get().n, 0);
      }
      await backend.exited;
      assert.equal(backend.status().online, false);
      assert.equal(backend.status().neoluna.terminal_failure, 'ACCOUNT_OFFLINE');
      assert.ok(!JSON.stringify(backend.status()).includes('private account reason'));
      assert.throws(() => backend.send('private', '10002', []), { code: 'OFFLINE' });
      const lock = new InstanceLock(directory, 'protocol'); lock.close();
    } finally { await backend.stop(); store.close(); }
  });
}

test('an invalid post-send receipt crosses worker IPC and is journaled as unknown without a message ID', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'bad-send-result');
  const store = new Store(':memory:', 'acidify:10001'), actions = new Actions(backend, store);
  try {
    await backend.start(); await until(() => backend.status().online);
    const response = await actions.handle({ action: 'send_private_msg', params: { user_id: 10002, message: 'hi' } });
    assert.equal(response.wording, 'OUTCOME_UNKNOWN'); assert.equal(response.retcode, 1504); assert.equal(response.data, null);
    assert.equal(store.db.prepare('SELECT state FROM actions').get().state, 'unknown');
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM messages').get().n, 0);
  } finally { await backend.stop(); store.close(); }
});

test('OneBot reports unknown in-flight send, refuses queued sends and stays offline across WS reconnect', { timeout: 15000 }, async t => {
  const { backend } = backendFor(t, 'offline-send'), sockets = [], packets = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server.on('connection', ws => {
    sockets.push(ws); ws.on('message', raw => packets.push(JSON.parse(raw.toString())));
  });
  await once(server, 'listening');
  const store = new Store(':memory:', 'acidify:10001');
  const gateway = new Gateway({ account: '10001', reverseWs: {
    url: `ws://127.0.0.1:${server.address().port}/onebot/v11/ws`, token: 'local-test', heartbeatMs: 50, reconnectMs: 50
  } }, backend, store);
  const send = (ws, echo) => ws.send(JSON.stringify({ action: 'send_private_msg', params: { user_id: 10002, message: echo }, echo }));
  try {
    await gateway.start(); await until(() => backend.status().online && sockets.length === 1);
    send(sockets[0], 'in-flight'); send(sockets[0], 'queued');
    await until(() => packets.some(x => x.echo === 'queued'));
    assert.equal(packets.find(x => x.echo === 'in-flight').wording, 'OUTCOME_UNKNOWN');
    assert.equal(packets.find(x => x.echo === 'queued').wording, 'OFFLINE');
    sockets[0].send(JSON.stringify({ action: 'get_status', echo: 'offline-status' }));
    await until(() => packets.some(x => x.echo === 'offline-status'));
    const status = packets.find(x => x.echo === 'offline-status').data;
    assert.equal(status.online, false); assert.equal(status.good, false);
    assert.equal(status.neoluna.transport_connected, true);
    assert.equal(status.neoluna.terminal_failure, 'ACCOUNT_OFFLINE');
    await until(() => packets.some(x => x.meta_event_type === 'heartbeat' && x.status.neoluna.terminal_failure === 'ACCOUNT_OFFLINE'));
    assert.equal(packets.find(x => x.meta_event_type === 'heartbeat' && x.status.neoluna.terminal_failure).status.online, false);
    sockets[0].terminate(); await until(() => sockets.length === 2);
    send(sockets[1], 'after-reconnect');
    await until(() => packets.some(x => x.echo === 'after-reconnect'));
    assert.equal(packets.find(x => x.echo === 'after-reconnect').wording, 'OFFLINE');
    assert.deepEqual(store.db.prepare('SELECT state FROM actions').all().map(x => x.state), ['unknown']);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM messages').get().n, 1); // Only the fixture's pre-login incoming event.
  } finally {
    await gateway.stop(); for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve)); store.close();
  }
});

test('real worker and OneBot WS deliver requests, approve once, change a group and deliver notices', { timeout: 15000 }, async t => {
  const { backend } = backendFor(t, 'features'), sockets = [], packets = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server.on('connection', ws => { sockets.push(ws); ws.on('message', raw => packets.push(JSON.parse(raw.toString()))); });
  await once(server, 'listening');
  const store = new Store(':memory:', 'acidify:10001');
  const gateway = new Gateway({ account: '10001', reverseWs: { url: `ws://127.0.0.1:${server.address().port}/`, token: 'test', heartbeatMs: 1000, reconnectMs: 1000 } }, backend, store);
  let seq = 0;
  const call = async (action, params = {}) => {
    const echo = ++seq; sockets[0].send(JSON.stringify({ action, params, echo }));
    await until(() => packets.some(x => x.echo === echo)); return packets.find(x => x.echo === echo);
  };
  try {
    await gateway.start(); await until(() => packets.filter(x => x.post_type === 'request').length === 2);
    const friend = packets.find(x => x.request_type === 'friend'), group = packets.find(x => x.request_type === 'group');
    assert.equal(friend.user_id, 10002); assert.equal(group.group_id, 20001); assert.equal(group.sub_type, 'add');
    assert.equal((await call('set_friend_add_request', { flag: friend.flag })).status, 'ok');
    assert.equal((await call('set_friend_add_request', { flag: friend.flag })).wording, 'REQUEST_NOT_PENDING');
    assert.equal((await call('set_group_add_request', { flag: group.flag, sub_type: 'add', approve: false, reason: 'test' })).status, 'ok');
    assert.equal((await call('get_friend_list')).data[0].remark, '2');
    assert.equal((await call('set_group_name', { group_id: 20001, group_name: 'after' })).status, 'ok');
    assert.equal((await call('get_group_info', { group_id: 20001 })).data.group_name, 'after');
    assert.equal((await call('set_group_ban', { group_id: 20001, user_id: 10002, duration: 30 })).status, 'ok');
    await until(() => packets.some(x => x.notice_type === 'group_ban'));
    assert.equal(packets.find(x => x.notice_type === 'group_ban').duration, 30);
    assert.ok((await call('neoluna_get_actions')).data.actions.some(x => x.action === 'upload_group_file'));
  } finally {
    await gateway.stop(); for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve)); store.close();
  }
});

test('worker records emitted requests and cache absorption in traffic.json', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'online');
  try {
    await backend.start();
    await until(() => backend.status().online);
    await backend.invoke('get_group_info', { group_id: '20001', no_cache: false });
    await backend.invoke('get_group_info', { group_id: '20001', no_cache: false });
    await backend.invoke('get_group_info', { group_id: '20001', no_cache: true });
  } finally { await backend.stop(); }
  // The snapshot is written on stop as well as on a timer, so the counters
  // survive a normal shutdown and a cache hit is visible next to the requests.
  const traffic = JSON.parse(readFileSync(join(directory, 'traffic.json'), 'utf8'));
  assert.equal(traffic.total, 3);
  assert.equal(traffic.by_action.get_group_info, 3);
  assert.equal(traffic.by_family.lists, 3);
  assert.equal(traffic.cache.hits, 1);
  assert.equal(traffic.cache.misses, 2);
  // A clean stop is recorded too, so a later report can separate "the operator
  // shut it down" from "the server cut the session".
  const history = readFileSync(join(directory, 'offline-history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(history.at(-1).category, 'PLANNED_STOP');
  assert.ok(Number.isFinite(history.at(-1).online_ms));
});

test('#nl is answered locally and never forwarded to the OneBot application', { timeout: 15000 }, async t => {
  const directory = temporary(t);
  const sendLog = join(directory, 'sent.txt');
  const { backend } = backendFor(t, 'status-command', { directory, sendLog });
  const forwarded = [];
  backend.on('message', message => forwarded.push(message));
  try {
    await backend.start();
    await until(() => backend.status().online, 10000);
    // The stub injects the #nl message inside this call, which can only happen
    // once the worker is online — no timer race.
    await backend.loginInfo();
    await until(() => existsSync(sendLog) && readFileSync(sendLog, 'utf8').includes('Neoluna 状态'), 10000);
    await backend.stop();
    const reply = readFileSync(sendLog, 'utf8');
    assert.match(reply, /^Neoluna 状态\n/);
    assert.match(reply, /\n版本: \d+\.\d+\.\d+\n/);
    assert.match(reply, /\n平台: /);
    assert.match(reply, /\n运行时长: \d+ 分钟 \d{2} 秒$/);
    assert.ok(!forwarded.some(m => m.message?.some(s => s.data?.text === '#nl')),
      'the command must not reach the application, or it would answer twice');
  } finally { await backend.stop(); }
});

test('a forced offline reaches the application as a bot_offline notice', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'offline-query');
  const events = [];
  backend.on('event', event => events.push(event));
  try {
    await backend.start();
    await until(() => backend.status().online, 8000);
    // This stub mode fires the account-offline callback from inside getFriends.
    await backend.friends().catch(() => {});
    await until(() => events.some(e => e.body?.notice_type === 'bot_offline'), 8000);
    const notice = events.find(e => e.body?.notice_type === 'bot_offline').body;
    assert.equal(notice.post_type, 'notice');
    assert.equal(notice.tag, 'KICKED_REASON_UNCLASSIFIED', 'the category is the machine-readable tag');
    assert.ok(Number.isInteger(notice.time) && notice.time > 0);
    assert.ok(typeof notice.message === 'string' && notice.message.length > 0);
    assert.ok(!JSON.stringify(notice).includes('private account reason'),
      "the server's raw text must not be forwarded to the application");
  } finally { await backend.stop(); }
});
