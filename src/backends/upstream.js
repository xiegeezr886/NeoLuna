import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { ApiError, isObject, now, safeNumber } from '../util.js';
import { parseMessage } from '../message.js';
import { operations } from '../operations.js';

// NeoLuna owns no QQ session in this backend. It connects out to an upstream
// OneBot v11 implementation that does own one — a client-attached deployment
// such as NapCat or LLOneBot, whose login, device identity, signature material
// and transport all come from the official QQ client it runs in. NeoLuna keeps
// only the gateway, storage, policy and diagnostic layers on top.
//
// This is a proxy, not a protocol implementation: it cannot make a session
// trustworthy, it can only stop being the component that holds one.
const segments = ['text', 'at', 'face', 'reply', 'image', 'record', 'video', 'json'];
const unknown = message => new ApiError(1504, message, 'OUTCOME_UNKNOWN');
const DOWN = 'Upstream OneBot connection is down';
const requestAliases = { get_friend_requests: 'get_friend_request_list', get_group_requests: 'get_group_request_list' };
const lookedUnsupported = error => error?.code === 'UPSTREAM_ACTION_FAILED' &&
  /unsupported|not support|不支持|未知|unknown action/i.test(String(error.message));

const toUpstreamId = sequence => { const value = Number(sequence); return Number.isSafeInteger(value) && value > 0 ? value : String(sequence); };
const groupOf = event => event.group_id ?? event.group?.group_id;
const peerOf = event => groupOf(event) ?? event.user_id ?? event.user?.user_id;

function toSegments(message) {
  if (Array.isArray(message)) return message.map(segment => isObject(segment) ? { type: String(segment.type), data: isObject(segment.data) ? segment.data : {} } : { type: 'text', data: { text: '' } });
  if (typeof message === 'string') {
    try { return parseMessage(message); }
    catch { return [{ type: 'text', data: { text: message } }]; }
  }
  return [];
}

function requestRef(kind, event) {
  const initiator = String(event.user_id ?? event.initiator_id ?? 0);
  return { kind, initiatorUin: initiator, initiatorUid: initiator,
    ...(kind === 'friend' ? {} : { groupUin: String(groupOf(event) ?? 0), sequence: String(event.flag ?? event.request_id ?? '') }),
    ...(event.target_user_id === undefined ? {} : { targetUserUin: String(event.target_user_id) }),
    comment: typeof event.comment === 'string' ? event.comment : '',
    time: Number.isSafeInteger(event.time) ? event.time : now(), state: 'PENDING',
    upstreamFlag: String(event.flag ?? event.request_id ?? '') };
}

export class UpstreamBackend extends EventEmitter {
  constructor(config, { WebSocketImpl = WebSocket } = {}) {
    super();
    this.config = config; this.kind = 'upstream'; this.state = 'stopped';
    this.settings = config.upstream; this.WebSocketImpl = WebSocketImpl;
    this.capabilities = { segments, recall: true, simulated: false, qzone: 'upstream_dependent',
      live_verified: false, session_owner: 'upstream_and_official_client' };
    this.pending = new Map(); this.nextId = 1; this.attempts = 0;
    this.sent = 0; this.received = 0; this.failures = 0; this.lastFailure = null;
  }
  get account() { return this.config.account; }
  status() {
    return { online: this.state === 'online', good: this.state === 'online',
      neoluna: { backend: this.kind, simulated: false, state: this.state,
        online_basis: 'upstream_onebot_websocket',
        websocket_connected: this.ws?.readyState === WebSocket.OPEN,
        upstream_host: (() => { try { return new URL(this.settings.url).host; } catch { return null; } })(),
        session_owner: this.capabilities.session_owner,
        requests_sent: this.sent, events_received: this.received, connection_attempts: this.failures,
        last_failure: this.lastFailure, live_verified: false } };
  }
  assertReady() {
    if (this.state !== 'online' || this.ws?.readyState !== WebSocket.OPEN || this.stopping)
      throw new ApiError(1503, DOWN, 'UPSTREAM_OFFLINE');
  }
  note(code) { this.lastFailure = code; this.failures++; this.emit('diagnostic', { code }); }

