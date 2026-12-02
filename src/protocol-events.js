import { now, safeNumber as n } from './util.js';

export function requestData(kind, x) {
  return { kind, initiatorUin: String(x.initiatorUin), initiatorUid: x.initiatorUid,
    ...(kind !== 'friend' ? { groupUin: String(x.groupUin), sequence: String(x.notificationSeq ?? x.invitationSeq) } : {}),
    ...(x.targetUserUin !== undefined ? { targetUserUin: String(x.targetUserUin) } : {}),
    isFiltered: !!x.isFiltered, comment: x.comment ?? '', time: x.time === undefined ? 0 : n(x.time),
    state: x.state?.name ?? 'PENDING' };
}
const user = x => n(x), nullableUser = x => x == null ? 0 : user(x);
export function protocolSubscriptions(account) {
  const notice = (type, fields) => ({ type: 'notice', body: { time: now(), post_type: 'notice', notice_type: type, ...fields } });
  return {
    onFriendRequest: x => ({ type: 'request', request: requestData('friend', x) }),
    onGroupJoinRequest: x => ({ type: 'request', request: requestData('group_add', x) }),
    onGroupInvitation: x => ({ type: 'request', request: requestData('group_invite', x) }),
    onGroupInvitedJoinRequest: x => ({ type: 'request', request: requestData('group_invited_add', x) }),
    onGroupAdminChange: x => notice('group_admin', { group_id: user(x.groupUin), user_id: user(x.userUin), sub_type: x.isSet ? 'set' : 'unset' }),
    onGroupMemberIncrease: x => notice('group_increase', { group_id: user(x.groupUin), user_id: user(x.userUin),
      operator_id: nullableUser(x.operatorUin), sub_type: x.invitorUin == null ? 'approve' : 'invite' }),
    onGroupMemberDecrease: x => notice('group_decrease', { group_id: user(x.groupUin), user_id: user(x.userUin),
      operator_id: nullableUser(x.operatorUin), sub_type: x.operatorUin == null ? 'leave' : String(x.userUin) === account ? 'kick_me' : 'kick' }),
    onGroupMute: x => notice('group_ban', { group_id: user(x.groupUin), user_id: user(x.userUin), operator_id: user(x.operatorUin), duration: x.duration, sub_type: x.duration ? 'ban' : 'lift_ban' }),
    onGroupWholeMute: x => notice('group_ban', { group_id: user(x.groupUin), user_id: 0, operator_id: user(x.operatorUin), duration: x.isMute ? -1 : 0, sub_type: x.isMute ? 'ban' : 'lift_ban' }),
    onGroupNameChange: x => notice('neoluna_group_name', { group_id: user(x.groupUin), operator_id: user(x.operatorUin), name: x.newGroupName }),
    onGroupNudge: x => notice('notify', { sub_type: 'poke', group_id: user(x.groupUin), user_id: user(x.senderUin), target_id: user(x.receiverUin) }),
    onFriendNudge: x => notice('notify', { sub_type: 'poke', user_id: x.isSelfSend ? user(account) : user(x.userUin), target_id: x.isSelfReceive ? user(account) : user(x.userUin) }),
    onGroupFileUpload: x => notice('group_upload', { group_id: user(x.groupUin), user_id: user(x.userUin), file: { id: x.fileId, name: x.fileName, size: String(x.fileSize) } }),
    onGroupMessageReaction: x => notice('neoluna_reaction', { group_id: user(x.groupUin), user_id: user(x.userUin), message_seq: String(x.messageSeq), emoji_id: x.faceId, emoji_type: x.type, is_add: x.isAdd }),
    onGroupEssenceMessageChange: x => notice('neoluna_essence', { group_id: user(x.groupUin), operator_id: user(x.operatorUin), message_seq: String(x.messageSeq), is_set: x.isSet }),
    onMessageRecall: x => ({ type: 'recall', scene: x.scene.name === 'GROUP' ? 'group' : 'private', peer: String(x.peerUin),
      sequence: String(x.messageSeq), sender: String(x.senderUin), operator: String(x.operatorUin) })
  };
}
