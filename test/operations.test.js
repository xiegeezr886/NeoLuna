import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@acidify/core';
import { executeOperation, operations, prepareOperation } from '../src/operations.js';
import { ApiError } from '../src/util.js';
import { Actions } from '../src/actions.js';
import { Store } from '../src/store.js';
import { requestData, protocolSubscriptions } from '../src/protocol-events.js';
import { join } from 'node:path';
import { temporary } from './helpers.js';

test('group administration maps OneBot fields to typed public core arguments without implicit retries', async () => {
  const cases = [
    ['set_group_name', { group_id: 20, group_name: 'name' }, 'setGroupName', [20n, 'name']],
    ['set_group_card', { group_id: 20, user_id: 10, card: '' }, 'setGroupMemberCard', [20n, 10n, '']],
    ['set_group_admin', { group_id: 20, user_id: 10, enable: false }, 'setGroupMemberAdmin', [20n, 10n, false]],
    ['set_group_ban', { group_id: 20, user_id: 10, duration: 0 }, 'setGroupMemberMute', [20n, 10n, 0]],
    ['set_group_whole_ban', { group_id: 20, enable: true }, 'setGroupWholeMute', [20n, true]],
    ['set_group_kick', { group_id: 20, user_id: 10, reject_add_request: true, reason: 'reason' }, 'kickGroupMember', [20n, 10n, true, 'reason']],
    ['set_group_special_title', { group_id: 20, user_id: 10, special_title: 'title' }, 'setGroupMemberSpecialTitle', [20n, 10n, 'title']],
    ['set_group_leave', { group_id: 20 }, 'quitGroup', [20n]],
    ['delete_friend', { user_id: 10, block: true }, 'deleteFriend', [10n, true]],
    ['send_like', { user_id: 10, times: 3 }, 'sendProfileLike', [10n, 3]],
    ['group_poke', { group_id: 20, user_id: 10 }, 'sendGroupNudge', [20n, 10n]],
    ['friend_poke', { user_id: 10 }, 'sendFriendNudge', [10n, false]]
  ];
  for (const [name, input, method, expected] of cases) {
    const calls = [], bot = { [method]: async (...args) => { calls.push(args); } };
    assert.equal(await executeOperation(bot, name, input, {}), null); assert.deepEqual(calls, [expected]);
    bot[method] = async () => { calls.push('failed once'); throw new ApiError(1400, 'private core detail', 'REJECTED'); };
    await assert.rejects(executeOperation(bot, name, input, {}), { code: 'OUTCOME_UNKNOWN' });
    assert.equal(calls.length, 2);
  }
});

test('unknown, lossy and unsupported parameters are rejected before any core invocation', async () => {
  for (const [name, p] of [
    ['set_group_ban', { group_id: 1, user_id: 2, duration: -1 }], ['set_group_admin', { group_id: 1, user_id: 2, enable: 'maybe' }],
    ['set_group_leave', { group_id: 1, is_dismiss: true }], ['set_group_special_title', { group_id: 1, user_id: 2, duration: 100 }],
    ['set_group_name', { group_id: '9007199254740993', group_name: 'x' }], ['set_group_name', { group_id: 1, group_name: 'x', secret: 1 }],
    ['set_friend_add_request', { flag: 'x', remark: 'unsupported remark' }]
  ]) assert.throws(() => prepareOperation(name, p), ApiError);
  await assert.rejects(executeOperation({}, 'set_group_name', { group_id: 1, group_name: 'x' }, {}), { code: 'UNSUPPORTED_ACTION' });
});

test('announcements and file mutations preserve returned identifiers and reject unusable receipts', async () => {
  const calls = [], media = { async read() { return new Int8Array([1, 2]); }, async image() { return { bytes: new Int8Array([3]), format: core.ImageFormat.PNG }; } };
  const bot = {
    async sendGroupAnnouncement(...args) { calls.push(args); return 'notice'; },
    async uploadGroupFile(...args) { calls.push(args); return 'file'; }, async uploadPrivateFile(...args) { calls.push(args); return 'private-file'; },
    async createGroupFolder(...args) { calls.push(args); return 'folder'; }
  };
  assert.deepEqual(await executeOperation(bot, '_send_group_notice', { group_id: 1, content: 'notice', image: 'x', confirm_required: true }, { media }), { notice_id: 'notice' });
  assert.deepEqual(calls[0], [1n, 'notice', new Int8Array([3]), core.ImageFormat.PNG, false, false, true, false]);
  assert.deepEqual(await executeOperation(bot, 'upload_group_file', { group_id: 1, file: 'x', name: 'x.bin', folder: 'f' }, { media }), { file_id: 'file' });
  assert.deepEqual(calls[1], [1n, 'x.bin', new Int8Array([1, 2]), 'f']);
  assert.deepEqual(await executeOperation(bot, 'upload_private_file', { user_id: 2, file: 'x', name: 'x.bin' }, { media }), { file_id: 'private-file' });
  assert.deepEqual(await executeOperation(bot, 'create_group_file_folder', { group_id: 1, name: 'n' }, {}), { folder_id: 'folder' });
  bot.createGroupFolder = async () => '';
  await assert.rejects(executeOperation(bot, 'create_group_file_folder', { group_id: 1, name: 'n' }, {}), { code: 'OUTCOME_UNKNOWN' });
  media.read = async () => { throw new ApiError(1400, 'Invalid file', 'INVALID_MEDIA'); };
  await assert.rejects(executeOperation(bot, 'upload_group_file', { group_id: 1, file: 'x', name: 'x' }, { media }), { code: 'INVALID_MEDIA' });
  assert.equal(calls.length, 4);
});