  start() {
    if (this.started) return Promise.reject(new Error('Upstream backend instances may only be started once'));
    this.started = true; this.state = 'starting';
    return new Promise((resolve, reject) => {
      this.startPromise = { resolve, reject };
      this.connect();
      // A refused first connection is a configuration problem, not a transient
      // outage: fail the start instead of retrying behind the operator's back.
      this.connectTimer = setTimeout(() => this.failStartup(new Error(
        `Upstream OneBot did not accept a WebSocket connection within ${this.settings.connectTimeoutMs} ms`)), this.settings.connectTimeoutMs);
    });
  }
  settleStartup() {
    clearTimeout(this.connectTimer);
    const pending = this.startPromise; this.startPromise = undefined;
    pending?.resolve();
  }
  failStartup(error) {
    clearTimeout(this.connectTimer);
    const pending = this.startPromise; this.startPromise = undefined;
    clearTimeout(this.reconnectTimer);
    if (!pending) return;
    this.stopping = true; this.state = 'stopped';
    pending.reject(error);
  }
  connect() {
    if (this.stopping) return;
    let ws;
    try {
      ws = this.ws = new this.WebSocketImpl(this.settings.url, {
        headers: this.settings.token ? { Authorization: `Bearer ${this.settings.token}` } : {},
        followRedirects: false, handshakeTimeout: 10000, maxPayload: 8388608, perMessageDeflate: false
      });
    } catch (error) { this.note('UPSTREAM_CONNECT_FAILED'); this.schedule(); return; }
    // ws reports transport failures through 'error'; an unhandled one would end the process.
    ws.on('error', () => this.note('UPSTREAM_WS_ERROR'));
    ws.on('open', () => this.opened(ws));
    ws.on('message', (raw, binary) => { if (this.ws === ws) this.inbound(raw, binary); });
    ws.on('close', () => this.closed(ws));
  }
  opened(ws) {
    if (this.stopping || this.ws !== ws) { ws.terminate(); return; }
    this.attempts = 0;
    if (this.state !== 'online') { this.state = 'online'; this.emit('state', 'online'); }
    this.settleStartup();
    this.emit('connected');
  }
  closed(ws) {
    if (this.ws !== ws) return;
    this.ws = undefined;
    this.rejectPending('UPSTREAM_OFFLINE');
    if (this.stopping) { this.state = 'stopped'; return; }
    if (this.startPromise) return this.failStartup(new Error('Upstream OneBot closed the connection before it was ready'));
    if (this.state === 'online') { this.state = 'offline'; this.emit('state', 'offline'); }
    this.schedule();
  }
  schedule() {
    if (this.stopping) return;
    clearTimeout(this.reconnectTimer);
    // Exponential backoff, capped: an upstream that is down must not be hammered.
    const wait = Math.min(this.settings.reconnectMs * 2 ** this.attempts, 60000);
    this.attempts++;
    this.reconnectTimer = setTimeout(() => this.connect(), wait);
  }
  rejectPending(code) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(p.mutates ? unknown('Upstream connection dropped mid-request; the request may still have been applied')
        : new ApiError(1503, DOWN, code));
    }
    this.pending.clear();
  }
  call(action, params, mutates = false) {
    this.assertReady();
    const echo = `neoluna-${this.account}-${this.nextId++}`;
    let payload;
    try { payload = JSON.stringify({ action, params, echo }); }
    catch { throw new ApiError(1400, 'Parameters are not serialisable', 'INVALID_PARAMETER'); }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(echo); if (!pending) return;
        this.pending.delete(echo);
        pending.reject(pending.mutates
          ? unknown('Upstream did not answer in time; the request may still have been applied')
          : new ApiError(1504, 'Upstream did not answer in time', 'UPSTREAM_TIMEOUT'));
      }, this.settings.requestTimeoutMs);
      this.pending.set(echo, { resolve, reject, timer, mutates });
      this.sent++;
      const fail = () => {
        const pending = this.pending.get(echo); if (!pending) return;
        this.pending.delete(echo); clearTimeout(pending.timer);
        pending.reject(mutates ? unknown('Upstream write failed; the request may still have been applied')
          : new ApiError(1503, DOWN, 'UPSTREAM_OFFLINE'));
      };
      try { this.ws.send(payload, error => { if (error) fail(); }); } catch { fail(); }
    });
  }
  async callAction(name, params, mutates) {
    try { return await this.call(name, params, mutates); }
    catch (error) {
      const alias = requestAliases[name];
      // Only an idempotent read may be retried under an alias. A mutation with an
      // ambiguous outcome is never replayed against a second action name.
      if (alias && !mutates && lookedUnsupported(error)) return this.call(alias, params, false);
      throw error;
    }
  }
  inbound(raw, binary) {
    if (binary) return this.note('UPSTREAM_BINARY_FRAME');
    let event;
    try { event = JSON.parse(raw.toString()); }
    catch { return this.note('UPSTREAM_INVALID_JSON'); }
    if (!isObject(event)) return this.note('UPSTREAM_INVALID_EVENT');
    this.received++;
    if (Object.hasOwn(event, 'echo') && this.pending.has(String(event.echo))) return this.settle(event);
    this.dispatch(event);
  }
  settle(response) {
    const echo = String(response.echo), pending = this.pending.get(echo);
    if (!pending) return;
    this.pending.delete(echo); clearTimeout(pending.timer);
    if (response.status === 'ok' || response.retcode === 0) return pending.resolve(response.data ?? null);
    const retcode = Number.isSafeInteger(response.retcode) ? response.retcode : 1504;
    pending.reject(new ApiError(retcode, typeof response.message === 'string' && response.message ? response.message : 'Upstream rejected the action', 'UPSTREAM_ACTION_FAILED'));
  }
  dispatch(event) {
    const type = event.post_type;
    if (type === 'meta_event') return;
    try {
      if (type === 'message' || type === 'message_sent') return this.emit('message', this.messageRef(event));
      if (type === 'request') return this.emit('event', { type: 'request', request: this.requestEvent(event) });
      if (type === 'notice') {
        if (event.notice_type === 'group_recall' || event.notice_type === 'friend_recall') {
          return this.emit('event', { type: 'recall', scene: event.notice_type === 'group_recall' ? 'group' : 'private',
            peer: String(peerOf(event)), sequence: String(event.message_id ?? ''), sender: String(event.user_id ?? ''),
            operator: String(event.operator_id ?? event.user_id ?? '') });
        }
        return this.emit('event', { type: 'other', body: event });
      }
    } catch { return this.note('UPSTREAM_EVENT_UNMAPPED'); }
    this.note('UPSTREAM_UNKNOWN_EVENT');
  }
  messageRef(event) {
    const scene = event.message_type === 'group' ? 'group' : 'private';
    const peer = peerOf(event);
    if (peer === undefined) throw new Error('Message event has no peer');
    return { scene, peer: String(peer), sender: String(event.user_id ?? event.sender?.user_id ?? ''),
      sequence: String(event.message_id ?? ''), time: Number.isSafeInteger(event.time) ? event.time : now(),
      message: toSegments(event.message ?? event.raw_message ?? ''), nickname: event.sender?.card || event.sender?.nickname || '',
      meta: { upstream: 'onebot11', message_id: String(event.message_id ?? '') } };
  }
  requestEvent(event) {
    if (event.request_type === 'friend') return requestRef('friend', event);
    if (event.sub_type === 'invite') return requestRef('group_invite', event);
    return requestRef('group_add', event);
  }

  async loginInfo() {
    const data = await this.call('get_login_info', {}, false);
    return { user_id: safeNumber(data?.user_id), nickname: data?.nickname ?? '' };
  }
  async friends() {
    const data = await this.call('get_friend_list', {}, false);
    return (Array.isArray(data) ? data : []).map(x => ({ user_id: safeNumber(x.user_id), nickname: x.nickname ?? '', remark: x.remark ?? '' }));
  }
  async groups() {
    const data = await this.call('get_group_list', {}, false);
    return (Array.isArray(data) ? data : []).map(x => ({ group_id: safeNumber(x.group_id), group_name: x.group_name ?? '',
      member_count: Number(x.member_count ?? 0), max_member_count: Number(x.max_member_count ?? 0) }));
  }
  async members(group, noCache = false) {
    const groupId = safeNumber(group);
    const data = await this.call('get_group_member_list', { group_id: groupId, no_cache: !!noCache }, false);
    return (Array.isArray(data) ? data : []).map(x => ({ group_id: groupId, user_id: safeNumber(x.user_id),
      nickname: x.nickname ?? '', card: x.card ?? '', sex: x.sex ?? 'unknown', age: Number(x.age ?? 0), area: x.area ?? '',
      join_time: Number(x.join_time ?? 0), last_sent_time: Number(x.last_sent_time ?? 0), level: String(x.level ?? '0'),
      role: ['owner', 'admin', 'member'].includes(x.role) ? x.role : 'member', unfriendly: false,
      title: x.title ?? '', title_expire_time: Number(x.title_expire_time ?? 0), card_changeable: false }));
  }
  async send(scene, peer, message, references = {}) {
    const target = safeNumber(peer, 'destination', 1);
    if (!['private', 'group'].includes(scene)) throw new ApiError(1400, 'Invalid message scene', 'INVALID_PARAMETER');
    const prepared = message.map(segment => {
      if (segment.type !== 'reply') return segment;
      const ref = references[segment.data.id];
      if (!ref || ref.scene !== scene || String(ref.peer) !== String(peer) || ref.recalled)
        throw new ApiError(1400, 'Reply requires a stored conversation reference', 'INVALID_REPLY');
      return { type: 'reply', data: { id: String(ref.sequence) } };
    });
    const params = scene === 'group' ? { group_id: target, message: prepared } : { user_id: target, message: prepared };
    const data = await this.call(scene === 'group' ? 'send_group_msg' : 'send_private_msg', params, true);
    const id = data?.message_id;
    // An accepted send without a usable id is still an unknown outcome: the
    // message may already be out, so nothing is retried automatically.
    if (id === undefined || !/^\d+$/.test(String(id))) throw unknown('Upstream accepted the send without a usable message id; do not retry automatically');
    return { scene, peer: String(peer), sender: this.account, sequence: String(id), time: now(), message,
      meta: { upstream: 'onebot11', message_id: String(id), delivery: 'upstream_response_only' } };
  }
  async recall(ref) {
    await this.call('delete_msg', { message_id: toUpstreamId(ref.sequence) }, true);
  }
  async invoke(name, p, context = {}) {
    const op = operations[name];
    const params = { ...p };
    if (context.ref && Object.hasOwn(params, 'message_id')) params.message_id = toUpstreamId(context.ref.sequence);
    if (context.requestData?.upstreamFlag && Object.hasOwn(params, 'flag')) params.flag = context.requestData.upstreamFlag;
    const data = await this.callAction(name, params, op?.mutates === true);
    if (name === 'get_friend_requests') return (Array.isArray(data) ? data : []).map(x => requestRef('friend', x));
    if (name === 'get_group_requests') {
      const rows = Array.isArray(data) ? data : Array.isArray(data?.requests) ? data.requests : [];
      return { ...(isObject(data) && data.next_sequence !== undefined ? { next_sequence: data.next_sequence } : {}),
        requests: rows.map(x => requestRef(x?.sub_type === 'invite' ? 'group_invite' : 'group_add', x ?? {})) };
    }
    return data;
  }
  stop() {
    if (this.stopTask) return this.stopTask;
    this.stopping = true;
    clearTimeout(this.connectTimer); clearTimeout(this.reconnectTimer);
    this.rejectPending('UPSTREAM_OFFLINE');
    const ws = this.ws; this.ws = undefined; this.state = 'stopped';
    this.stopTask = (async () => {
      if (!ws || ws.readyState === WebSocket.CLOSED) return;
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1000);
        ws.once('close', () => { clearTimeout(timer); resolve(); });
        try { ws.close(); } catch { clearTimeout(timer); resolve(); }
      });
    })();
    return this.stopTask;
  }
}
