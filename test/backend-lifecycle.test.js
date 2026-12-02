import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fork } from 'node:child_process';
import { join } from 'node:path';
import { AcidifyBackend } from '../src/backends/acidify.js';
import { InstanceLock } from '../src/instance-lock.js';
import { temporary, until } from './helpers.js';

class WorkerDouble extends EventEmitter {
  constructor(mode = 'normal') {
    super(); this.mode = mode; this.pid = 123; this.connected = true;
    this.exitCode = null; this.signalCode = null; this.stderr = new EventEmitter();
  }
  send(message, callback) {
    if (this.mode === 'send-throw' && message.type === 'rpc') throw new Error('secret transport error');
    if (this.mode === 'send-error' && message.type === 'rpc') { queueMicrotask(() => callback(new Error('secret'))); return; }
    callback?.(null);
    if (message.type === 'init' && this.mode !== 'no-ready') queueMicrotask(() => {
      this.emit('message', { type: 'ready' }); this.emit('message', { type: 'state', value: 'online' });
    });
    if (message.type === 'stop') this.finish(0);
    if (message.type === 'rpc' && this.mode === 'normal') queueMicrotask(() => this.emit('message', { type: 'result', id: message.id, value: { user_id: 1 } }));
  }
  finish(code) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code; this.connected = false;
    queueMicrotask(() => { this.emit('exit', code); this.emit('close', code); });
  }
  kill() { this.finish(1); return true; }
}
function fixture(mode, options = {}) {
  const child = new WorkerDouble(mode);
  const backend = new AcidifyBackend({ account: '1', dataDir: 'unused', acidify: {} }, {
    forkWorker: () => child, startupMs: 50, rpcMs: 50, shutdownMs: 50, ...options
  });
  return { child, backend };
}
test('backend startup, RPC correlation, and repeated stop clean up pending work', async () => {
  const { backend } = fixture('normal'); await backend.start();
  assert.equal(backend.status().online, true); assert.deepEqual(await backend.loginInfo(), { user_id: 1 });
  await Promise.all([backend.stop(), backend.stop()]);
  assert.equal(backend.pending.size, 0); assert.equal(backend.status().neoluna.state, 'stopped');
  assert.throws(() => backend.loginInfo(), { code: 'OFFLINE' });
});
test('startup timeout kills the owned worker and exposes its reason', async () => {
  const { child, backend } = fixture('no-ready');
  await assert.rejects(() => backend.start(), /timed out/); await backend.stop();
  assert.notEqual(child.exitCode, null); assert.equal(backend.status().neoluna.last_failure, 'WORKER_START_TIMEOUT');
});
for (const mode of ['send-throw', 'send-error', 'no-result']) {
  test(`worker ${mode} yields unknown outcome and prevents further sends`, async () => {
    const { backend } = fixture(mode); await backend.start();
    await assert.rejects(() => backend.send('private', '2', []), { code: 'OUTCOME_UNKNOWN' });
    assert.equal(backend.status().online, false); assert.equal(backend.pending.size, 0);
    assert.throws(() => backend.send('private', '2', []), { code: 'OFFLINE' }); await backend.stop();
  });
}
test('signer process failure survives fragmented stderr and marks in-flight calls unknown', async () => {
  const { child, backend } = fixture('no-result'); await backend.start();
  const pending = assert.rejects(backend.send('private', '2', []), { code: 'OUTCOME_UNKNOWN' });
  child.stderr.emit('data', Buffer.from('NEOLUNA_SIG')); child.stderr.emit('data', Buffer.from('NER_FATAL\n'));
  child.finish(70); await pending; await backend.stop();
  assert.equal(backend.status().neoluna.signer, 'failed'); assert.equal(backend.status().neoluna.last_failure, 'SIGNER_FAILED');
});
test('IPC disconnect rejects pending calls and cannot leave account online', async () => {
  const { child, backend } = fixture('no-result'); await backend.start();
  const pending = assert.rejects(backend.friends(), { code: 'OUTCOME_UNKNOWN' });
  child.connected = false; child.emit('disconnect'); await pending; await backend.stop();
  assert.equal(backend.status().online, false);
});