test('file list, notices and essence reads serialize Kotlin collections and preserve 64-bit file sizes', async () => {
  const list = values => ({ asJsReadonlyArrayView: () => values });
  const bot = {
    async getGroupFileList() { return { files: list([{ fileId: 'f', fileName: 'n', parentFolderId: '/', fileSize: 9007199254740993n,
      uploadedTime: 1n, expireTime: 0n, modifiedTime: 2n, downloadedTimes: 3, uploaderUin: 10n }]), folders: list([]) }; },
    async getGroupAnnouncements() { return [{ announcementId: 'n', senderId: 10n, time: 1n, content: 'notice', imageUrl: null, confirmRequired: false, isPinned: true }]; },
    async getGroupEssenceMessages() { return { messages: list([]), isEnd: true }; }
  };
  assert.equal((await executeOperation(bot, 'get_group_root_files', { group_id: 20 }, {})).files[0].file_size, '9007199254740993');
  assert.equal((await executeOperation(bot, '_get_group_notice', { group_id: 20 }, {}))[0].message.text, 'notice');
  assert.deepEqual(await executeOperation(bot, 'get_essence_msg_list', { group_id: 20 }, { core }), { messages: [], is_end: true });
});

test('file management mutations preserve folder context and reject duplicate or extra fields', async () => {
  for (const [action, input, method, args] of [
    ['delete_group_file', { group_id: 1, file_id: 'f' }, 'deleteGroupFile', [1n, 'f']],
    ['rename_group_file', { group_id: 1, file_id: 'f', new_name: 'new', folder_id: 'a' }, 'renameGroupFile', [1n, 'f', 'a', 'new']],
    ['move_group_file', { group_id: 1, file_id: 'f', parent_directory: 'a', target_directory: 'b' }, 'moveGroupFile', [1n, 'f', 'a', 'b']],
    ['set_group_file_permanent', { group_id: 1, file_id: 'f' }, 'persistGroupFile', [1n, 'f']],
    ['rename_group_file_folder', { group_id: 1, folder_id: 'f', new_name: 'new' }, 'renameGroupFolder', [1n, 'f', 'new']],
    ['delete_group_folder', { group_id: 1, folder_id: 'f' }, 'deleteGroupFolder', [1n, 'f']],
    ['_del_group_notice', { group_id: 1, notice_id: 'n' }, 'deleteGroupAnnouncement', [1n, 'n']]
  ]) {
    let called = 0;
    await executeOperation({ [method]: async (...actual) => { called++; assert.deepEqual(actual, args); } }, action, input, {});
    assert.equal(called, 1);
  }
});

test('request flags survive restarts, isolate accounts and never replay uncertain approvals', async t => {
  const path = join(temporary(t), 'requests.sqlite'); let store = new Store(path, 'acidify:1');
  const ref = requestData('group_add', { groupUin: 20n, notificationSeq: 9007199254740993n, initiatorUin: 2n, initiatorUid: 'uid', isFiltered: true, comment: 'hi' });
  const flag = store.saveRequest(ref); assert.equal(store.saveRequest(ref), flag); store.close(); store = new Store(path, 'acidify:1');
  const foreign = new Store(path, 'acidify:2'); assert.throws(() => foreign.getRequest(flag), { code: 'REQUEST_NOT_FOUND' }); foreign.close();
  let calls = 0;
  const backend = { assertReady() {}, async invoke(name, p, context) {
    calls++; assert.equal(context.requestData.sequence, '9007199254740993');
    return executeOperation({ async setGroupRequest(...args) {
      assert.deepEqual(args, [20n, 9007199254740993n, 1, true, true, '']); throw new Error('lost response');
    }, async setGroupInvitation() {} }, name, p, context);
  } };
  const actions = new Actions(backend, store), request = { action: 'set_group_add_request', params: { flag, sub_type: 'add' } };
  assert.equal((await actions.handle(request)).wording, 'OUTCOME_UNKNOWN');
  assert.equal(store.getRequest(flag).status, 'unknown'); store.close(); store = new Store(path, 'acidify:1');
  const again = new Actions(backend, store);
  assert.equal((await again.handle(request)).wording, 'REQUEST_NOT_PENDING'); assert.equal(calls, 1); store.close();
});

