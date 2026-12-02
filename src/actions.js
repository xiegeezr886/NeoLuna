import { ApiError, boolean, decimal, failed, isObject, messageId, safeNumber } from './util.js';
import { parseMessage, cqString } from './message.js';
import { version } from './version.js';
import { operations, prepareOperation } from './operations.js';

export class Actions {
  constructor(backend, store, { status = () => backend.status(), account = backend.config?.account ?? backend.account } = {}) {
    this.backend = backend; this.store = store; this.status = status;
    this.account = account === undefined ? undefined : String(account);
  }
  async handle(request) {
    const echo = isObject(request) && Object.hasOwn(request, 'echo') ? { echo: request.echo } : {};
    try {
      if (!isObject(request) || typeof request.action !== 'string' || (request.params !== undefined && !isObject(request.params)))
        throw new ApiError(1400, 'Expected action and object params', 'INVALID_REQUEST');
      const data = await this.execute(request.action, request.params ?? {});
      return { status: 'ok', retcode: 0, data, ...echo };
    } catch (error) { return { ...failed(error), ...echo }; }
  }
  async execute(action, p) {
    const b = this.backend;
    // OneBot v11 lets a caller name the account on any action (frameworks such as AstrBot
    // always send it); this gateway hosts exactly one account.
    if (Object.hasOwn(p, 'self_id')) {
      if (this.account === undefined || String(p.self_id) !== this.account)
        throw new ApiError(1400, 'self_id does not name the account hosted here', 'SELF_ID_MISMATCH');
      p = Object.fromEntries(Object.entries(p).filter(([key]) => key !== 'self_id'));
    }
    if (action.endsWith('_async') || action.endsWith('_rate_limited'))
      throw new ApiError(1405, 'Asynchronous and rate-limited variants are not implemented', 'UNSUPPORTED_ACTION');
    if (action === 'get_status') return this.status();
    if (action === 'get_version_info') return { app_name: 'NeoLuna', app_version: version, protocol_version: 'v11' };
    if (action === 'neoluna_get_actions') return { actions: Object.values(operations).map(x => ({ action: x.name, mutates: x.mutates,
      available: !!b.invoke, params: Object.keys(x.spec), core_methods: x.methods })), custom: this.scripts?.names ?? [] };
    if (action === 'neoluna_get_capabilities') return { ...b.capabilities, backend: b.kind, live_verified: false,
      transport: 'reverse-universal-ws', events: b.kind === 'mock' ? ['private', 'group'] : ['private', 'group', 'request', 'notice'],
      custom_actions: this.scripts?.names ?? [],
      unsupported: ['temporary-sessions', 'async-actions', 'rate-limited-actions', 'group-dismissal', 'qzone-albums', 'qzone-friend-feed'] };
    if (this.scripts?.names.includes(action)) return this.mutate(action, () => this.scripts.invoke(action, p));
    if (Object.hasOwn(operations, action)) return this.operation(action, p);
    if (action === 'get_msg') {
      const id = messageId(p.message_id), ref = this.store.getMessage(id);
      const realId = safeNumber(ref.sequence, 'real_id');
      const time = safeNumber(ref.time, 'time');
      if (realId > 2147483647 || time > 2147483647)
        throw new ApiError(1400, 'Stored sequence/time cannot be represented by OneBot int32 fields', 'PRECISION_LOSS');
      return { time, message_type: ref.scene, message_id: id,
        real_id: realId,
        sender: { user_id: safeNumber(ref.sender, 'user_id'), nickname: ref.nickname ?? '' },
        message: ref.message, raw_message: cqString(ref.message),
        ...(ref.scene === 'group' ? { group_id: safeNumber(ref.peer, 'group_id') } : {}),
        neoluna: { source: 'local_snapshot', recalled: !!ref.recalled } };
    }
    const supported = ['get_login_info', 'get_friend_list', 'get_group_list', 'get_group_member_list',
      'send_msg', 'send_private_msg', 'send_group_msg', 'delete_msg'];
    if (!supported.includes(action)) throw new ApiError(1405, `Unsupported action: ${action}`, 'UNSUPPORTED_ACTION');
    b.assertReady();
    switch (action) {
      case 'get_login_info': return b.loginInfo();
      case 'get_friend_list': return b.friends();
      case 'get_group_list': return b.groups();
      case 'get_group_member_list': return b.members(decimal(p.group_id, 'group_id'), boolean(p.no_cache));
      case 'delete_msg': {
        if (!b.capabilities.recall) throw new ApiError(1405, 'Recall is not enabled for this backend', 'UNSUPPORTED_ACTION');
        const id = messageId(p.message_id), ref = this.store.getMessage(id);
        return this.mutate(action, async () => { await b.recall(ref); this.store.recalled(id); return null; });
      }
      default: return this.send(action, p);
    }
  }
  async mutate(action, fn) {
    const id = this.store.startAction(action);
    let completed = false;
    try {
      const result = await fn();
      completed = true;
      this.store.finishAction(id, 'succeeded', result);
      return result;
    } catch (error) {
      const unknown = completed || !(error instanceof ApiError) || error.code === 'OUTCOME_UNKNOWN';
      try { this.store.finishAction(id, unknown ? 'unknown' : 'failed', failed(error)); }
      catch { throw new ApiError(1504, 'Could not record operation outcome; inspect before retrying', 'OUTCOME_UNKNOWN'); }
      if (unknown) throw new ApiError(1504, 'Operation outcome is unknown; inspect before retrying', 'OUTCOME_UNKNOWN');
      throw error;
    }
  }
  requestView(ref) {
    const flag = this.store.saveRequest(ref), saved = this.store.getRequest(flag);
    return { flag, request_type: ref.kind === 'friend' ? 'friend' : 'group', sub_type: ref.kind === 'group_invite' ? 'invite' : 'add',
      user_id: safeNumber(ref.kind === 'group_invited_add' ? ref.targetUserUin : ref.initiatorUin), ...(ref.groupUin ? { group_id: safeNumber(ref.groupUin) } : {}),
      comment: ref.comment, time: ref.time, state: ref.state, handling_state: saved.status };
  }
  async operation(action, input) {
    const p = prepareOperation(action, input), op = operations[action], context = {};
    if (!this.backend.invoke) throw new ApiError(1405, 'Operation is unavailable in this backend', 'UNSUPPORTED_ACTION');
    this.backend.assertReady();
    if (op.reference) {
      context.ref = this.store.getMessage(p.message_id);
      if (context.ref.scene !== op.reference || context.ref.recalled) throw new ApiError(1400, 'Operation requires an available group message', 'INVALID_MESSAGE');
    }
    if (op.requestKind) {
      context.requestData = this.store.getRequest(p.flag);
      const r = context.requestData;
      if ((op.requestKind === 'friend') !== (r.kind === 'friend') || (op.requestKind === 'group' && p.sub_type !== (r.kind === 'group_invite' ? 'invite' : 'add')))
        throw new ApiError(1400, 'Request flag and request type differ', 'REQUEST_TYPE_MISMATCH');
    }
    const run = async () => {
      if (op.requestKind) this.store.claimRequest(p.flag);
      let completed = false;
      try {
        const result = await this.backend.invoke(action, p, context);
        completed = true;
        if (op.requestKind) this.store.finishRequest(p.flag, 'done');
        if (op.requestList) {
          if (Array.isArray(result)) return result.map(r => this.requestView(r));
          return { ...result, requests: result.requests.map(r => this.requestView(r)) };
        }
        if (action === 'get_essence_msg_list') return { ...result, messages: result.messages.map(r => ({ ...r,
          message_id: this.store.findMessage('group', String(r.group_id), r.message_seq, String(r.sender_id)) })) };
        return result;
      } catch (error) {
        if (op.requestKind) {
          try { this.store.finishRequest(p.flag, !completed && error instanceof ApiError && error.code !== 'OUTCOME_UNKNOWN' ? 'pending' : 'unknown'); }
          catch { throw new ApiError(1504, 'Request state could not be saved', 'OUTCOME_UNKNOWN'); }
          if (completed) throw new ApiError(1504, 'Request was accepted but its local state could not be saved', 'OUTCOME_UNKNOWN');
        }
        throw error;
      }
    };
    return op.mutates ? this.mutate(action, run) : run();
  }
  async send(action, p) {
    let scene = action === 'send_private_msg' ? 'private' : action === 'send_group_msg' ? 'group' : p.message_type;
    if (scene === undefined) {
      if (p.group_id !== undefined && p.user_id !== undefined) throw new ApiError(1400, 'Ambiguous message destination', 'INVALID_PARAMETER');
      scene = p.group_id !== undefined ? 'group' : 'private';
    }
    if (!['private', 'group'].includes(scene)) throw new ApiError(1400, 'Invalid message_type', 'INVALID_PARAMETER');
    if (scene === 'private' && p.group_id !== undefined) throw new ApiError(1405, 'Temporary sessions are unsupported', 'UNSUPPORTED_PARAMETER');
    const peer = decimal(scene === 'private' ? p.user_id : p.group_id, 'destination');
    safeNumber(peer, 'destination', 1);
    const message = parseMessage(p.message, boolean(p.auto_escape));
    const references = Object.create(null);
    for (const segment of message) {
      if (!this.backend.capabilities.segments.includes(segment.type)) throw new ApiError(1405, `Backend does not support ${segment.type}`, 'UNSUPPORTED_SEGMENT');
      if (segment.type === 'at' && scene !== 'group') throw new ApiError(1405, 'Mentions require a group', 'UNSUPPORTED_SEGMENT');
      if (segment.type === 'reply') {
        const ref = this.store.getMessage(messageId(segment.data.id));
        if (ref.scene !== scene || ref.peer !== peer || ref.recalled)
          throw new ApiError(1400, 'Reply must reference an available message in this conversation', 'INVALID_REPLY');
        references[segment.data.id] = ref;
      }
    }
    return this.mutate(action, async () => {
      const ref = await this.backend.send(scene, peer, message, references);
      try { return { message_id: this.store.saveMessage(ref) }; }
      catch { throw new ApiError(1504, 'Backend accepted send but message mapping could not be saved; do not retry automatically', 'OUTCOME_UNKNOWN'); }
    });
  }
}
