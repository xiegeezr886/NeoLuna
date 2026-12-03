import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { UpstreamBackend } from '../src/backends/upstream.js';
import { loadConfig } from '../src/config.js';
import { until, temporary } from './helpers.js';

const baseConfig = (url, extra = {}) => ({ account: '123456789',
  upstream: { url, token: 'up-token', connectTimeoutMs: 2000, requestTimeoutMs: 2000, reconnectMs: 200, ...extra } });

test('configuration: upstream block is validated and cannot be mixed with acidify', async t => {
  const dir = temporary(t);
  const write = body => { const path = join(dir, 'config.json'); writeFileSync(path, JSON.stringify(body)); return path; };
  const common = { account: '123456789', dataDir: 'data', scripts: [], reverseWs: { url: 'ws://127.0.0.1:6700/x', tokenEnv: 'NEOLUNA_ONEBOT_TOKEN' } };
  process.env.NEOLUNA_ONEBOT_TOKEN = 'local-test-token';
  t.after(() => { delete process.env.NEOLUNA_ONEBOT_TOKEN; });
  const good = loadConfig(write({ ...common, backend: 'upstream', upstream: { url: 'ws://127.0.0.1:3001/' } }), true);
  assert.equal(good.upstream.connectTimeoutMs, 10000);
  assert.equal(good.upstream.token, undefined);
  assert.throws(() => loadConfig(write({ ...common, backend: 'upstream', upstream: { url: 'ws://127.0.0.1:3001/', bogus: 1 } }), true),
    /unknown option/);
  assert.throws(() => loadConfig(write({ ...common, backend: 'upstream', upstream: { url: 'ws://example.com:3001/' } }), true),
    /Remote endpoints require TLS/);
  assert.throws(() => loadConfig(write({ ...common, backend: 'upstream', upstream: { url: 'ws://127.0.0.1:3001/' }, acidify: {} }), true),
    /only used by the acidify backend/);
  assert.throws(() => loadConfig(write({ ...common, backend: 'upstream', upstream: { url: 'ws://127.0.0.1:3001/' } }), false),
    /explicit --live/);
});

test('upstream backend proxies OneBot actions and events without owning a session', { timeout: 15000 }, async () => {
  const requests = [], headers = [];
  let socket;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, verifyClient: ({ req }) => { headers.push(req.headers); return true; } });
  server.on('connection', ws => {
    socket = ws;
    ws.on('message', data => {
      const request = JSON.parse(data.toString());
      requests.push(request);
      const reply = data => ws.send(JSON.stringify({ ...data, echo: request.echo }));
      if (request.action === 'get_login_info') return reply({ status: 'ok', retcode: 0, data: { user_id: 123456789, nickname: 'up' } });
      if (request.action === 'send_group_msg') return reply({ status: 'ok', retcode: 0, data: { message_id: 4242 } });
      if (request.action === 'delete_msg') return reply({ status: 'ok', retcode: 0, data: null });
      if (request.action === 'set_group_ban') return reply({ status: 'failed', retcode: 1404, message: 'unsupported action' });
      if (request.action === 'get_friend_requests') return reply({ status: 'failed', retcode: 1404, message: 'unsupported action' });
      if (request.action === 'get_friend_request_list') return reply({ status: 'ok', retcode: 0,
        data: [{ user_id: 10002, flag: 'f-1', comment: 'hi', time: 1700000000 }] });
      return reply({ status: 'failed', retcode: 1404, message: `unknown action ${request.action}` });
    });
  });
  await once(server, 'listening');
  const backend = new UpstreamBackend(baseConfig(`ws://127.0.0.1:${server.address().port}/`));
  try {
    await backend.start();
    assert.equal(headers[0].authorization, 'Bearer up-token');
    assert.equal(backend.status().online, true);

    assert.deepEqual(await backend.loginInfo(), { user_id: 123456789, nickname: 'up' });
    assert.equal(requests[0].action, 'get_login_info');

    const sent = await backend.send('group', '20001', [{ type: 'text', data: { text: 'hello' } }]);
    assert.equal(sent.sequence, '4242'); assert.equal(sent.scene, 'group');
    const sendRequest = requests.find(x => x.action === 'send_group_msg');
    assert.deepEqual(sendRequest.params, { group_id: 20001, message: [{ type: 'text', data: { text: 'hello' } }] });

    await backend.recall({ scene: 'group', peer: '20001', sequence: '4242' });
    assert.deepEqual(requests.find(x => x.action === 'delete_msg').params, { message_id: 4242 });

    // Reads may retry under the upstream alias; mutations must never be replayed.
    const friends = await backend.invoke('get_friend_requests', { is_filtered: false, limit: 20 });
    assert.equal(friends.length, 1); assert.equal(friends[0].kind, 'friend'); assert.equal(friends[0].upstreamFlag, 'f-1');
    assert.equal(requests.filter(x => x.action === 'get_friend_requests').length, 1);
    assert.ok(requests.some(x => x.action === 'get_friend_request_list'));
    await assert.rejects(() => backend.invoke('set_group_ban', { group_id: '20001', user_id: '10002', duration: 60 }),
      error => error.code === 'UPSTREAM_ACTION_FAILED');
    assert.equal(requests.filter(x => x.action === 'set_group_ban').length, 1);

    const received = [];
    backend.on('message', ref => received.push(ref));
    socket.send(JSON.stringify({ post_type: 'message', message_type: 'group', group_id: 20001, user_id: 10002,
      message_id: 99, time: 1700000001, message: [{ type: 'text', data: { text: 'hi' } }], sender: { nickname: 'A' } }));
    await until(() => received.length === 1);
    assert.deepEqual({ scene: received[0].scene, peer: received[0].peer, sender: received[0].sender, sequence: received[0].sequence },
      { scene: 'group', peer: '20001', sender: '10002', sequence: '99' });

    const offline = [];
    backend.on('state', value => offline.push(value));
    socket.terminate();
    await until(() => offline.includes('offline'));
    await backend.stop();
    await assert.rejects(() => backend.invoke('get_group_info', { group_id: '20001' }),
      error => error.code === 'UPSTREAM_OFFLINE');
  } finally {
    await backend.stop();
    for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve));
  }
});

test('start fails fast when nothing is listening upstream', { timeout: 10000 }, async () => {
  const backend = new UpstreamBackend(baseConfig('ws://127.0.0.1:1/', { connectTimeoutMs: 1000 }));
  await assert.rejects(() => backend.start(), /did not accept a WebSocket connection|closed the connection/);
  await backend.stop();
});
