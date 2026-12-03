import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { until, temporary } from './helpers.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

test('CLI: upstream backend serves a reverse OneBot client end to end', { timeout: 30000 }, async t => {
  const received = [];
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  upstream.on('connection', ws => {
    ws.on('message', data => {
      const request = JSON.parse(data.toString());
      received.push(request);
      const reply = body => ws.send(JSON.stringify({ ...body, echo: request.echo }));
      if (request.action === 'get_login_info') return reply({ status: 'ok', retcode: 0, data: { user_id: 10001, nickname: 'upstream' } });
      if (request.action === 'send_group_msg') return reply({ status: 'ok', retcode: 0, data: { message_id: 4242 } });
      return reply({ status: 'failed', retcode: 1404, message: 'unsupported action' });
    });
  });
  const app = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const packets = [];
  app.on('connection', ws => { ws.on('message', data => packets.push(JSON.parse(data.toString()))); });
  // Both listeners must be attached in the same tick: a server started with
  // port 0 can emit 'listening' while the other await is still pending.
  await Promise.all([once(upstream, 'listening'), once(app, 'listening')]);

  const dir = temporary(t);
  const config = join(dir, 'config.json');
  writeFileSync(config, JSON.stringify({ backend: 'upstream', account: '10001', dataDir: 'data', scripts: [],
    reverseWs: { url: `ws://127.0.0.1:${app.address().port}/onebot/v11/ws`, tokenEnv: 'NEOLUNA_ONEBOT_TOKEN', heartbeatMs: 500, reconnectMs: 200 },
    upstream: { url: `ws://127.0.0.1:${upstream.address().port}/`, tokenEnv: 'NEOLUNA_UPSTREAM_TOKEN' } }));
  let output = '';
  const child = spawn(process.execPath, ['src/cli.js', '--config', config, '--live'], { cwd: root,
    env: { ...process.env, NEOLUNA_ONEBOT_TOKEN: 'app-token', NEOLUNA_UPSTREAM_TOKEN: 'up-token' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 5000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  try {
    await until(() => packets.some(x => x.meta_event_type === 'lifecycle'), 15000);
    const socket = [...app.clients][0];
    socket.send(JSON.stringify({ action: 'send_group_msg', params: { group_id: 20001, message: [{ type: 'text', data: { text: 'hello' } }] }, echo: 'e1' }));
    await until(() => packets.some(x => x.echo === 'e1'), 15000);
    const response = packets.find(x => x.echo === 'e1');
    assert.equal(response.status, 'ok', output);
    assert.ok(Number.isInteger(response.data.message_id));
    const forwarded = received.find(x => x.action === 'send_group_msg');
    assert.deepEqual(forwarded.params, { group_id: 20001, message: [{ type: 'text', data: { text: 'hello' } }] });

    [...upstream.clients][0].send(JSON.stringify({ post_type: 'message', message_type: 'group', group_id: 20001,
      user_id: 10002, message_id: 99, time: 1700000000, message: [{ type: 'text', data: { text: 'from upstream' } }],
      sender: { nickname: 'A' } }));
    await until(() => packets.some(x => x.post_type === 'message'), 15000);
    const incoming = packets.find(x => x.post_type === 'message');
    assert.equal(incoming.message[0].data.text, 'from upstream');
    assert.equal(incoming.group_id, 20001);

    await until(() => packets.some(x => x.meta_event_type === 'heartbeat'), 5000);
    const heartbeat = packets.filter(x => x.meta_event_type === 'heartbeat').at(-1);
    assert.equal(heartbeat.status.neoluna.backend, 'upstream');
    assert.equal(heartbeat.status.neoluna.session_owner, 'upstream_and_official_client');
    assert.equal(heartbeat.status.neoluna.websocket_connected, true);
  } finally {
    await stop();
    for (const ws of upstream.clients) ws.terminate();
    for (const ws of app.clients) ws.terminate();
    await new Promise(resolve => upstream.close(resolve)); await new Promise(resolve => app.close(resolve));
  }
});
