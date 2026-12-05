import { EventEmitter } from 'node:events';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ApiError, isObject } from '../util.js';
import { isSignerFailureCode } from './signer-errors.js';
import { offlineNotice } from './login-errors.js';
import { operations } from '../operations.js';

const states = new Set(['starting', 'awaiting_user', 'online', 'offline']);
const unknown = () => new ApiError(1504, 'Protocol operation outcome is unknown; do not retry automatically', 'OUTCOME_UNKNOWN');

export class AcidifyBackend extends EventEmitter {
  constructor(config, { forkWorker = fork, startupMs = 10000, rpcMs = 30000, shutdownMs = 2000 } = {}) {
    super(); this.config = config; this.kind = 'acidify'; this.state = 'stopped'; this.signerState = 'unverified';
    this.forkWorker = forkWorker; this.startupMs = startupMs; this.rpcMs = rpcMs; this.shutdownMs = shutdownMs;
    this.pending = new Map(); this.nextId = 1;
    this.capabilities = { segments: ['text', 'at', 'face', 'reply', 'image', 'record', 'video', 'json'], recall: true, simulated: false,
      actions: Object.keys(operations), qzone: 'experimental_http', live_verified: false };
  }
  status() { return { online: this.state === 'online', good: this.state === 'online' && !this.lastFailure && !this.sessionRenewal?.busy,
    neoluna: { backend: this.kind, simulated: false, state: this.state, signer: this.signerState,
      signer_failure: this.signerFailure ?? null,
      unsigned_profile: this.config.acidify.signer?.unsignedProfile ?? null,
      online_basis: 'login_and_offline_events', protocol_connection_observed: false,
      terminal_failure: this.terminalFailure ?? null,
      account_safety: this.accountSafety ?? null,
      risk_control: this.risk ?? null,
      read_cache: this.readCache ?? null,
      traffic: this.traffic ?? null,
      offline_category: this.offlineCategory ?? null,
      session_renewal: this.sessionRenewal ?? null,
      verification: this.verification ?? null,
      session_transport: this.sessionTransport ?? null,
      last_failure: this.lastFailure ?? null, live_verified: false } }; }
  assertReady() {
    if (this.stopping || this.terminal || !this.child?.connected)
      throw new ApiError(1503, 'QQ account is not online', 'OFFLINE');
    // A challenge is more specific than "offline": the session exists and the
    // answer is a scan, so say that instead of hiding it behind OFFLINE.
    if (this.verification?.blocking)
      throw new ApiError(1503, 'A server verification challenge is pending; scan the QR before sending requests', 'VERIFICATION_REQUIRED');
    if (this.state !== 'online') throw new ApiError(1503, 'QQ account is not online', 'OFFLINE');
    if (this.sessionRenewal?.busy) throw new ApiError(1503, 'Session renewal is in progress; request was not sent', 'SESSION_RENEWING');
  }
  failure(code) {
    this.lastFailure = /^[A-Z_]{1,64}$/.test(code) ? code : 'WORKER_ERROR';
    this.emit('diagnostic', { code: this.lastFailure });
  }
  rejectPending() {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(unknown()); }
    this.pending.clear();
  }
  endSession(code, kill = true) {
    const first = !this.terminal;
    this.terminal = true; this.state = this.stopping ? 'stopped' : 'offline';
    if (code) { this.terminalFailure = code; this.failure(code); }
    this.rejectPending();
    this.rejectStartup?.(new Error(`Protocol worker exited before ready (${this.terminalFailure ?? 'stopped'})`));
    if (first) this.emit('state', this.state);
    if (kill) this.child?.kill();
  }
  start() {
    if (this.started || this.stopping) return Promise.reject(new Error('Protocol backend instances may only be started once'));
    this.started = true; this.state = 'starting';
    return new Promise((resolve, reject) => {
      let child, timer, settled = false;
      const settle = error => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.rejectStartup = undefined;
        error ? reject(error) : resolve();
      };
      this.rejectStartup = settle;
      try {
        child = this.child = this.forkWorker(fileURLToPath(new URL('./acidify-worker.js', import.meta.url)), [], {
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true, execArgv: [],
          env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('NEOLUNA_') && !['NODE_OPTIONS', 'NODE_PATH'].includes(key.toUpperCase())))
        });
      } catch { this.endSession('WORKER_SPAWN_FAILED', false); return; }
      timer = setTimeout(() => {
        settle(new Error('Protocol worker startup timed out')); this.endSession('WORKER_START_TIMEOUT');
      }, this.startupMs);
      this.exited = new Promise(done => { child.once('close', done); });
      let stderr = '';
      child.stderr?.on('data', chunk => {
        stderr = (stderr + chunk.toString()).slice(-4096);
        let end;
        while ((end = stderr.indexOf('\n')) >= 0) {
          const line = stderr.slice(0, end).trim(); stderr = stderr.slice(end + 1);
          if (line === 'NEOLUNA_SIGNER_FATAL') { this.signerState = 'failed'; this.endSession(this.signerFailure ?? 'SIGNER_FAILED'); }
          const offline = /^NEOLUNA_OFFLINE:([A-Z_]{1,64})$/.exec(line);
          if (offline) {
            this.offlineCategory = offline[1];
            this.failure(offline[1]);
            // Synthesise the notice here rather than in the worker: the worker is
            // about to exit and an async IPC message would race the exit. The
            // gateway turns this into a stored, replayable OneBot event.
            this.emit('event', { type: 'other', body: { time: Math.floor(Date.now() / 1000),
              post_type: 'notice', notice_type: 'bot_offline', tag: offline[1],
              message: offlineNotice(offline[1]) } });
          }
          const signerMatch = /^NEOLUNA_SIGNER_FATAL:([A-Z_]{1,64})$/.exec(line);
          if (signerMatch) {
            this.signerState = 'failed';
            this.signerFailure = isSignerFailureCode(signerMatch[1]) ? signerMatch[1] : 'SIGNER_FAILED';
            this.endSession(this.signerFailure);
          }
          const match = /^NEOLUNA_FATAL:([A-Z_]{1,64})$/.exec(line);
          if (match) this.endSession(match[1]);
        }
      });
      child.on('message', m => {
        if (this.stopping || this.terminal || this.child !== child || !isObject(m)) return;
        if (m.type === 'ready') settle();
        else if (m.type === 'state' && states.has(m.value)) {
          if (m.value === 'offline') this.endSession('ACCOUNT_OFFLINE');
          else { this.state = m.value; this.emit('state', this.state); }
        }
        else if (m.type === 'signer' && m.value === 'responded' && this.signerState !== 'failed') this.signerState = m.value;
        else if (m.type === 'safety' && isObject(m.value)) this.accountSafety = m.value;
        else if (m.type === 'risk' && isObject(m.value)) { this.risk = m.value; this.emit('risk', m.value); }
        else if (m.type === 'read_cache' && isObject(m.value)) this.readCache = m.value;
        else if (m.type === 'traffic' && isObject(m.value)) this.traffic = m.value;
        else if (m.type === 'session_renewal' && isObject(m.value)) { this.sessionRenewal = m.value; this.emit('session_renewal', m.value); }
        else if (m.type === 'verification' && isObject(m.value)) { this.verification = m.value; this.emit('verification', m.value); }
        else if (m.type === 'session_transport' && isObject(m.value)) { this.sessionTransport = m.value; this.emit('session_transport', m.value); }
        else if (m.type === 'qr') this.emit('qr', m.path);
        else if (m.type === 'qr_state' && ['UNKNOWN', 'CONFIRMED', 'CODE_EXPIRED', 'WAITING_FOR_SCAN', 'WAITING_FOR_CONFIRMATION', 'CANCELLED'].includes(m.value)) this.emit('qr_state', m.value);
        else if (m.type === 'login_failure' && isObject(m.value) && /^[A-Z_]{1,64}$/.test(m.value.code))
          this.emit('login_failure', { code: m.value.code,
            ...(Number.isInteger(m.value.server_code) && Math.abs(m.value.server_code) <= 2147483647 ? { server_code: m.value.server_code } : {}) });
        else if (m.type === 'message') this.emit('message', m.value);
        else if (m.type === 'event') this.emit('event', m.value);
        else if (m.type === 'diagnostic') this.failure(m.code);
        else if (m.type === 'result') {
          const p = this.pending.get(m.id);
          if (!p) return;
          clearTimeout(p.timer); this.pending.delete(m.id);
          m.error ? p.reject(new ApiError(m.error.retcode, m.error.message, m.error.code)) : p.resolve(m.value);
        }
      });
      child.on('error', () => {
        this.endSession(this.stopping || this.terminal ? undefined : 'WORKER_ERROR', !!child.pid);
      });
      // The worker's last words travel on stderr (`NEOLUNA_FATAL:<code>`), and the
      // IPC channel can close before that line has been read. While a startup is
      // still pending, the rejection would then name the disconnect instead of the
      // code the worker actually reported — under load that is a coin flip, and it
      // is the difference between "LOGIN_COOLDOWN" and "WORKER_IPC_DISCONNECTED"
      // in the operator's log. Wait for 'close', which fires only after stderr is
      // drained; a short fallback keeps a wedged pipe from stalling the report.
      const endAfterStdio = (code, kill) => {
        if (this.terminal) return;
        if (!this.rejectStartup) { this.endSession(code, kill); return; }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true; clearTimeout(timer);
          // stderr may have ended the session while we waited; do not overwrite
          // its terminal failure with the generic disconnect code.
          if (!this.terminal) this.endSession(code, kill);
        };
        const timer = setTimeout(finish, 250);
        child.once('close', finish);
      };
      child.on('disconnect', () => {
        endAfterStdio(this.stopping || this.terminal ? undefined : 'WORKER_IPC_DISCONNECTED', !this.stopping);
      });
      child.on('exit', code => {
        if (code === 70) { this.signerState = 'failed'; endAfterStdio(this.signerFailure ?? 'SIGNER_FAILED', false); }
        else endAfterStdio(this.stopping ? undefined :
          ({ 72: 'WORKER_IPC_FAILED', 74: 'LOGIN_TIMEOUT', 75: 'ACCOUNT_OFFLINE' })[code] ??
          (this.terminalFailure ? undefined : 'WORKER_EXITED'), false);
      });
      try {
        child.send({ type: 'init', config: { account: this.config.account, dataDir: this.config.dataDir, acidify: this.config.acidify } }, error => {
          if (error && !this.terminal) this.endSession('WORKER_INIT_IPC_FAILED');
        });
      } catch { this.endSession('WORKER_INIT_IPC_FAILED'); }
    });
  }
  rpc(method, ...args) {
    this.assertReady(); const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) this.endSession('WORKER_RPC_TIMEOUT');
      }, this.rpcMs);
      this.pending.set(id, { resolve, reject, timer });
      const failed = () => { if (this.pending.has(id)) this.endSession('WORKER_RPC_IPC_FAILED'); };
      try { this.child.send({ type: 'rpc', id, method, args }, error => { if (error) failed(); }); }
      catch { failed(); }
    });
  }
  loginInfo() { return this.rpc('loginInfo'); }
  friends() { return this.rpc('friends'); }
  groups() { return this.rpc('groups'); }
  members(group, noCache) { return this.rpc('members', group, noCache); }
  send(scene, peer, message, references) { return this.rpc('send', scene, peer, message, references); }
  recall(ref) { return this.rpc('recall', ref); }
  invoke(name, p, context) { return this.rpc('invoke', name, p, context); }
  stop() {
    if (this.stopTask) return this.stopTask;
    this.stopping = true; this.endSession(undefined, false);
    const child = this.child;
    this.stopTask = (async () => {
      if (!child?.pid) return;
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(() => child.kill(), this.shutdownMs);
        try {
          try { if (child.connected) child.send({ type: 'stop' }, error => { if (error) child.kill(); }); else child.kill(); }
          catch { child.kill(); }
          await this.exited;
        } finally { clearTimeout(timer); }
      } else await this.exited;
    })();
    return this.stopTask;
  }
}
