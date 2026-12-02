import * as core from '@acidify/core';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, writeSync, unlinkSync } from 'node:fs';
import { SessionVault } from '../store.js';
import { InstanceLock } from '../instance-lock.js';
import { ApiError } from '../util.js';
import { createSignProvider } from './signer.js';
import { AcidifyAdapter, normalizeIncoming } from './acidify-adapter.js';
import { protocolSubscriptions, requestData } from '../protocol-events.js';
import { operations } from '../operations.js';
import { loginFailure } from './login-errors.js';

let bot, scope, vault, adapter, config, online = false, shuttingDown = false, initialized = false, ipcPending = 0;
let protocolLock, qrPath, loginTimer, loginFinished = false, lastQrState;
const loginMessages = [];
function clearQr() {
  if (!qrPath) return;
  try { unlinkSync(qrPath); } catch (error) { if (error.code !== 'ENOENT') ipc({ type: 'diagnostic', code: 'QR_CLEANUP_FAILED' }); }
  qrPath = undefined;
}
const ipc = message => {
  if (!process.connected || ++ipcPending > 256) process.exit(72);
  process.send(message, error => { ipcPending--; if (error) process.exit(72); });
};
const state = value => { online = value === 'online'; ipc({ type: 'state', value }); };
function discardQr() {
  if (qrPath) { try { unlinkSync(qrPath); } catch { /* Best effort; keep the original failure code. */ } qrPath = undefined; }
}
function fatal(code, exitCode = 71) {
  clearTimeout(loginTimer);
  // The parent may terminate us as soon as it reads stderr. Remove the QR first,
  // rather than depending on an exit listener running after that notification.
  discardQr();
  try { writeSync(2, `NEOLUNA_FATAL:${code}\n`); } catch { /* Exit code remains available if the pipe closed. */ }
  process.exit(exitCode);
}

process.on('disconnect', () => process.exit(0));
process.on('exit', () => { if (qrPath) { try { unlinkSync(qrPath); } catch { /* Best effort on process exit. */ } } });
process.on('uncaughtException', () => fatal('WORKER_UNCAUGHT'));
process.on('unhandledRejection', () => fatal('WORKER_UNHANDLED'));

