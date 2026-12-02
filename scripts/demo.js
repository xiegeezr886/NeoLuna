import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.js';
import { Gateway } from '../src/gateway.js';
import { MockBackend } from '../src/backends/mock.js';
import { InstanceLock } from '../src/instance-lock.js';

const server = new WebSocketServer({ host: '127.0.0.1', port: 0,
  verifyClient: ({ req }) => req.headers.authorization === 'Bearer demo-local-token' && req.headers['x-client-role'] === 'Universal' });
await once(server, 'listening');
const config = { account: '10001', scripts: [resolve('examples/custom-actions.mjs')], reverseWs: { url: `ws://127.0.0.1:${server.address().port}/onebot/v11/ws`,
  token: 'demo-local-token', heartbeatMs: 15000, reconnectMs: 100 } };
const lock = new InstanceLock(resolve('data/demo'));
const store = new Store(join(resolve('data/demo'), 'messages.sqlite'), 'mock:10001');
const backend = new MockBackend(config.account, store), gateway = new Gateway(config, backend, store);
const events = [], requests = new Map(); let sequence = 0;
const connected = new Promise(resolve => server.on('connection', ws => {
  ws.on('message', raw => {
    const packet = JSON.parse(raw.toString());
    if (packet.echo !== undefined) { requests.get(packet.echo)?.(packet); requests.delete(packet.echo); }
    else { events.push(packet); console.log('EVENT', JSON.stringify(packet)); }
  });
  resolve(ws);
}));
const watchdog = setTimeout(() => { console.error('Demo timed out'); process.exit(1); }, 10000);
try {
  console.log('NeoLuna OFFLINE DEMO — all accounts and messages below are simulated.');
  await gateway.start(); const ws = await connected;
  const call = (action, params = {}) => new Promise(resolve => {
    const echo = ++sequence; requests.set(echo, resolve); ws.send(JSON.stringify({ action, params, echo }));
  });
  for (const action of ['get_version_info', 'get_status', 'get_login_info']) console.log(action, JSON.stringify(await call(action)));
  const custom = await call('custom_ping', { value: 'local script works' });
  if (custom.status !== 'ok' || custom.data?.pong !== true) throw new Error('Custom action demo failed');
  console.log('custom_ping', JSON.stringify(custom));
  const sent = await call('send_private_msg', { user_id: 10002, message: 'NeoLuna 外置 OneBot 本地测试' });
  console.log('send_private_msg', JSON.stringify(sent));
  if (sent.status !== 'ok') throw new Error('Demo send failed');
  console.log('get_msg', JSON.stringify(await call('get_msg', { message_id: sent.data.message_id })));
  backend.inject();
  // Queue a final round trip after the event to drain the same WebSocket.
  await call('get_status');
  console.log('unsupported segment', JSON.stringify(await call('send_private_msg', { user_id: 10002, message: '[CQ:image,file=example.png]' })));
  console.log(`Offline exchange complete; persisted message_id=${sent.data.message_id}. Repeat the demo to verify IDs continue increasing.`);
} finally {
  clearTimeout(watchdog); await gateway.stop();
  for (const ws of server.clients) ws.terminate();
  await new Promise(resolve => server.close(resolve)); store.close(); lock.close();
}
