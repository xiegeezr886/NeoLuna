import { ApiError, boolean, decimal, isObject, messageId, safeNumber } from './util.js';

const invalid = name => new ApiError(1400, `Invalid parameter: ${name}`, 'INVALID_PARAMETER');
export const string = (max = 4096, empty = false) => (v, name) => {
  if (typeof v !== 'string' || (!empty && !v.length) || v.length > max || v.includes('\0')) throw invalid(name);
  return v;
};
const id = (v, name) => { const value = decimal(v, name); safeNumber(value, name, 1); return value; };
const integer = (max = 2147483647, min = 0) => (v, name) => { const n = safeNumber(v, name, min); if (n > max) throw invalid(name); return n; };
const optional = parse => ({ parse, optional: true });
const defaulted = (parse, value) => ({ parse, value });
const bool = (v, name) => { if (v === undefined) throw invalid(name); return boolean(v); };
const flag = string(128), str = string(), file = string(65536);
const group = { group_id: id }, member = { ...group, user_id: id };
const list = x => Array.isArray(x) ? x : x.asJsReadonlyArrayView();
const n = safeNumber, big = BigInt;
const noResult = async task => { await task; return null; };
const groupInfo = x => {
  if (!x) throw new ApiError(1404, 'Group not found', 'GROUP_NOT_FOUND');
  return { group_id: n(x.uin), group_name: x.name, member_count: x.memberCount, max_member_count: x.capacity };
};
const memberInfo = (g, x) => {
  if (!x) throw new ApiError(1404, 'Group member not found', 'MEMBER_NOT_FOUND');
  return { group_id: n(g), user_id: n(x.uin), nickname: x.nickname, card: x.card, sex: 'unknown', age: 0, area: '',
    join_time: n(x.joinedAt), last_sent_time: n(x.lastSpokeAt), level: String(x.level),
    role: ({ OWNER: 'owner', ADMIN: 'admin', MEMBER: 'member' })[x.role.name] ?? 'member',
    unfriendly: false, title: x.specialTitle, title_expire_time: 0, card_changeable: false };
};
const registry = Object.create(null);
function add(name, spec, methods, run, options = {}) {
  registry[name] = { name, spec, methods: methods.split(' '), run, mutates: false, ...options };
}
function write(name, spec, method, args, options = {}) {
  add(name, spec, method, (b, p, c) => noResult(b[method](...args(p, c))), { mutates: true, ...options });
}
add('get_group_info', { ...group, no_cache: defaulted(bool, false) }, 'getGroup', async (b, p) => groupInfo(await b.getGroup(big(p.group_id), p.no_cache)));
add('get_group_member_info', { ...member, no_cache: defaulted(bool, false) }, 'getGroupMember', async (b, p) => memberInfo(p.group_id, await b.getGroupMember(big(p.group_id), big(p.user_id), p.no_cache)));
add('get_stranger_info', { user_id: id, no_cache: defaulted(bool, false) }, 'fetchUserInfoByUin', async (b, p) => {
  const x = await b.fetchUserInfoByUin(big(p.user_id));
  return { user_id: n(p.user_id), nickname: x.nickname, sex: ({ MALE: 'male', FEMALE: 'female' })[x.gender?.name] ?? 'unknown', age: x.age };
});
write('set_group_name', { ...group, group_name: string(100) }, 'setGroupName', p => [big(p.group_id), p.group_name]);
write('set_group_card', { ...member, card: defaulted(string(100, true), '') }, 'setGroupMemberCard', p => [big(p.group_id), big(p.user_id), p.card]);
write('set_group_admin', { ...member, enable: defaulted(bool, true) }, 'setGroupMemberAdmin', p => [big(p.group_id), big(p.user_id), p.enable]);
write('set_group_ban', { ...member, duration: defaulted(integer(2592000), 1800) }, 'setGroupMemberMute', p => [big(p.group_id), big(p.user_id), p.duration]);
write('set_group_whole_ban', { ...group, enable: defaulted(bool, true) }, 'setGroupWholeMute', p => [big(p.group_id), p.enable]);
write('set_group_kick', { ...member, reject_add_request: defaulted(bool, false), reason: defaulted(string(500, true), '') }, 'kickGroupMember', p => [big(p.group_id), big(p.user_id), p.reject_add_request, p.reason]);
write('set_group_special_title', { ...member, special_title: defaulted(string(100, true), ''), duration: defaulted((v, name) => {
  if (v !== -1 && v !== '-1') throw new ApiError(1405, 'Timed titles are unsupported by this core', 'UNSUPPORTED_PARAMETER'); return -1;
}, -1) }, 'setGroupMemberSpecialTitle', p => [big(p.group_id), big(p.user_id), p.special_title]);
write('set_group_leave', { ...group, is_dismiss: defaulted((v, name) => {
  if (bool(v, name)) throw new ApiError(1405, 'Group dismissal is not exposed by this core', 'UNSUPPORTED_PARAMETER'); return false;
}, false) }, 'quitGroup', p => [big(p.group_id)]);
write('delete_friend', { user_id: id, block: defaulted(bool, false) }, 'deleteFriend', p => [big(p.user_id), p.block]);
write('send_like', { user_id: id, times: defaulted(integer(10, 1), 1) }, 'sendProfileLike', p => [big(p.user_id), p.times]);
write('group_poke', member, 'sendGroupNudge', p => [big(p.group_id), big(p.user_id)]);
write('friend_poke', { user_id: id }, 'sendFriendNudge', p => [big(p.user_id), false]);
add('_get_group_notice', group, 'getGroupAnnouncements', async (b, p) => (await b.getGroupAnnouncements(big(p.group_id))).map(x => ({
  notice_id: x.announcementId, sender_id: n(x.senderId), publish_time: n(x.time),
  message: { text: x.content, images: x.imageUrl ? [{ url: x.imageUrl }] : [] },
  confirm_required: x.confirmRequired, is_pinned: x.isPinned
})));
add('_send_group_notice', { ...group, content: string(10000), image: optional(file), show_edit_card: defaulted(bool, false),
  show_tip_window: defaulted(bool, false), confirm_required: defaulted(bool, false), is_pinned: defaulted(bool, false) }, 'sendGroupAnnouncement', async (b, p, c) => {
  const image = p.image ? await c.media.image(p.image) : null;
  return c.effect(async () => ({ notice_id: str(await b.sendGroupAnnouncement(big(p.group_id), p.content,
    image?.bytes ?? null, image?.format ?? null, p.show_edit_card, p.show_tip_window, p.confirm_required, p.is_pinned), 'notice_id') }));
}, { mutates: true, preparesMedia: true });
write('_del_group_notice', { ...group, notice_id: str }, 'deleteGroupAnnouncement', p => [big(p.group_id), p.notice_id]);
for (const [name, value] of [['set_essence_msg', true], ['delete_essence_msg', false]])
  write(name, { message_id: messageId }, 'setGroupEssenceMessage', (p, c) => [big(c.ref.peer), big(c.ref.sequence), value], { reference: 'group' });
