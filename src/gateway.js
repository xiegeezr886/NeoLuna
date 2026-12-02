import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { Actions } from './actions.js';
import { cqString } from './message.js';
import { ApiError, failed, json, now, safeNumber } from './util.js';
import { ScriptActions } from './scripts.js';

const localQueries = new Set(['get_status', 'get_version_info', 'neoluna_get_capabilities', 'neoluna_get_actions']);

export class Gateway extends EventEmitter {
  constructor(config, backend, store) {
    super(); this.config = config; this.backend = backend; this.store = store;
    this.actions = new Actions(backend, store, { status: () => this.status(), account: config.account });
    this.actions.scripts = new ScriptActions(config.scripts ?? [], (action, params) => this.actions.handle({ action, params }));
    this.stopped = true; this.queue = Promise.resolve(); this.queued = 0; this.localQueued = 0;
    this.connections = 0; this.cancelledActions = 0; this.healthIssues = new Set();
    this.onMessage = ref => {
      try {
        ref = { ...ref, message: ref.message.map(segment => {
          if (segment.type !== 'neoluna_reply') return segment;
          const id = this.store.findMessage(ref.scene, ref.peer, segment.data.sequence, segment.data.sender);
          return id ? { type: 'reply', data: { id: String(id) } } : segment;
        }) };
        if (String(ref.sender) === config.account) { this.store.saveMessage(ref); return; }
        this.store.receive(ref, id => ({ time: safeNumber(ref.time, 'time'), self_id: safeNumber(config.account),
          post_type: 'message', message_type: ref.scene, sub_type: ref.scene === 'private' ? 'friend' : 'normal',
          message_id: id, user_id: safeNumber(ref.sender), message: ref.message, raw_message: cqString(ref.message), font: 0,
          sender: { user_id: safeNumber(ref.sender), nickname: ref.nickname ?? '', sex: 'unknown', age: 0 },
          ...(ref.scene === 'group' ? { group_id: safeNumber(ref.peer), anonymous: null } : {}),
          ...(backend.kind === 'mock' ? { neoluna: { simulated: true } } : {}) }));
        void this.flush();
      } catch (error) { this.fault('EVENT_NOT_STORED', error); }
    };
    this.onEvent = event => {
      try {
        this.store.transaction(() => {
          let body, key;
          if (event.type === 'request') {
            const r = this.actions.requestView(event.request);
            body = { ...r, time: r.time || now(), post_type: 'request' }; key = `request:${r.flag}`;
          } else if (event.type === 'recall') {
            const id = this.store.findMessage(event.scene, event.peer, event.sequence, event.sender);
            if (id) this.store.recalled(id);
            body = { time: now(), post_type: 'notice', notice_type: id ? event.scene === 'group' ? 'group_recall' : 'friend_recall' : 'neoluna_unmapped_recall',
              ...(event.scene === 'group' ? { group_id: safeNumber(event.peer) } : {}), user_id: safeNumber(event.sender),
              operator_id: safeNumber(event.operator), message_id: id, message_seq: event.sequence };
          } else body = event.body;
          this.store.enqueueEvent({ ...body, self_id: safeNumber(this.config.account) }, key);
        });
        void this.flush();
      } catch (error) { this.fault('EVENT_NOT_STORED', error); }
    };
  }
  status() {
    const status = this.backend.status();
    return { ...status, good: status.good && this.healthIssues.size === 0 && !this.actions.scripts?.failed,
      neoluna: { ...status.neoluna, transport_connected: this.ws?.readyState === WebSocket.OPEN,
        script_host: this.actions.scripts?.failed ? 'failed' : this.actions.scripts?.names.length ? 'ready' : 'unconfigured',
        connections: this.connections, queued_actions: this.queued, cancelled_actions: this.cancelledActions,
        health_issues: [...this.healthIssues] } };
  }
  fault(code, error) {
    this.healthIssues.add(code);
    try { this.store.diagnostic(code); } catch { /* The diagnostic sink may itself be unavailable. */ }
    this.emit('diagnostic', { code, message: error instanceof ApiError ? error.message : code });
  }
  async start() {
    if (!this.stopped || this.stopTask) throw new Error('Gateway instances may only be started once');
    this.stopped = false;
    this.backend.on('message', this.onMessage);
    this.backend.on('event', this.onEvent);
    this.backend.on('diagnostic', this.onDiagnostic = d => this.fault(d.code));
    await this.actions.scripts.start();
    await this.backend.start();
    this.connect();
  }
  connect() {
    if (this.stopped) return;
    const ws = this.ws = new WebSocket(this.config.reverseWs.url, {
      headers: { Authorization: `Bearer ${this.config.reverseWs.token}`, 'X-Self-ID': this.config.account, 'X-Client-Role': 'Universal' },
      followRedirects: false, handshakeTimeout: 10000, maxPayload: 262144, perMessageDeflate: false
    });
    let alive = true, heartbeat;
    ws.on('pong', () => { alive = true; });
    ws.on('open', () => {
      if (this.stopped) { ws.terminate(); return; }
      this.connections++; this.emit('connected');
      void this.write(ws, { time: now(), self_id: safeNumber(this.config.account), post_type: 'meta_event', meta_event_type: 'lifecycle', sub_type: 'connect' }).catch(() => {});
      void this.flush();
      this.heartbeat = heartbeat = setInterval(() => {
        if (!alive || ws.readyState !== WebSocket.OPEN) { ws.terminate(); return; }
        alive = false; ws.ping();
        void this.write(ws, { time: now(), self_id: safeNumber(this.config.account), post_type: 'meta_event',
          meta_event_type: 'heartbeat', status: this.status(), interval: this.config.reverseWs.heartbeatMs }).catch(() => {});
      }, this.config.reverseWs.heartbeatMs);
    });
    ws.on('message', (raw, binary) => this.receiveAction(ws, raw, binary));
    ws.on('error', () => this.emit('transport', 'connection_error'));
    ws.on('close', () => {
      clearInterval(heartbeat);
      if (!this.stopped && this.ws === ws) this.reconnect = setTimeout(() => this.connect(), this.config.reverseWs.reconnectMs);
    });
  }
  receiveAction(ws, raw, binary) {
    if (this.stopped || this.ws !== ws) return;
    let request;
    try { if (binary) throw new Error(); request = JSON.parse(raw.toString()); }
    catch { void this.write(ws, failed(new ApiError(1400, 'Expected a JSON text frame', 'INVALID_REQUEST'))).catch(() => {}); return; }
    const local = localQueries.has(request?.action);
    if (local ? this.localQueued >= 8 : this.queued >= 128) {
      const response = failed(new ApiError(1508, 'Action queue is full', 'QUEUE_FULL'));
      if (request && Object.hasOwn(request, 'echo')) response.echo = request.echo;
      void this.write(ws, response).catch(() => {}); return;
    }
    const run = async () => {
      // Queued side effects belong to the originating connection. A disconnected
      // client's action must not start later on a replacement connection.
      if (this.stopped || this.ws !== ws || ws.readyState !== WebSocket.OPEN) {
        if (!local) this.cancelledActions++;
        return;
      }
      const response = await this.actions.handle(request);
      await this.write(ws, response).catch(() => {});
    };
    if (local) {
      this.localQueued++;
      void run().catch(error => this.fault('ACTION_DISPATCH_FAILED', error)).finally(() => { this.localQueued--; });
    } else {
      this.queued++;
      this.queue = this.queue.then(run).catch(error => this.fault('ACTION_DISPATCH_FAILED', error)).finally(() => { this.queued--; });
    }
  }
  write(ws, body) {
    return new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) return reject(new Error('WS disconnected'));
      if (ws.bufferedAmount > 1048576) { ws.terminate(); return reject(new Error('WS backpressure')); }
      const timeout = setTimeout(() => { ws.terminate(); reject(new Error('WS write timed out')); }, 10000);
      try { ws.send(json(body), error => { clearTimeout(timeout); error ? reject(error) : resolve(); }); }
      catch (error) { clearTimeout(timeout); ws.terminate(); reject(error); }
    });
  }
  async flush() {
    const ws = this.ws;
    if (this.flushing || this.outboxRetry || this.stopped || ws?.readyState !== WebSocket.OPEN) return;
    this.flushing = true;
    this.flushTask = (async () => {
      try {
        while (!this.stopped && this.ws === ws && ws.readyState === WebSocket.OPEN) {
          let row;
          try { row = this.store.pending(); }
          catch (error) { this.retryOutbox('OUTBOX_READ_FAILED', error); return; }
          this.healthIssues.delete('OUTBOX_READ_FAILED');
          if (!row) break;
          let body;
          try { body = JSON.parse(row.body); }
          catch (error) { this.fault('OUTBOX_INVALID_RECORD', error); return; }
          try { await this.write(ws, body); }
          catch { ws.terminate(); return; }
          try { this.store.markSent(row.id); }
          catch (error) { this.retryOutbox('OUTBOX_COMMIT_FAILED', error); return; }
          this.healthIssues.delete('OUTBOX_COMMIT_FAILED');
        }
      } finally {
        this.flushing = false;
        if (!this.stopped && this.ws !== ws) queueMicrotask(() => { void this.flush(); });
      }
    })();
    await this.flushTask;
  }
  retryOutbox(code, error) {
    this.fault(code, error);
    if (!this.stopped) this.outboxRetry = setTimeout(() => { this.outboxRetry = undefined; void this.flush(); }, 1000);
  }
  stop() {
    if (this.stopTask) return this.stopTask;
    this.stopped = true;
    clearTimeout(this.reconnect); clearTimeout(this.outboxRetry); clearInterval(this.heartbeat);
    this.ws?.terminate();
    this.backend.off('message', this.onMessage);
    this.backend.off('event', this.onEvent);
    if (this.onDiagnostic) this.backend.off('diagnostic', this.onDiagnostic);
    this.stopTask = (async () => { await this.actions.scripts?.stop(); await this.backend.stop(); await this.queue; await this.flushTask; })();
    return this.stopTask;
  }
}
