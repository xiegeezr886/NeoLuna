import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Actions } from '../src/actions.js';
import { MockBackend } from './fixtures/mock-backend.js';

async function fixture(t) {
  const store = new Store(':memory:', 'mock:10001'), backend = new MockBackend('10001', store);
  t.after(() => store.close()); await backend.start();
  return { store, backend, actions: new Actions(backend, store) };
}
test('send/read/reply/recall use persistent conversation-bound IDs', async t => {
  const { store, actions } = await fixture(t);
  const sent = await actions.handle({ action: 'send_private_msg', params: { user_id: 10002, message: 'hello' }, echo: { x: 0 } });
  assert.equal(sent.status, 'ok'); assert.deepEqual(sent.echo, { x: 0 });
  const id = sent.data.message_id;
  const read = await actions.handle({ action: 'get_msg', params: { message_id: id } });
  assert.equal(read.data.message[0].data.text, 'hello');
  assert.equal(store.getMessage(id).meta.messageUid, '18446744073709551615');
  const reply = { action: 'send_private_msg', params: { user_id: 10003, message: `[CQ:reply,id=${id}]reply` } };
  assert.equal((await actions.handle(reply)).wording, 'INVALID_REPLY');
  reply.params.user_id = 10002; assert.equal((await actions.handle(reply)).status, 'ok');
  assert.equal((await actions.handle({ action: 'delete_msg', params: { message_id: id } })).status, 'ok');
  assert.equal((await actions.handle(reply)).wording, 'INVALID_REPLY');
});
test('offline, unsupported content and suffix variants never send', async t => {
  const { actions, backend, store } = await fixture(t);
  for (const [action, params] of [['send_group_msg', { group_id: 2, message: 'text[CQ:image,file=x]' }],
    ['send_msg_async', { user_id: 2, message: 'x' }], ['send_msg_rate_limited', {}],
    ['send_msg', { message_type: 'invalid', message: 'x' }], ['send_private_msg', { user_id: 2, message: '[CQ:at,qq=all]' }]]) {
    const response = await actions.handle({ action, params, echo: null });
    assert.equal(response.status, 'failed'); assert.equal(response.echo, null);
  }
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM actions').get().n, 0);
  await backend.stop();
  assert.equal((await actions.handle({ action: 'send_msg', params: { user_id: 2, message: 'x' } })).wording, 'OFFLINE');
  assert.equal((await actions.handle({ action: 'get_status' })).data.online, false);
});
test('send failure does not fabricate success and is journaled as outcome unknown', async t => {
  const { actions, backend, store } = await fixture(t);
  backend.send = async () => { throw new Error('socket lost with secret data'); };
  const response = await actions.handle({ action: 'send_msg', params: { user_id: 2, message: 'hi' }, echo: false });
  assert.equal(response.wording, 'OUTCOME_UNKNOWN'); assert.equal(response.echo, false);
  assert.ok(!JSON.stringify(response).includes('secret'));
  assert.equal(store.db.prepare('SELECT state FROM actions').get().state, 'unknown');
});
test('get_msg rejects unrepresentable real_id instead of truncating it', async t => {
  const { store, actions } = await fixture(t);
  const id = store.saveMessage({ scene: 'private', peer: '2', sender: '2', sequence: '9007199254740993', time: 100, message: [] });
  assert.equal((await actions.handle({ action: 'get_msg', params: { message_id: id } })).wording, 'PRECISION_LOSS');
});
test('a matching OneBot self_id is accepted on any action and removed before validation; another account is refused', async t => {
  const { actions } = await fixture(t);
  assert.equal((await actions.handle({ action: 'get_status', params: { self_id: '10001' } })).status, 'ok');
  // Parameter validation passes once self_id is gone; the mock backend then reports the missing operation.
  const member = await actions.handle({ action: 'get_group_member_info', params: { group_id: 2, user_id: 3, no_cache: false, self_id: 10001 } });
  assert.equal(member.wording, 'UNSUPPORTED_ACTION');
  assert.equal((await actions.handle({ action: 'get_status', params: { self_id: 10002 } })).wording, 'SELF_ID_MISMATCH');
  assert.equal((await actions.handle({ action: 'get_status', params: { self_id: 10002 } })).retcode, 1400);
});
test('mapping failure after backend acceptance is reported as unknown, never safely retryable', async t => {
  const { actions, store } = await fixture(t);
  store.saveMessage = () => { throw new Error('disk unavailable'); };
  const response = await actions.handle({ action: 'send_msg', params: { user_id: 2, message: 'hello' } });
  assert.equal(response.wording, 'OUTCOME_UNKNOWN');
  assert.equal(store.db.prepare('SELECT state FROM actions').get().state, 'unknown');
});