write('set_msg_emoji_like', { message_id: messageId, emoji_id: string(64), emoji_type: defaulted(integer(2, 1), 1), set: defaulted(bool, true) },
  'setGroupMessageReaction', (p, c) => [big(c.ref.peer), big(c.ref.sequence), p.emoji_id, p.emoji_type, p.set], { reference: 'group' });
add('get_essence_msg_list', { ...group, page: defaulted(integer(100000), 0), page_size: defaulted(integer(100, 1), 20) }, 'getGroupEssenceMessages', async (b, p, c) => {
  const r = await b.getGroupEssenceMessages(big(p.group_id), p.page, p.page_size);
  return { is_end: r.isEnd, messages: list(r.messages).map(x => ({ group_id: n(x.groupUin), message_seq: String(x.messageSeq),
    sender_id: n(x.senderUin), sender_nick: x.senderName, sender_time: n(x.messageTime),
    operator_id: n(x.operatorUin), operator_nick: x.operatorName, operator_time: n(x.operationTime),
    content: list(x.segments).map(s => {
      if (s instanceof c.core.BotEssenceSegment.Text) return { type: 'text', data: { text: s.text } };
      if (s instanceof c.core.BotEssenceSegment.Face) return { type: 'face', data: { id: String(s.faceId) } };
      if (s instanceof c.core.BotEssenceSegment.Image) return { type: 'image', data: { url: s.imageUrl } };
      return { type: 'neoluna_video_preview', data: { thumbnail: s.thumbnailUrl } };
    }) })) };
});
const root = defaulted(string(1024), '/');
function fileList(r) {
  return { files: list(r.files).map(x => ({ file_id: x.fileId, file_name: x.fileName, folder_id: x.parentFolderId,
    file_size: String(x.fileSize), upload_time: n(x.uploadedTime), expire_time: n(x.expireTime), modify_time: n(x.modifiedTime),
    download_times: x.downloadedTimes, uploader: n(x.uploaderUin) })),
  folders: list(r.folders).map(x => ({ folder_id: x.folderId, parent_id: x.parentFolderId, folder_name: x.folderName,
    create_time: n(x.createTime), creator: n(x.creatorUin), total_file_count: x.totalFileCount })) };
}
add('get_group_root_files', { ...group, start_index: defaulted(integer(), 0) }, 'getGroupFileList', async (b, p) => fileList(await b.getGroupFileList(big(p.group_id), '/', p.start_index)));
add('get_group_files_by_folder', { ...group, folder_id: str, start_index: defaulted(integer(), 0) }, 'getGroupFileList', async (b, p) => fileList(await b.getGroupFileList(big(p.group_id), p.folder_id, p.start_index)));
add('get_group_file_url', { ...group, file_id: str }, 'getGroupFileDownloadUrl', async (b, p) => ({ url: await b.getGroupFileDownloadUrl(big(p.group_id), p.file_id) }));
add('get_private_file_url', { user_id: id, file_id: str, file_hash: str, is_self_send: defaulted(bool, false) }, 'getPrivateFileDownloadUrl', async (b, p) => ({ url: await b.getPrivateFileDownloadUrl(big(p.user_id), p.file_id, p.file_hash, p.is_self_send) }));
for (const scene of ['group', 'private']) {
  const dest = scene === 'group' ? 'group_id' : 'user_id', method = scene === 'group' ? 'uploadGroupFile' : 'uploadPrivateFile';
  add(`upload_${scene}_file`, { [dest]: id, file, name: string(255), ...(scene === 'group' ? { folder: root } : {}) }, method, async (b, p, c) => {
    const bytes = await c.media.read(p.file);
    return c.effect(async () => ({ file_id: str(await b[method](big(p[dest]), p.name, bytes, ...(scene === 'group' ? [p.folder] : [])), 'file_id') }));
  }, { mutates: true, preparesMedia: true });
}
write('delete_group_file', { ...group, file_id: str }, 'deleteGroupFile', p => [big(p.group_id), p.file_id]);
write('rename_group_file', { ...group, file_id: str, folder_id: root, new_name: string(255) }, 'renameGroupFile', p => [big(p.group_id), p.file_id, p.folder_id, p.new_name]);
write('move_group_file', { ...group, file_id: str, parent_directory: root, target_directory: str }, 'moveGroupFile', p => [big(p.group_id), p.file_id, p.parent_directory, p.target_directory]);
write('set_group_file_permanent', { ...group, file_id: str }, 'persistGroupFile', p => [big(p.group_id), p.file_id]);
add('create_group_file_folder', { ...group, name: string(255) }, 'createGroupFolder', async (b, p) => ({ folder_id: str(await b.createGroupFolder(big(p.group_id), p.name), 'folder_id') }), { mutates: true });
write('rename_group_file_folder', { ...group, folder_id: str, new_name: string(255) }, 'renameGroupFolder', p => [big(p.group_id), p.folder_id, p.new_name]);
write('delete_group_folder', { ...group, folder_id: str }, 'deleteGroupFolder', p => [big(p.group_id), p.folder_id]);
add('get_friend_requests', { is_filtered: defaulted(bool, false), limit: defaulted(integer(100, 1), 20) }, 'getFriendRequests', async (b, p, c) =>
  (await b.getFriendRequests(p.is_filtered, p.limit)).map(x => c.request('friend', x)), { requestList: true });
