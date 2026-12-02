import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { temporary, until } from './helpers.js';

test('CLI rejects a second instance before it connects; a replacement starts after a crash', { timeout: 15000 }, async t => {
  const directory = temporary(t), path = join(directory, 'config.json');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await once(server, 'listening');
  let connections = 0; server.on('connection', () => connections++);
  writeFileSync(path, JSON.stringify({ backend: 'mock', account: '10001', dataDir: 'runtime',
    reverseWs: { url: `ws://127.0.0.1:${server.address().port}/`, token: 'local-test' } }));
  const processes = [];
  const launch = () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), '--config', path], { windowsHide: true });
    const record = { child, closed: once(child, 'close'), errors: '' };
    child.stdout.resume(); child.stderr.on('data', b => { record.errors += b; }); processes.push(record); return record;
  };
  try {
    const first = launch(); await until(() => connections === 1);
    const second = launch(), [secondCode] = await second.closed;
    assert.equal(secondCode, 1); assert.match(second.errors, /INSTANCE_IN_USE/); assert.equal(connections, 1);
    first.child.kill(); await first.closed;
    launch(); await until(() => connections === 2);
  } finally {
    for (const p of processes) if (p.child.exitCode === null && p.child.signalCode === null) p.child.kill();
    await Promise.all(processes.map(p => p.closed));
    for (const ws of server.clients) ws.terminate(); await new Promise(resolve => server.close(resolve));
  }
});
