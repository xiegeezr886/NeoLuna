import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Store, SessionVault } from '../src/store.js';
import { temporary } from './helpers.js';

const ref = { scene: 'private', peer: '2', sender: '2', sequence: '9007199254740993', time: 100,
  message: [{ type: 'text', data: { text: 'hi' } }], meta: { messageUid: 18446744073709551615n } };

test('mapping preserves uint64, deduplicates, survives restart and isolates accounts', t => {
  const path = join(temporary(t), 'messages.sqlite');
  let store = new Store(path, 'mock:1');
  const id = store.saveMessage(ref);
  assert.equal(store.saveMessage({ ...ref, meta: { random: 42 } }), id);
  assert.equal(store.getMessage(id).meta.messageUid, '18446744073709551615');
  assert.equal(store.getMessage(id).meta.random, 42);
  store.close(); store = new Store(path, 'mock:1');
  assert.equal(store.getMessage(id).sequence, ref.sequence);
  assert.ok(store.saveMessage({ ...ref, time: 101 }) > id);
  store.close(); store = new Store(path, 'acidify:1');
  assert.throws(() => store.getMessage(id), { code: 'MESSAGE_NOT_FOUND' });
  store.close();
});
test('message and event persist atomically; duplicate push adds no second event', () => {
  const store = new Store(':memory:', '1');
  assert.throws(() => store.receive(ref, () => { throw new Error('bad conversion'); }));
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM messages').get().n, 0);
  store.receive(ref, message_id => ({ message_id }));
  store.receive(ref, message_id => ({ message_id }));
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM outbox').get().n, 1);
  store.markSent(store.pending().id); assert.equal(store.pending(), undefined);
  store.close();
});
test('int32 exhaustion fails without wrapping or reusing IDs', () => {
  const store = new Store(':memory:', '1'); store.saveMessage(ref);
  store.db.prepare("UPDATE sqlite_sequence SET seq=2147483647 WHERE name='messages'").run();
  assert.throws(() => store.saveMessage({ ...ref, time: 102 }), { code: 'ID_EXHAUSTED' });
  store.close();
});
test('unfinished side effects become unknown after restart, not retried', t => {
  const path = join(temporary(t), 'messages.sqlite');
  let store = new Store(path, '1'); const id = store.startAction('send_msg'); store.close();
  store = new Store(path, '1');
  assert.equal(store.db.prepare('SELECT state FROM actions WHERE id=?').get(id).state, 'unknown'); store.close();
});
test('session snapshots have monotonic revisions and last committed state after restart', t => {
  const path = join(temporary(t), 'credentials.sqlite');
  let vault = new SessionVault(path);
  assert.equal(vault.save('1', '{"ticket":"first"}'), 1);
  assert.equal(vault.save('1', '{"ticket":"second"}'), 2);
  vault.close(); vault = new SessionVault(path);
  assert.equal(vault.read('1').snapshot, '{"ticket":"second"}');
  assert.equal(vault.save('1', '{}'), 3); vault.close();
});

test('reply lookup distinguishes reused QQ sequences by sender and timestamp', () => {
  const store = new Store(':memory:', 'acidify:1');
  try {
    const ref = { scene: 'group', peer: '2', sequence: '9', sender: '3', time: 10, message: [] };
    const first = store.saveMessage(ref), second = store.saveMessage({ ...ref, time: 11 });
    assert.equal(store.findMessage('group', '2', '9', '3', 10), first);
    assert.equal(store.findMessage('group', '2', '9', '3', 11), second);
    assert.equal(store.findMessage('group', '2', '9', '3', 12), null);
    assert.equal(store.findMessage('group', '2', '9'), null);
  } finally { store.close(); }
});

test('outbox is a bounded queue: the newest rows survive and old rows are pruned', () => {
  const store = new Store(':memory:', '1');
  try {
    const insert = (sent, n) => {
      const stmt = store.db.prepare('INSERT INTO outbox(account,event_key,body,sent) VALUES(?,?,?,?)');
      for (let i = 0; i < n; i++) stmt.run('1', `${sent}:${i}`, '{}', sent);
    };
    insert(0, 6000); insert(1, 2500);
    const removed = store.pruneOutbox({ sentLimit: 2000, pendingLimit: 5000 });
    assert.deepEqual(removed, { sent: 500, pending: 1000 });
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM outbox WHERE sent=0').get().n, 5000);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM outbox WHERE sent=1').get().n, 2000);
    assert.equal(store.db.prepare('SELECT event_key FROM outbox WHERE sent=0 ORDER BY id DESC LIMIT 1').get().event_key, '0:5999');
    // A no-op prune leaves everything alone.
    assert.deepEqual(store.pruneOutbox({ sentLimit: 2000, pendingLimit: 5000 }), { sent: 0, pending: 0 });
  } finally { store.close(); }
});