add('get_group_requests', { start_sequence: optional((v, name) => decimal(v, name)), is_filtered: defaulted(bool, false), count: defaulted(integer(100, 1), 20) }, 'getGroupNotifications', async (b, p, c) => {
  const r = await b.getGroupNotifications(p.start_sequence ? big(p.start_sequence) : null, p.is_filtered, p.count);
  return { next_sequence: r.nextSequence === null ? null : String(r.nextSequence), requests: r.notifications.flatMap(x => {
    if (x instanceof c.core.BotGroupNotification.JoinRequest) return [c.request('group_add', x)];
    if (x instanceof c.core.BotGroupNotification.InvitedJoinRequest) return [c.request('group_invited_add', x)];
    return [];
  }) };
}, { requestList: true });
add('set_friend_add_request', { flag, approve: defaulted(bool, true), remark: defaulted((v, name) => {
  if (v !== '') throw new ApiError(1405, 'Friend remarks are not exposed by this core', 'UNSUPPORTED_PARAMETER'); return '';
}, '') }, 'getFriendRequests setFriendRequest', async (b, p, c) => {
  const ref = c.requestData;
  if (ref.isFiltered && !p.approve) throw new ApiError(1405, 'The pinned core cannot reject filtered friend requests', 'UNSUPPORTED_ACTION');
  const pending = (await b.getFriendRequests(!!ref.isFiltered, 100)).filter(x => x.initiatorUid === ref.initiatorUid && x.state.name === 'PENDING');
  // This core approves friends by UID, not request sequence. Recheck the request
  // generation before calling it so an old flag cannot approve a replacement.
  if (!ref.time || pending.length !== 1 || String(pending[0].time) !== String(ref.time))
    throw new ApiError(1409, 'Friend request has changed; refresh the request list', 'REQUEST_STALE');
  return c.effect(() => noResult(b.setFriendRequest(ref.initiatorUid, p.approve, !!ref.isFiltered)));
}, { mutates: true, preparesMedia: true, requestKind: 'friend' });
add('set_group_add_request', { flag, sub_type: (v, name) => { if (!['add', 'invite'].includes(v)) throw invalid(name); return v; },
  approve: defaulted(bool, true), reason: defaulted(string(500, true), '') }, 'setGroupRequest setGroupInvitation', async (b, p, c) => {
  const r = c.requestData;
  if (r.kind === 'group_invite') return noResult(b.setGroupInvitation(big(r.groupUin), big(r.sequence), p.approve));
  return noResult(b.setGroupRequest(big(r.groupUin), big(r.sequence), r.kind === 'group_invited_add' ? 22 : 1, p.approve, !!r.isFiltered, p.reason));
}, { mutates: true, requestKind: 'group' });
add('get_image', { file: str }, 'getDownloadUrl', async (b, p, c) => c.media.downloadImage(await b.getDownloadUrl(p.file)));
add('get_media_url', { file: str }, 'getDownloadUrl', async (b, p) => ({ url: await b.getDownloadUrl(p.file) }));

