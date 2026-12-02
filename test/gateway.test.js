import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { Gateway } from '../src/gateway.js';
import { Store } from '../src/store.js';
import { MockBackend } from '../src/backends/mock.js';
import { until } from './helpers.js';

test('real reverse WS: headers, full path, lifecycle, echo, events, heartbeat and reconnect', { timeout: 15000 }, async () => {
  const connections = [], packets = [], headers = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, verifyClient: ({ req }) => {
    headers.push(req.headers);
    return req.headers.authorization === 'Bearer local-test-token' && req.url === '/custom/onebot?tenant=a';
  } });
  server.on('connection', ws => {
    connections.push(ws);
    ws.on('message', data => packets.push(JSON.parse(data.toString())));
  });
  await once(server, 'listening');
  const config = { account: '10001', reverseWs: { url: `ws://127.0.0.1:${server.address().port}/custom/onebot?tenant=a`,
    token: 'local-test-token', heartbeatMs: 50, reconnectMs: 80 } };
  const store = new Store(':memory:', 'mock:10001'), backend = new MockBackend(config.account, store);
  const gateway = new Gateway(config, backend, store);
  try {
    await gateway.start();
    await until(() => packets.some(x => x.meta_event_type === 'lifecycle'));
    assert.equal(headers[0]['x-self-id'], '10001'); assert.equal(headers[0]['x-client-role'], 'Universal');
    const ws = connections[0];
    ws.send(JSON.stringify({ action: 'send_group_msg', params: { group_id: 20001,
      message: ['hello', '[CQ:at,qq=all]'].join(' ') }, echo: { nested: [0, false, null] } }));
    await until(() => packets.some(x => x.echo?.nested));
    const sent = packets.find(x => x.echo?.nested); assert.equal(sent.status, 'ok');
    assert.ok(Number.isInteger(sent.data.message_id));
    ws.send('{broken');
    await until(() => packets.some(x => x.wording === 'INVALID_REQUEST'));
    backend.inject('incoming & [literal]');
    await until(() => packets.some(x => x.post_type === 'message'));
    const incoming = packets.find(x => x.post_type === 'message');
    assert.equal(incoming.message[0].data.text, 'incoming & [literal]');
    assert.equal(incoming.neoluna.simulated, true);
    await until(() => packets.some(x => x.meta_event_type === 'heartbeat'));
    assert.equal(packets.find(x => x.meta_event_type === 'heartbeat').status.online, false);
    ws.terminate();
    await until(() => gateway.ws.readyState === 3);
    backend.inject('queued during disconnect');
    await until(() => connections.length === 2 && packets.some(x => x.message?.[0]?.data?.text === 'queued during disconnect'));
    assert.equal(packets.filter(x => x.meta_event_type === 'lifecycle').length, 2);
  } finally {
    await gateway.stop();
    for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve)); store.close();
  }
});

test('rejected authentication cannot dispatch actions or become account online', { timeout: 5000 }, async () => {
  let rejected = 0, connected = false;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, verifyClient: () => { rejected++; return false; } });
  server.on('connection', () => { connected = true; }); await once(server, 'listening');
  const store = new Store(':memory:', 'mock:1'), backend = new MockBackend('1', store);
  const gateway = new Gateway({ account: '1', reverseWs: { url: `ws://127.0.0.1:${server.address().port}/`, token: 'wrong', heartbeatMs: 100, reconnectMs: 100 } }, backend, store);
  try {
    await gateway.start(); await until(() => rejected > 0);
    assert.equal(connected, false); assert.equal(backend.status().online, false);
  } finally { await gateway.stop(); await new Promise(resolve => server.close(resolve)); store.close(); }
});

async function setup() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const sockets = [], packets = [];
  server.on('connection', ws => {
    const index = sockets.length; sockets.push(ws);
    ws.on('message', raw => packets.push({ connection: index, ...JSON.parse(raw.toString()) }));
  });
  await once(server, 'listening');
  const store = new Store(':memory:', 'mock:10001'), backend = new MockBackend('10001', store);
  const gateway = new Gateway({ account: '10001', reverseWs: { url: `ws://127.0.0.1:${server.address().port}/`, token: 'test', heartbeatMs: 1000, reconnectMs: 30 } }, backend, store);
  await gateway.start(); await until(() => packets.some(x => x.meta_event_type === 'lifecycle'));
  return { store, backend, gateway, sockets, packets, async close() {
    await gateway.stop(); for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve)); store.close();
  } };
}

