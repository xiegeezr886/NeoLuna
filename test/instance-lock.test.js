import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { InstanceLock } from '../src/instance-lock.js';
import { temporary } from './helpers.js';

test('same-directory instance locking is exclusive and close is idempotent', t => {
  const directory = temporary(t), first = new InstanceLock(directory);
  try {
    assert.throws(() => new InstanceLock(directory), { code: 'INSTANCE_IN_USE' });
    const protocol = new InstanceLock(directory, 'protocol');
    assert.throws(() => new InstanceLock(directory, 'protocol'), { code: 'INSTANCE_IN_USE' });
    protocol.close();
  } finally { first.close(); first.close(); }
  const second = new InstanceLock(directory); second.close();
});

test('OS releases the lock after an owning subprocess is killed, without deleting lock files', { timeout: 10000 }, async t => {
  const directory = temporary(t);
  const child = fork(fileURLToPath(new URL('./fixtures/lock-child.js', import.meta.url)), [directory], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const closed = once(child, 'close');
  try {
    const [ready] = await once(child, 'message'); assert.equal(ready.locked, true);
    assert.throws(() => new InstanceLock(directory), { code: 'INSTANCE_IN_USE' });
    child.kill(); await closed;
    const replacement = new InstanceLock(directory); replacement.close();
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed; }
});
