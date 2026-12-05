import { ApiError, decimal, safeNumber } from '../util.js';
import { senderAttributes } from '../message-sender.js';
import { parseMessage } from '../message.js';
import * as coreApi from '@acidify/core';
import { executeOperation, uncertainEffect } from '../operations.js';
import { MediaFiles } from '../media.js';
import { Qzone } from '../qzone.js';
import { requestData } from '../protocol-events.js';

export function normalizeIncoming(core, message) {
  const scene = message.scene.name === 'FRIEND' ? 'private' : message.scene.name === 'GROUP' ? 'group' : null;
  if (!scene) throw new ApiError(1405, 'Incoming temporary session is unsupported', 'UNSUPPORTED_INCOMING');
  const messageSegments = message.segments.asJsReadonlyArrayView().map(s => {
    if (s instanceof core.BotIncomingSegment.Text) return { type: 'text', data: { text: s.text } };
    if (s instanceof core.BotIncomingSegment.Mention) return { type: 'at', data: { qq: s.uin === null ? 'all' : String(s.uin) } };
    if (s instanceof core.BotIncomingSegment.Face) return { type: 'face', data: { id: String(s.faceId) } };
    if (s instanceof core.BotIncomingSegment.Reply) return { type: 'neoluna_reply', data: { sequence: String(s.sequence), sender: String(s.senderUin), time: safeNumber(s.timestamp) } };
    if (s instanceof core.BotIncomingSegment.Image) return { type: 'image', data: { file: s.fileId, width: s.width, height: s.height } };
    if (s instanceof core.BotIncomingSegment.Record) return { type: 'record', data: { file: s.fileId, duration: s.duration } };
    if (s instanceof core.BotIncomingSegment.Video) return { type: 'video', data: { file: s.fileId, width: s.width, height: s.height, duration: s.duration } };
    if (s instanceof core.BotIncomingSegment.File) return { type: 'file', data: { file: s.fileId, name: s.fileName, size: String(s.fileSize), hash: s.fileHash } };
    if (s instanceof core.BotIncomingSegment.Forward) return { type: 'forward', data: { id: s.resId } };
    if (s instanceof core.BotIncomingSegment.LightApp) return { type: 'json', data: { data: s.jsonPayload } };
    if (s instanceof core.BotIncomingSegment.Markdown) return { type: 'markdown', data: { content: s.content } };
    if (s instanceof core.BotIncomingSegment.MarketFace) return { type: 'mface', data: { url: s.url, summary: s.summary, emoji_id: s.emojiId, package_id: s.emojiPackageId, key: s.key } };
    // Do not emit a partial text message when media/reply conversion is not implemented.
    throw new ApiError(1405, 'Incoming message contains unsupported segments', 'UNSUPPORTED_INCOMING');
  });
  const extra = message.extraInfo;
  return { scene, peer: String(message.peerUin), sender: String(message.senderUin), sequence: String(message.sequence),
    time: safeNumber(message.timestamp, 'time'), nickname: extra?.nick ?? '', message: messageSegments,
    senderAttributes: senderAttributes(scene, extra && { card: extra.groupCard, level: extra.level,
      role: extra.role?.name?.toLowerCase(), title: extra.specialTitle }),
    meta: { clientSequence: String(message.clientSequence), random: message.random, messageUid: String(message.messageUid) } };
}

// Identity queries an OneBot application is most likely to repeat per message.
// Caching them collapses the fan-out before it becomes one OIDB call per event.
const cachedReads = { get_group_info: 'list', get_group_member_info: 'members', get_stranger_info: 'profile' };