test('status remains responsive during a send; disconnected queued actions never execute on the replacement socket', { timeout: 10000 }, async () => {
  const f = await setup(); let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const sent = [], originalSend = f.backend.send.bind(f.backend);
  f.backend.send = async (...args) => { sent.push(args[2][0].data.text); if (sent.length === 1) await barrier; return originalSend(...args); };
  const send = (ws, echo, text) => ws.send(JSON.stringify({ action: 'send_private_msg', params: { user_id: 10002, message: text }, echo }));
  try {
    send(f.sockets[0], 'old-first', 'first'); await until(() => sent.length === 1);
    send(f.sockets[0], 'old-queued', 'must never send'); await until(() => f.gateway.queued === 2);
    f.sockets[0].send(JSON.stringify({ action: 'get_status', echo: 'status-during-send' }));
    await until(() => f.packets.some(x => x.echo === 'status-during-send'));
    assert.equal(f.packets.find(x => x.echo === 'status-during-send').data.neoluna.queued_actions, 2);
    f.sockets[0].terminate(); await until(() => f.sockets.length === 2);
    release(); await until(() => f.gateway.queued === 0);
    assert.deepEqual(sent, ['first']); assert.equal(f.gateway.cancelledActions, 1);
    assert.equal(f.packets.some(x => x.echo === 'old-first' || x.echo === 'old-queued'), false);
    send(f.sockets[1], 'new-action', 'new'); await until(() => f.packets.some(x => x.echo === 'new-action'));
    assert.deepEqual(sent, ['first', 'new']);
    assert.equal(f.packets.find(x => x.echo === 'new-action').connection, 1);
  } finally { release(); await f.close(); }
});

test('outbox restarts draining when a new connection arrives before the old send rejects', { timeout: 10000 }, async () => {
  const f = await setup(), originalWrite = f.gateway.write.bind(f.gateway);
  let rejectOld, blocked = false;
  f.gateway.write = (ws, body) => {
    if (body.post_type === 'message' && !blocked) {
      blocked = true; return new Promise((_, reject) => { rejectOld = reject; });
    }
    return originalWrite(ws, body);
  };
  try {
    f.backend.inject('survive delayed callback'); await until(() => blocked);
    f.sockets[0].terminate(); await until(() => f.sockets.length === 2);
    assert.ok(f.store.pending()); rejectOld(new Error('old socket failed'));
    await until(() => f.packets.some(x => x.message?.[0]?.data?.text === 'survive delayed callback'));
    await until(() => !f.store.pending());
    assert.equal(f.packets.find(x => x.post_type === 'message').connection, 1);
  } finally { rejectOld?.(new Error('cleanup')); await f.close(); }
});

test('outbox storage failure is visible and retries pending events without needing a reconnect', { timeout: 10000 }, async () => {
  const f = await setup(), originalMark = f.store.markSent.bind(f.store); let failedOnce = false;
  f.store.markSent = id => { if (!failedOnce) { failedOnce = true; throw new Error('storage unavailable'); } originalMark(id); };
  try {
    f.backend.inject('retry after storage failure');
    await until(() => f.gateway.healthIssues.has('OUTBOX_COMMIT_FAILED'));
    assert.ok(f.store.pending()); assert.equal(f.gateway.status().good, false);
    await until(() => !f.store.pending());
    await until(() => f.packets.filter(x => x.post_type === 'message').length === 2);
    const messages = f.packets.filter(x => x.post_type === 'message');
    assert.equal(messages.length, 2); assert.equal(messages[0].message_id, messages[1].message_id);
    assert.equal(f.sockets.length, 1);
    assert.equal(f.gateway.healthIssues.has('OUTBOX_COMMIT_FAILED'), false);
  } finally { await f.close(); }
});

test('a store outage backs off during incoming traffic, then drains every pending message in order', async () => {
  const f = await setup(), read = f.store.pending.bind(f.store);
  let fail = true, reads = 0;
  f.store.pending = () => { reads++; if (fail) throw new Error('busy'); return read(); };
  try {
    for (let i = 0; i < 20; i++) f.backend.inject('queued ' + i);
    assert.equal(reads, 1);
    assert.ok(f.gateway.status().neoluna.health_issues.includes('OUTBOX_READ_FAILED'));
    fail = false;
    await until(() => f.packets.filter(x => x.post_type === 'message').length === 20);
    assert.deepEqual(f.packets.filter(x => x.post_type === 'message').map(x => x.raw_message),
      Array.from({ length: 20 }, (_, i) => 'queued ' + i));
    assert.equal(read(), undefined);
    assert.equal(f.gateway.healthIssues.has('OUTBOX_READ_FAILED'), false);
    assert.equal(f.sockets.length, 1);
  } finally { await f.close(); }
});