for (const reason of ['offline', 'disconnect', 'fatal', 'timeout']) {
  test(`${reason} latches termination and ignores late online, message and result IPC`, async () => {
    const { child, backend } = fixture('no-result'); await backend.start();
    const messages = [], qrs = [];
    backend.on('message', message => messages.push(message)); backend.on('qr', path => qrs.push(path));
    const sent = assert.rejects(backend.send('private', '2', []), { code: 'OUTCOME_UNKNOWN' });
    const queried = assert.rejects(backend.friends(), { code: 'OUTCOME_UNKNOWN' });
    if (reason === 'offline') child.emit('message', { type: 'state', value: 'offline' });
    if (reason === 'disconnect') { child.connected = false; child.emit('disconnect'); }
    if (reason === 'fatal') child.stderr.emit('data', Buffer.from('NEOLUNA_FATAL:ACCOUNT_OFFLINE\n'));
    if (reason === 'timeout') await Promise.all([sent, queried]);
    child.emit('message', { type: 'state', value: 'online' });
    child.emit('message', { type: 'result', id: 1, value: { accepted: true } });
    child.emit('message', { type: 'message', value: { secret: 'late event' } });
    child.emit('message', { type: 'qr', path: 'stale-qr.png' });
    await Promise.all([sent, queried]);
    assert.equal(backend.status().online, false); assert.equal(backend.pending.size, 0);
    assert.deepEqual(messages, []); assert.deepEqual(qrs, []);
    assert.ok(backend.status().neoluna.terminal_failure); assert.notEqual(child.exitCode, null);
    assert.throws(() => backend.send('private', '2', []), { code: 'OFFLINE' });
    await backend.stop();
  });
}

test('an acknowledged RPC remains successful when account-offline IPC follows it', async () => {
  const { child, backend } = fixture('no-result'); await backend.start();
  const pending = backend.send('private', '2', []);
  const receipt = { sequence: '1', time: 100 };
  child.emit('message', { type: 'result', id: 1, value: receipt });
  child.emit('message', { type: 'state', value: 'offline' });
  assert.deepEqual(await pending, receipt); assert.equal(backend.status().online, false);
  assert.equal(backend.status().neoluna.terminal_failure, 'ACCOUNT_OFFLINE'); await backend.stop();
});

test('a late IPC callback cannot invalidate an already acknowledged RPC', async () => {
  const { child, backend } = fixture('no-result'); await backend.start();
  const original = child.send.bind(child); let callback;
  child.send = (message, cb) => { if (message.type === 'rpc') callback = cb; else original(message, cb); };
  const pending = backend.send('private', '2', []);
  child.emit('message', { type: 'result', id: 1, value: { sequence: '1' } });
  callback(new Error('late IPC failure'));
  assert.deepEqual(await pending, { sequence: '1' }); assert.equal(backend.status().online, true);
  assert.equal(backend.status().neoluna.terminal_failure, null); await backend.stop();
});

test('stopping before worker readiness settles startup and cannot be undone by late IPC', async () => {
  const { child, backend } = fixture('no-ready');
  const started = assert.rejects(backend.start(), /stopped/);
  const stopped = backend.stop();
  child.emit('message', { type: 'ready' }); child.emit('message', { type: 'state', value: 'online' });
  await Promise.all([started, stopped]);
  assert.equal(backend.status().neoluna.state, 'stopped');
  assert.equal(backend.status().neoluna.last_failure, null);
});

test('startup timeout remains terminal despite late ready and online IPC', async () => {
  const { child, backend } = fixture('no-ready');
  await assert.rejects(backend.start(), /timed out/);
  child.emit('message', { type: 'ready' }); child.emit('message', { type: 'state', value: 'online' });
  assert.equal(backend.status().online, false);
  assert.equal(backend.status().neoluna.terminal_failure, 'WORKER_START_TIMEOUT'); await backend.stop();
});

test('status describes login evidence without claiming to observe core TCP connectivity', async () => {
  const { backend } = fixture('normal'); await backend.start();
  assert.equal(backend.status().neoluna.online_basis, 'login_and_offline_events');
  assert.equal(backend.status().neoluna.protocol_connection_observed, false);
  assert.equal(backend.status().neoluna.terminal_failure, null); await backend.stop();
});

test('specific signer failure survives exit code 70 and late successful-sign IPC', async () => {
  const { child, backend } = fixture('no-result'); await backend.start();
  const pending = assert.rejects(backend.send('private', '2', []), { code: 'OUTCOME_UNKNOWN' });
  child.stderr.emit('data', Buffer.from('NEOLUNA_SIGNER_FATAL:SIGNER_VERSION_'));
  child.stderr.emit('data', Buffer.from('MISSING\n'));
  child.emit('message', { type: 'signer', value: 'responded' }); child.finish(70);
  await pending; await backend.stop();
  assert.equal(backend.status().neoluna.signer, 'failed');
  assert.equal(backend.status().neoluna.signer_failure, 'SIGNER_VERSION_MISSING');
  assert.equal(backend.status().neoluna.last_failure, 'SIGNER_VERSION_MISSING');
});
test('actual worker initialization failure is diagnosed and its protocol lock is released', { timeout: 10000 }, async t => {
  const directory = temporary(t);
  const backend = new AcidifyBackend({ account: '10001', dataDir: directory, acidify: { signer: {}, appInfo: {} } }, {
    forkWorker: (file, args, options) => fork(file, args, { ...options,
      env: { ...options.env, USERPROFILE: directory, HOME: directory } })
  });
  try {
    await assert.rejects(() => backend.start(), /exited before ready/);
    await until(() => backend.status().neoluna.last_failure === 'CORE_INIT_FAILED');
  } finally { await backend.stop(); }
  const lock = new InstanceLock(directory, 'protocol'); lock.close();
});