test('friend, invited-member and self-invitation approvals use distinct core operations', async t => {
  const store = new Store(':memory:', 'acidify:1'); t.after(() => store.close()); const calls = [];
  const bot = { async getFriendRequests() { return [{ initiatorUid: 'u2', time: 10n, state: { name: 'PENDING' } }]; },
    async setFriendRequest(...args) { calls.push(['friend', ...args]); }, async setGroupRequest(...args) { calls.push(['request', ...args]); }, async setGroupInvitation(...args) { calls.push(['invite', ...args]); } };
  const backend = { assertReady() {}, invoke: (name, p, context) => executeOperation(bot, name, p, context) }, actions = new Actions(backend, store);
  for (const [kind, action, subtype] of [['friend', 'set_friend_add_request'], ['group_invited_add', 'set_group_add_request', 'add'], ['group_invite', 'set_group_add_request', 'invite']]) {
    const flag = store.saveRequest(requestData(kind, { initiatorUin: 2n, initiatorUid: 'u2', time: 10n, groupUin: 20n, notificationSeq: 10n, isFiltered: false }));
    assert.equal((await actions.handle({ action, params: { flag, approve: false, ...(subtype ? { sub_type: subtype } : {}) } })).status, 'ok');
    assert.equal(store.getRequest(flag).status, 'done');
  }
  assert.deepEqual(calls, [['friend', 'u2', false, false], ['request', 20n, 10n, 22, false, false, ''], ['invite', 20n, 10n, false]]);
});

test('an old friend flag cannot approve a newer request and interrupted approvals stay blocked', async t => {
  const path = join(temporary(t), 'requests.sqlite'); let store = new Store(path, 'acidify:1');
  const ref = requestData('friend', { initiatorUin: 2n, initiatorUid: 'u2', time: 10n });
  const flag = store.saveRequest(ref); let writes = 0;
  const bot = { async getFriendRequests() { return [{ initiatorUid: 'u2', time: 20n, state: { name: 'PENDING' } }]; }, async setFriendRequest() { writes++; } };
  const backend = { assertReady() {}, invoke: (a, p, c) => executeOperation(bot, a, p, c) }, actions = new Actions(backend, store);
  assert.equal((await actions.handle({ action: 'set_friend_add_request', params: { flag } })).wording, 'REQUEST_STALE');
  assert.equal(writes, 0);
  const newer = store.saveRequest({ ...ref, time: 20 }); assert.notEqual(newer, flag);
  assert.throws(() => store.getRequest(flag), { code: 'REQUEST_NOT_FOUND' });
  store.claimRequest(newer); store.close(); store = new Store(path, 'acidify:1');
  assert.equal(store.getRequest(newer).status, 'unknown');
  assert.equal(store.saveRequest({ ...ref, time: 30 }), newer); store.close();
});

test('filtered friend rejection is rejected before the core silent no-op path', async () => {
  let calls = 0;
  await assert.rejects(executeOperation({ async getFriendRequests() { calls++; }, async setFriendRequest() { calls++; } },
    'set_friend_add_request', { flag: 'f', approve: false }, { requestData: { initiatorUid: 'u', isFiltered: true, time: 1 } }), { code: 'UNSUPPORTED_ACTION' });
  assert.equal(calls, 0);
});

test('essence and emoji operations use stored protocol sequences and reject private messages', async t => {
  const store = new Store(':memory:', 'acidify:1'); t.after(() => store.close()); const calls = [];
  const id = store.saveMessage({ scene: 'group', peer: '20', sender: '2', sequence: '9007199254740993', time: 1, message: [] });
  const backend = { assertReady() {}, invoke: (a, p, c) => executeOperation({ async setGroupEssenceMessage(...args) { calls.push(args); }, async setGroupMessageReaction(...args) { calls.push(args); } }, a, p, c) };
  const actions = new Actions(backend, store);
  for (const action of ['set_essence_msg', 'delete_essence_msg']) assert.equal((await actions.handle({ action, params: { message_id: id } })).status, 'ok');
  assert.equal((await actions.handle({ action: 'set_msg_emoji_like', params: { message_id: id, emoji_id: '128077', emoji_type: 2, set: false } })).status, 'ok');
  assert.deepEqual(calls, [[20n, 9007199254740993n, true], [20n, 9007199254740993n, false], [20n, 9007199254740993n, '128077', 2, false]]);
  store.recalled(id);
  assert.equal((await actions.handle({ action: 'set_essence_msg', params: { message_id: id } })).wording, 'INVALID_MESSAGE');
});

test('notice converters distinguish friend poke direction and preserve raw sequences', () => {
  const h = protocolSubscriptions('1');
  assert.deepEqual(h.onFriendNudge({ userUin: 2n, isSelfSend: true, isSelfReceive: false }).body.user_id, 1);
  assert.equal(h.onFriendNudge({ userUin: 2n, isSelfSend: false, isSelfReceive: true }).body.target_id, 1);
  assert.equal(h.onGroupMessageReaction({ groupUin: 20n, userUin: 2n, messageSeq: 9007199254740993n, faceId: '1', type: 1, isAdd: true }).body.message_seq, '9007199254740993');
  assert.ok(Object.keys(operations).length >= 40);
});