// Qzone is a separate HTTP adapter using this worker's independently acquired keys.
const target = optional(id), tid = string(256);
for (const [name, spec, mutates] of [
  ['get_qzone_msg_list', { target_uin: target, pos: defaulted(integer(), 0), num: defaulted(integer(100, 1), 20) }, false],
  ['send_qzone_msg', { content: string(10000), ugc_right: defaulted((v, name) => { const x = n(v); if (![1, 4, 64].includes(x)) throw invalid(name); return x; }, 64) }, true],
  ['delete_qzone_msg', { tid }, true],
  ['comment_qzone', { tid, target_uin: target, content: string(2000) }, true],
  ['like_qzone', { tid, target_uin: target, abstime: integer() }, true]
]) add(name, spec, 'getPSKey getSKey', (b, p, c) => c.qzone.invoke(name, p), { mutates, preparesMedia: true, category: 'qzone' });

export const operations = Object.freeze(registry);
export function prepareOperation(name, input) {
  const op = operations[name];
  if (!op) throw new ApiError(1405, 'Unsupported action', 'UNSUPPORTED_ACTION');
  if (!isObject(input) || Object.keys(input).some(k => !Object.hasOwn(op.spec, k))) throw new ApiError(1405, 'Unknown operation parameter', 'UNSUPPORTED_PARAMETER');
  const p = {};
  for (const [key, entry] of Object.entries(op.spec)) {
    const f = typeof entry === 'function' ? { parse: entry } : entry;
    if (input[key] === undefined && f.optional) continue;
    p[key] = f.parse(input[key] === undefined ? f.value : input[key], key);
  }
  return p;
}
export async function uncertainEffect(fn) {
  try { return await fn(); }
  catch { throw new ApiError(1504, 'Operation outcome is unknown; do not retry automatically', 'OUTCOME_UNKNOWN'); }
}
export async function executeOperation(bot, name, input, context) {
  const p = prepareOperation(name, input), op = operations[name];
  if (op.methods.some(method => typeof bot[method] !== 'function')) throw new ApiError(1405, 'Core operation is unavailable', 'UNSUPPORTED_ACTION');
  const run = () => op.run(bot, p, { ...context, effect: uncertainEffect });
  return op.mutates && !op.preparesMedia ? uncertainEffect(run) : run();
}