export class AcidifyAdapter {
  constructor(bot, account, { uploadRoot = 'data/uploads', media, qzone, cache } = {}) {
    this.bot = bot; this.account = account; this.media = media ?? new MediaFiles(uploadRoot, coreApi);
    this.qzone = qzone ?? new Qzone(bot, account); this.cache = cache;
  }
  cached(key, kind, load, force = false) {
    return this.cache ? this.cache.get(key, kind, load, { force }) : Promise.resolve().then(load);
  }
  invoke(name, p, context = {}) {
    const run = () => executeOperation(this.bot, name, p, { ...context, core: coreApi, media: this.media, qzone: this.qzone, request: requestData });
    const kind = cachedReads[name];
    // no_cache is the caller's explicit "I need it now" and must reach the core.
    if (!kind || !this.cache) return run();
    return this.cached(`${name}|${JSON.stringify(p)}`, kind, run, p.no_cache === true);
  }
  recall(ref) {
    return uncertainEffect(() => ref.scene === 'private' ? this.bot.recallFriendMessage(BigInt(ref.peer), BigInt(ref.sequence)) : this.bot.recallGroupMessage(BigInt(ref.peer), BigInt(ref.sequence)));
  }
  async loginInfo() {
    return this.cached(`login_info|${this.account}`, 'profile', async () => {
      const info = await this.bot.fetchUserInfoByUin(BigInt(this.account));
      return { user_id: safeNumber(this.account), nickname: info.nickname };
    });
  }
  async friends() {
    return this.cached(`friends|${this.account}`, 'list', async () =>
      (await this.bot.getFriends()).map(x => ({ user_id: safeNumber(x.uin), nickname: x.nickname, remark: x.remark })));
  }
  async groups() {
    return this.cached(`groups|${this.account}`, 'list', async () =>
      (await this.bot.getGroups()).map(x => ({ group_id: safeNumber(x.uin), group_name: x.name, member_count: x.memberCount, max_member_count: x.capacity })));
  }
  async members(group, noCache = false) {
    return this.cached(`members|${group}`, 'members', async () => {
      const members = await this.bot.getGroupMembers(BigInt(group), noCache);
      if (!members) throw new ApiError(1404, 'Group not found', 'GROUP_NOT_FOUND');
      return members.map(x => ({ group_id: safeNumber(group), user_id: safeNumber(x.uin), nickname: x.nickname,
        card: x.card, sex: 'unknown', age: 0, area: '', join_time: safeNumber(x.joinedAt), last_sent_time: safeNumber(x.lastSpokeAt),
        level: String(x.level), role: ({ OWNER: 'owner', ADMIN: 'admin', MEMBER: 'member' })[x.role.name] ?? 'member',
        unfriendly: false, title: x.specialTitle, title_expire_time: 0, card_changeable: false }));
    }, noCache === true);
  }
  async send(scene, peer, message, references = {}) {
    // Validate all segments before entering the builder so unsupported content cannot partially send.
    if (!['private', 'group'].includes(scene)) throw new ApiError(1400, 'Invalid message scene', 'INVALID_PARAMETER');
    peer = decimal(peer, 'destination'); safeNumber(peer, 'destination', 1);
    const target = BigInt(peer);
    message = parseMessage(message);
    if (message.some(s => !['text', 'at', 'face', 'reply', 'image', 'record', 'video', 'json'].includes(s.type))) throw new ApiError(1405, 'Unsupported outgoing segment', 'UNSUPPORTED_SEGMENT');
    if (scene !== 'group' && message.some(s => s.type === 'at')) throw new ApiError(1405, 'Mentions require a group', 'UNSUPPORTED_SEGMENT');
    const prepared = [];
    for (const s of message) {
      if (s.type === 'reply') {
        const ref = references[s.data.id];
        if (!ref || ref.scene !== scene || ref.peer !== peer || ref.recalled) throw new ApiError(1400, 'Reply requires a stored conversation reference', 'INVALID_REPLY');
        prepared.push({ ...s, sequence: BigInt(ref.sequence) });
      } else if (s.type === 'image') prepared.push({ ...s, media: await this.media.image(s.data.file) });
      else if (s.type === 'record') {
        const bytes = await this.media.read(s.data.file), header = Buffer.from(bytes).subarray(0, 10).toString('ascii');
        if (!header.startsWith('#!SILK_V3') && !header.startsWith('\x02#!SILK_V3')) throw new ApiError(1400, 'Audio must already be SILK V3', 'INVALID_MEDIA');
        prepared.push({ ...s, bytes });
      } else if (s.type === 'video') {
        const bytes = await this.media.read(s.data.file), thumb = await this.media.image(s.data.thumb);
        if (Buffer.from(bytes).toString('ascii', 4, 8) !== 'ftyp') throw new ApiError(1400, 'Video must be an MP4 file', 'INVALID_MEDIA');
        prepared.push({ ...s, bytes, thumb });
      } else prepared.push(s);
    }
    const build = builder => {
      for (const s of prepared) {
        if (s.type === 'text') builder.text(s.data.text);
        else if (s.type === 'at') builder.mention(s.data.qq === 'all' ? null : BigInt(s.data.qq), s.data.qq === 'all' ? '全体成员' : s.data.qq);
        else if (s.type === 'face') builder.face(Number(s.data.id));
        else if (s.type === 'reply') builder.reply(s.sequence);
        else if (s.type === 'image') builder.image(s.media.bytes, s.media.format, s.media.width, s.media.height);
        else if (s.type === 'record') builder.record(s.bytes, BigInt(s.data.duration));
        else if (s.type === 'video') builder.video(s.bytes, s.data.width, s.data.height, BigInt(s.data.duration), s.thumb.bytes, s.thumb.format);
        else if (s.type === 'json') builder.lightApp(s.data.data);
      }
    };
    try {
      // Once core sending starts, neither its exceptions nor conversion errors
      // prove that nothing was sent. Keep them out of the definite-failure path.
      const result = scene === 'private' ? await this.bot.sendFriendMessage(target, build) : await this.bot.sendGroupMessage(target, build);
      const sequence = result.sequence;
      if (!['number', 'bigint', 'string'].includes(typeof sequence) || !/^(0|[1-9]\d*)$/.test(String(sequence)) ||
          (typeof sequence === 'number' && !Number.isSafeInteger(sequence))) throw new Error('Invalid send sequence');
      return { scene, peer, sender: this.account, sequence: String(sequence), time: safeNumber(result.sendTime), message,
        meta: { source: 'send_response', delivery: 'server_response_only' } };
    } catch {
      throw new ApiError(1504, 'Send outcome is unknown; do not retry automatically', 'OUTCOME_UNKNOWN');
    }
  }
}