process.on('message', async request => {
  if (request.type === 'init') {
    if (initialized) return fatal('DUPLICATE_INIT');
    initialized = true; config = request.config;
    try {
      mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
      // A worker keeps its own lock until OS exit, including when its parent crashes.
      protocolLock = new InstanceLock(config.dataDir, 'protocol');
      qrPath = join(config.dataDir, 'login-qr.png'); clearQr();
      vault = new SessionVault(join(config.dataDir, 'credentials.sqlite'));
      const saved = vault.read(config.account);
      const session = saved ? core.SessionStore.fromJson(saved.snapshot) : core.SessionStore.empty();
      const checkAccount = () => {
        if (session.uin !== 0n && session.uin !== BigInt(config.account)) fatal('ACCOUNT_MISMATCH');
      };
      checkAccount();
      scope = new core.CoroutineScope(true);
      let signReported = false;
      const signer = createSignProvider(core, config.acidify.signer, () => ({ uin: config.account, guid: Buffer.from(session.guid).toString('hex') }), {
        beforeTerminate: discardQr,
        onSigned: () => { if (!signReported) { ipc({ type: 'signer', value: 'responded' }); signReported = true; } }
      });
      const logger = { [core.LogHandler.Symbol]: true, handleLog(level) {
        // Core messages can include packet/session material; expose only a severity signal.
        if (level.name === 'ERROR') ipc({ type: 'diagnostic', code: 'CORE_ERROR' });
      } };
      bot = core.Bot.create(core.AppInfo.fromJson(JSON.stringify(config.acidify.appInfo)), session, signer, scope, core.LogLevel.WARN, logger);
      adapter = new AcidifyAdapter(bot, config.account, { uploadRoot: join(config.dataDir, 'uploads') });
      const publish = (type, value) => {
        if (!online && loginFinished) return;
        if (online) ipc({ type, value });
        else {
          if (loginMessages.length >= 128) fatal('LOGIN_EVENT_BUFFER_FULL', 72);
          loginMessages.push({ type, value });
        }
      };
      for (const [method, normalize] of Object.entries(protocolSubscriptions(config.account))) {
        if (typeof bot[method] !== 'function') continue;
        bot[method](async event => {
          try {
            if (method === 'onFriendRequest') {
              let matches = (await bot.getFriendRequests(false, 100)).filter(x => x.initiatorUid === event.initiatorUid && x.state.name === 'PENDING');
              if (!matches.length) matches = (await bot.getFriendRequests(true, 100)).filter(x => x.initiatorUid === event.initiatorUid && x.state.name === 'PENDING');
              if (matches.length !== 1 || matches[0].time <= 0n) { ipc({ type: 'diagnostic', code: 'REQUEST_IDENTITY_UNAVAILABLE' }); return; }
              publish('event', { type: 'request', request: requestData('friend', matches[0]) });
            } else publish('event', normalize(event));
          }
          catch { ipc({ type: 'diagnostic', code: 'EVENT_CONVERSION_FAILED' }); }
        });
      }
      bot.onSessionStoreUpdated(event => {
        if (event.sessionStore.uin !== 0n && event.sessionStore.uin !== BigInt(config.account)) fatal('ACCOUNT_MISMATCH');
        try { vault.save(config.account, event.sessionStore.toJson()); }
        catch { fatal('SESSION_SAVE_FAILED'); }
      });
      bot.onQRCodeGenerated(event => {
        try {
          const path = join(config.dataDir, 'login-qr.png');
          writeFileSync(path, Buffer.from(event.png), { mode: 0o600 });
          qrPath = path;
          state('awaiting_user'); ipc({ type: 'qr', path });
        } catch { fatal('QR_WRITE_FAILED'); }
      });
      bot.onQRCodeStateQuery(event => {
        if (['UNKNOWN', 'CONFIRMED', 'CODE_EXPIRED', 'WAITING_FOR_SCAN', 'WAITING_FOR_CONFIRMATION', 'CANCELLED'].includes(event.state.name) && lastQrState !== event.state.name) {
          lastQrState = event.state.name; ipc({ type: 'qr_state', value: lastQrState });
        }
        if (['CODE_EXPIRED', 'CANCELLED'].includes(event.state.name)) {
          clearQr(); fatal(event.state.name === 'CODE_EXPIRED' ? 'QR_EXPIRED' : 'QR_CANCELLED', 73);
        }
      });
      bot.onBotOffline(() => {
        // A confirmed account-offline event ends this worker. Do not leave the
        // core's reconnect loop or unresolved sends running behind an offline status.
        online = false; loginMessages.length = 0; clearQr(); fatal('ACCOUNT_OFFLINE', 75);
      });
      bot.onMessageReceive(event => {
        if (!online && loginFinished) return;
        try {
          const value = normalizeIncoming(core, event.message);
          publish('message', value);
        }
        catch { ipc({ type: 'diagnostic', code: 'UNSUPPORTED_INCOMING' }); }
      });
      state('starting'); ipc({ type: 'ready' });
      loginTimer = setTimeout(() => fatal('LOGIN_TIMEOUT', 74), config.acidify.loginTimeoutMs ?? 180000);
      // Yield once so the Kotlin subscription jobs have begun before login emits events.
      setImmediate(async () => {
        try {
          await bot.login(3000n, false);
          checkAccount();
          if (String(bot.uin) !== config.account || !bot.isLoggedIn) return fatal('LOGIN_IDENTITY_INVALID');
          vault.save(config.account, session.toJson());
          clearTimeout(loginTimer); clearQr(); loginFinished = true;
          if (!shuttingDown) {
            state('online');
            for (const value of loginMessages.splice(0)) ipc(value);
          } else loginMessages.length = 0;
        } catch (error) {
          if (!shuttingDown) {
            const failure = loginFailure(error);
            ipc({ type: 'login_failure', value: failure });
            fatal(failure.code, 73);
          }
        }
      });
    } catch (error) { fatal(error.code === 'INSTANCE_IN_USE' ? 'PROTOCOL_INSTANCE_IN_USE' : 'CORE_INIT_FAILED'); }
    return;
  }
  if (request.type === 'stop') {
    shuttingDown = true; online = false;
    clearTimeout(loginTimer); clearQr();
    scope?.cancel(); vault?.close(); process.exit(0);
  }
  if (request.type !== 'rpc') return;
  const { id, method, args } = request;
  try {
    if (!online) throw new ApiError(1503, 'QQ account is not online', 'OFFLINE');
    if (!['loginInfo', 'friends', 'groups', 'members', 'send', 'recall', 'invoke'].includes(method)) throw new ApiError(1405, 'Unsupported worker operation', 'UNSUPPORTED_ACTION');
    const value = await adapter[method](...args);
    ipc({ type: 'result', id, value });
  } catch (error) {
    const mutates = ['send', 'recall'].includes(method) || (method === 'invoke' && operations[args[0]]?.mutates);
    ipc({ type: 'result', id, error: { retcode: error instanceof ApiError ? error.retcode : mutates ? 1504 : 1500,
      message: error instanceof ApiError ? error.message : mutates ? 'Operation outcome is unknown; do not retry automatically' : 'Core operation failed',
      code: error instanceof ApiError ? error.code : mutates ? 'OUTCOME_UNKNOWN' : 'CORE_ERROR' } });
  }
});
