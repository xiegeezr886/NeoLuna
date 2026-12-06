import * as core from '@acidify/core';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, writeSync, unlinkSync, appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionVault } from '../store.js';
import { InstanceLock } from '../instance-lock.js';
import { ApiError } from '../util.js';
import { createSignProvider } from './signer.js';
import { AcidifyAdapter, normalizeIncoming } from './acidify-adapter.js';
import { protocolSubscriptions, requestData } from '../protocol-events.js';
import { loginFailure, offlineReason, renewalFailure } from './login-errors.js';
import { AccountSafety, mutatingRpc } from '../account-safety.js';
import { RiskBudget, rpcRisk } from '../risk-control.js';
import { applyDeviceName, identityReport } from '../device-name.js';
import { ReadCache } from '../read-cache.js';
import { ReadBudget } from '../read-budget.js';
import { TrafficMeter } from '../traffic.js';
import { isStatusCommand, statusReport, commandPolicy, allowedByCooldown } from '../builtin-commands.js';
import { version } from '../version.js';
import { SessionRenewal } from '../session-renewal.js';
import { VerificationLane } from '../verification-lane.js';
import { parseHistory, ticketLifetimeHint } from '../offline-history.js';
import { transportDiagnostic } from './core-diagnostics.js';

let bot, scope, vault, adapter, config, online = false, shuttingDown = false, initialized = false, ipcPending = 0;
let protocolLock, accountSafety, risk, readCache, traffic, lastTrafficAt = 0, trafficTimer, qrPath, loginTimer, loginFinished = false, lastQrState;
let healthSnapshot = () => null;
let commands;
const statusCooldown = new Map();
let renewal, activeRpc = 0, onlineSince;
// True only while the core is running the unusual-device QR path in place. The
// QR handler refuses a post-login QR otherwise: a challenge is the one case
// where a second QR is the answer rather than a new login.
let lane, challenging = false;
const transport = { retries: 0, heartbeat_failures: 0, last_event: null };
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
// Answering a built-in command is still a real send: it goes through the same
// risk profile, the same account budget and the same traffic meter as any action
// the application asks for. A diagnostic must never be a way around the brakes.
async function replyWithStatus(value) {
  const message = [{ type: 'text', data: { text: statusReport({ version,
    platform: `${process.platform}-${process.arch}`,
    uptimeMs: onlineSince === undefined ? Math.round(process.uptime() * 1000) : Date.now() - onlineSince }) } }];
  const riskClass = rpcRisk('send', [value.scene, value.peer]);
  // A human just asked; the warm-up exists to stop the application, not them.
  const { delayMs } = risk.check(riskClass, Date.now(), { exemptWarmup: true });
  if (delayMs) await delay(delayMs);
  accountSafety.takeRpc('send', [value.scene, value.peer, message]);
  risk.record(riskClass);
  traffic.record('send');
  await adapter.send(value.scene, value.peer, message, Object.create(null));
}

const state = value => { online = value === 'online'; ipc({ type: 'state', value }); };
// Expensive counters, cheap file: throttled to one write per ten seconds so a
// busy hour does not turn diagnostics into disk load. The cache stats are folded
// in because "requests emitted" and "requests absorbed" only mean something
// together. Module scope: the stop and RPC branches both call it.
function saveTraffic(force) {
  if (!traffic) return;
  const time = Date.now();
  if (!force && time - lastTrafficAt < 10000) return;
  lastTrafficAt = time;
  const value = { ...traffic.snapshot(time), cache: readCache?.status() ?? null };
  try { writeFileSync(join(config.dataDir, 'traffic.json'), `${JSON.stringify(value)}\n`, { mode: 0o600 }); }
  catch { /* Diagnostics must never take the session down. */ }
  ipc({ type: 'traffic', value });
}

// Append-only session history. One line per session end, so a later report can
// compare five incidents instead of guessing from the most recent one.
function appendOfflineHistory(category, reason, health, extra = {}) {
  if (!config) return;
  try {
    const at = Date.now();
    const online = Number.isFinite(health?.online_since) ? Math.max(0, at - health.online_since) : null;
    const age = Number.isFinite(health?.credential_issued_at) ? Math.max(0, at - health.credential_issued_at) : null;
    appendFileSync(join(config.dataDir, 'offline-history.jsonl'), `${JSON.stringify({ time: at, category,
      reason: typeof reason === 'string' ? reason.slice(0, 512) : '', online_since: health?.online_since ?? null,
      online_ms: online, credential_issued_at: health?.credential_issued_at ?? null, credential_age_ms: age,
      ...extra,
      // The scope travels with the row so a later report can count kicks per rule
      // instead of mixing two different sign-on-the-wire behaviours.
      signing: health?.signing ?? null,
      transport: health?.transport ?? null, risk: health?.risk ?? null })}\n`, { mode: 0o600 });
  } catch { /* History is diagnostic only. */ }
}
function discardQr() {
  if (qrPath) { try { unlinkSync(qrPath); } catch { /* Best effort; keep the original failure code. */ } qrPath = undefined; }
}
function fatal(code, exitCode = 71) {
  clearTimeout(loginTimer);
  renewal?.stop();
  lane?.stop();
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
      accountSafety = new AccountSafety(config.account, { policy: config.acidify.safety });
      accountSafety.beginLogin(config.dataDir, config.acidify.appInfo);
      risk = new RiskBudget({ policy: config.acidify.risk });
      commands = commandPolicy(config.acidify.commands);
      readCache = new ReadCache({ policy: config.acidify.readCache,
        budget: new ReadBudget({ policy: config.acidify.readBudget }) });
      traffic = new TrafficMeter();
      vault = new SessionVault(join(config.dataDir, 'credentials.sqlite'));
      const saved = vault.read(config.account);
      const session = saved ? core.SessionStore.fromJson(saved.snapshot) : core.SessionStore.empty();
      // The core names every fresh session after its own implementation family.
      // Rename it before the first login so the server never records that name.
      const renamed = applyDeviceName(session, config.acidify.deviceName);
      const checkAccount = () => {
        if (session.uin !== 0n && session.uin !== BigInt(config.account)) fatal('ACCOUNT_MISMATCH');
      };
      checkAccount();
      // Persist the generated GUID/device name even if the first QR is cancelled.
      // A later launch must not silently become a new device.
      if (!saved || renamed) vault.save(config.account, session.toJson());
      const credentials = () => ({ hasA1: session.encryptedA1.length > 0,
        issuedAt: session.credentialsUpdatedAtEpochSeconds == null ? null : Number(session.credentialsUpdatedAtEpochSeconds) * 1000 });
      // The budget has to survive a restart, or a crash loop would reset it.
      let verificationHistory = [];
      try { verificationHistory = JSON.parse(readFileSync(join(config.dataDir, 'verification-history.json'), 'utf8')); }
      catch { verificationHistory = []; }
      lane = new VerificationLane({ policy: config.acidify.verification,
        history: Array.isArray(verificationHistory) ? verificationHistory : [],
        onChange: status => {
          try { writeFileSync(join(config.dataDir, 'verification-history.json'),
            `${JSON.stringify(lane.history)}\n`, { mode: 0o600 }); } catch { /* History is diagnostic only. */ }
          try { saveSessionHealth(); } catch { /* Health is diagnostic only. */ }
          // A blocking lane refuses every request, so the session must not still
          // read as online while it waits for a phone. This runs inside `begin`,
          // before the status object that says `blocking` goes out, so no reader
          // can catch the two disagreeing — `worker-runtime` did, and asserted
          // exactly that pair.
          if (status.blocking) state('awaiting_user');
          ipc({ type: 'verification', value: status });
        } });
      const sessionHealth = () => ({ time: Date.now(), online_since: onlineSince ?? null,
        credential_issued_at: credentials().issuedAt, renewal: renewal?.status() ?? null, transport,
        // What the server's device list will show for this session: the name it
        // claims, the client it claims to be, and the OS behind the socket.
        identity: identityReport({ session, appInfo: config.acidify.appInfo, deviceName: session.deviceName }),
        verification: lane?.status() ?? null,
        // The policy travels with the snapshot so `pnpm report` can tell whether
        // a login cooldown exists before it advises waiting for one.
        account_safety: accountSafety?.status() ?? null,
        risk: risk?.status() ?? null,
        // Which signing rule produced this session's packets. A kick read without
        // it cannot tell ALL_COMMANDS from OFFICIAL_ENGINE_LIST, and the two send
        // a different set of commands unsigned.
        signing: { scope: config.acidify.signer.signScope ?? 'ALL_COMMANDS',
          protocol_version: config.acidify.signer.protocolVersion ?? null,
          profile: config.acidify.signer.unsignedProfile ?? null,
          explicit_unsigned: config.acidify.signer.configuredUnsignedCount ?? (config.acidify.signer.unsignedCommands ?? []).length } });
      healthSnapshot = sessionHealth;
      const saveSessionHealth = () => {
        try { writeFileSync(join(config.dataDir, 'session-health.json'), `${JSON.stringify(sessionHealth())}\n`, { mode: 0o600 }); }
        catch { fatal('SESSION_HEALTH_SAVE_FAILED'); }
      };
      const publishRenewal = status => {
        saveSessionHealth();
        ipc({ type: 'session_renewal', value: status });
      };
      scope = new core.CoroutineScope(true);
      let signReported = false;
      const signer = createSignProvider(core, config.acidify.signer, () => ({ uin: config.account, guid: Buffer.from(session.guid).toString('hex') }), {
        beforeTerminate: discardQr,
        onSigned: () => { if (!signReported) { ipc({ type: 'signer', value: 'responded' }); signReported = true; } }
      });
      const logger = { [core.LogHandler.Symbol]: true, handleLog(level, tag, message) {
        const event = transportDiagnostic(tag, message);
        if (event) {
          transport.last_event = { time: Date.now(), ...event };
          if (event.code === 'CORE_TRANSPORT_RETRY') transport.retries++;
          if (event.code === 'CORE_HEARTBEAT_FAILED' || event.code === 'CORE_HEARTBEAT_REJECTED') transport.heartbeat_failures++;
          saveSessionHealth(); ipc({ type: 'session_transport', value: transport.last_event });
        }
        // Unmatched core logs can contain secrets; expose only severity.
        if (level.name === 'ERROR') ipc({ type: 'diagnostic', code: 'CORE_ERROR' });
      } };
      bot = core.Bot.create(core.AppInfo.fromJson(JSON.stringify(config.acidify.appInfo)), session, signer, scope, core.LogLevel.WARN, logger);
      adapter = new AcidifyAdapter(bot, config.account, { uploadRoot: join(config.dataDir, 'uploads'), cache: readCache });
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
              if (renewal?.busy) await renewal.task;
              if (shuttingDown || (loginFinished && !online)) return;
              activeRpc++;
              try {
              let matches = (await bot.getFriendRequests(false, 100)).filter(x => x.initiatorUid === event.initiatorUid && x.state.name === 'PENDING');
              if (!matches.length) matches = (await bot.getFriendRequests(true, 100)).filter(x => x.initiatorUid === event.initiatorUid && x.state.name === 'PENDING');
              if (matches.length !== 1 || matches[0].time <= 0n) { ipc({ type: 'diagnostic', code: 'REQUEST_IDENTITY_UNAVAILABLE' }); return; }
              publish('event', { type: 'request', request: requestData('friend', matches[0]) });
              } finally { activeRpc--; }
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
        // Before login a QR is the normal path. After it, a QR is only legitimate
        // when the server demanded a device check and the core is running the
        // unusual-device flow in place; anything else is a demand we cannot answer.
        if (loginFinished && !challenging) return fatal('SESSION_VERIFICATION_REQUIRED');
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
          clearQr();
          if (challenging) {
            // The answer window closed without a confirmation. Record it the same
            // way the deadline does, then end the worker; the core's rejected
            // login promise never gets to run because fatal() exits here.
            const code = event.state.name === 'CANCELLED' ? 'SESSION_VERIFICATION_CANCELLED' : 'SESSION_VERIFICATION_UNANSWERED';
            challenging = false;
            lane?.abandon(code);
            recordTerminal(code, onlineSince === undefined ? undefined : Date.now() - onlineSince);
            fatal(code, 73);
          }
          fatal(event.state.name === 'CODE_EXPIRED' ? 'QR_EXPIRED' : 'QR_CANCELLED', 73);
        }
      });
      bot.onBotOffline(event => {
        // A deliberate stop calls offline() below; the core may emit its own
        // offline event during that call and must not be classified as a kick.
        if (shuttingDown) return;
        renewal?.stop();
        // A confirmed account-offline event ends this worker. Do not leave the
        // core's reconnect loop or unresolved sends running behind an offline status.
        online = false; loginMessages.length = 0; clearQr();
        let category = 'KICKED_REASON_UNCLASSIFIED';
        try {
          const saved = offlineReason(event.reason);
          // KickNTResponse has room for a title and a tip and nothing else, so
          // both fields are kept separately: a later analysis can tell "the
          // server said nothing" apart from "our pattern list missed the wording".
          const extra = { ...(saved.push ? { push: saved.push } : {}),
            ...(saved.push_state ? { push_state: saved.push_state } : {}),
            ...(saved.server_code === undefined ? {} : { server_code: saved.server_code }) };
          writeFileSync(join(config.dataDir, 'last-offline.json'), `${JSON.stringify({ time: Math.floor(Date.now() / 1000), category: saved.category, reason: saved.text,
            ...extra, session_health: sessionHealth() })}\n`, { mode: 0o600 });
          appendOfflineHistory(saved.category, saved.text, sessionHealth(), extra);
          category = saved.category;
        } catch { /* The category is diagnostic only; offline still ends this worker. */ }
        try { accountSafety.recordOffline(category, { onlineMs: onlineSince === undefined ? undefined : Date.now() - onlineSince }); }
        catch { try { writeSync(2, 'NEOLUNA_FATAL:SAFETY_STATE_FAILED\n'); } catch {} }
        // The cooldown this call just committed is what the watchdog has to wait
        // for. Without this write, `session-health.json` stays a pre-kick snapshot
        // whose `login_not_before` says "go ahead", and the watchdog burns a start
        // against the local cooldown on every attempt.
        try { saveSessionHealth(); } catch { /* Health is diagnostic only. */ }
        // stderr is synchronous; an IPC message may not flush before the exit below.
        clearInterval(trafficTimer);
        try { saveTraffic(true); } catch { /* The offline still ends this worker. */ }
        try { writeSync(2, `NEOLUNA_OFFLINE:${category}\n`); } catch { /* The offline still ends this worker. */ }
        fatal('ACCOUNT_OFFLINE', 75);
      });
      bot.onMessageReceive(event => {
        if (!online && loginFinished) return;
        try {
          const value = normalizeIncoming(core, event.message);
          // Only when the session is live, and only when the whole message is the
          // trigger. Self-chat counts: typing #nl into 我的电脑 is the most direct
          // way for the operator to check the gateway.
          if (online && isStatusCommand(value.message, commands)) {
            if (allowedByCooldown(statusCooldown, `${value.scene}:${value.peer}`, commands, Date.now())) {
              void replyWithStatus(value).catch(error => ipc({ type: 'diagnostic',
                code: /^[A-Z_]{1,64}$/.test(error?.code ?? '') ? error.code : 'STATUS_COMMAND_FAILED' }));
            }
            // swallow=true (our default) keeps the command away from the OneBot
            // application so it cannot answer twice. SnowLuma defaults to false
            // because there the gateway *is* the application.
            if (commands.swallow) return;
          }
          publish('message', value);
        }
        catch { ipc({ type: 'diagnostic', code: 'UNSUPPORTED_INCOMING' }); }
      });
      // Renewal is the only maintenance step that talks to the login service. It
      // is scheduled from the credential issue time, so a restart never buys a
      // fresh window, and its failure has two very different meanings: a plain
      // rejection ends the session, a device challenge can be answered.
      function recordTerminal(code, onlineMs) {
        try { accountSafety.recordOffline(code, { onlineMs }); } catch { fatal('SAFETY_STATE_FAILED'); }
        try { appendOfflineHistory(code, '', sessionHealth()); } catch { /* History is diagnostic only. */ }
      }
      // The shortest ticket age at which the server has ended this account's
      // session, taken from its own offline history. Renewal then aims at 80% of
      // it instead of a fixed two hours. Planned stops and local failures do not
      // count: they only prove the ticket was still good.
      function observedTtlHint() {
        try {
          return ticketLifetimeHint(parseHistory(readFileSync(join(config.dataDir, 'offline-history.jsonl'), 'utf8')).slice(-64));
        } catch { return null; }
      }
      // Everything a later report needs to tell "the renewal link caused this"
      // apart from "the account was already flagged": how old the ticket was when
      // the demand arrived, how many renewals had succeeded, and how much traffic
      // the session had produced. Stored with the attempt, not inferred later.
      function challengeContext() {
        const issuedAt = credentials().issuedAt;
        return { credential_age_ms: issuedAt === null ? null : Math.max(0, Date.now() - issuedAt),
          renewals: renewal?.successes ?? null,
          online_ms: onlineSince === undefined ? null : Date.now() - onlineSince,
          sends_last_hour: risk?.status().sends_last_hour ?? null,
          read_cache: readCache?.status()?.hits ?? null };
      }
      function startRenewal() {
        renewal = new SessionRenewal({ policy: config.acidify.sessionRenewal, credentials, ttlHint: observedTtlHint,
          drain: async () => { while (activeRpc > 0 && !shuttingDown) await delay(25); },
          renew: async () => {
            try {
              await bot.renewSession(); checkAccount();
              if (String(bot.uin) !== config.account || !bot.isLoggedIn) fatal('LOGIN_IDENTITY_INVALID');
              vault.save(config.account, session.toJson());
            } catch (error) {
              const failure = renewalFailure(error);
              ipc({ type: 'diagnostic', code: failure.code });
              const wrapped = new ApiError(1503, 'Session renewal did not complete', failure.code);
              if (failure.challenge) { wrapped.challenge = true; wrapped.server_code = failure.server_code; }
              throw wrapped;
            }
          },
          onChange: publishRenewal,
          onFailure: error => {
            const failure = renewalFailure(error);
            const onlineMs = onlineSince === undefined ? undefined : Date.now() - onlineSince;
            // The demand carries a signature, so the core can turn it into a QR
            // and the phone can confirm it. Dropping the worker here is what made
            // an answerable challenge look like an unexplained kick. A disabled
            // lane falls back to that old behaviour with its own code. The flag is
            // set before any await so no request can slip out in between.
            if (failure.challenge && lane && !shuttingDown) { challenging = true; void answerChallenge(failure); return; }
            recordTerminal(failure.code, onlineMs);
            fatal(failure.code);
          }
        });
        renewal.start();
      }
      // Answer in place: the core turns the challenge signature into TLV 0x11 on
      // a fresh QR, the phone confirms, and the same session store continues. The
      // identity (uin, GUID, device name, data directory) does not change, so this
      // is a device check, not a new login, and it costs no login budget.
      async function answerChallenge(failure) {
        try { lane.begin({ source: 'renewal', serverCode: failure.server_code, context: challengeContext() }); }
        catch (error) {
          challenging = false;
          const code = error.code === 'VERIFICATION_BUDGET' ? 'SESSION_VERIFICATION_BUDGET'
            : error.code === 'VERIFICATION_COOLDOWN' ? 'SESSION_VERIFICATION_COOLDOWN'
              : 'SESSION_VERIFICATION_DISABLED';
          recordTerminal(code);
          return fatal(code);
        }
        challenging = true;
        // `begin` has already marked the session awaiting_user through the lane's
        // change callback, which runs before its own status leaves the worker.
        ipc({ type: 'diagnostic', code: 'SESSION_VERIFICATION_PENDING' });
        // The QR state poll is itself a login-service command. The interval is
        // policy (default 5s), not the core's 3s default: one confirmation is
        // worth 36 polls, not 60. It never outlives `lane.deadlineMs` because the
        // deadline races this promise.
        const queryInterval = BigInt(config.acidify.verification?.queryIntervalMs ?? 5000);
        try {
          await Promise.race([bot.login(queryInterval, false), lane.wait()]);
          checkAccount();
          if (String(bot.uin) !== config.account || !bot.isLoggedIn)
            throw new ApiError(1503, 'Verification returned a different identity', 'LOGIN_IDENTITY_INVALID');
          vault.save(config.account, session.toJson());
          challenging = false; clearQr();
          lane.complete();
          state('online');
          startRenewal();
        } catch (error) {
          challenging = false; clearQr();
          const code = lane.status().state === 'unanswered' ? 'SESSION_VERIFICATION_UNANSWERED'
            : error?.code === 'LOGIN_IDENTITY_INVALID' ? 'LOGIN_IDENTITY_INVALID' : 'SESSION_VERIFICATION_FAILED';
          lane.abandon(code);
          recordTerminal(code, onlineSince === undefined ? undefined : Date.now() - onlineSince);
          fatal(code);
        }
      }
      ipc({ type: 'safety', value: accountSafety.status() });
      // Publish the lane once before login: a null field in get_status cannot
      // distinguish "armed and idle" from "not configured", and the live check
      // hit exactly that.
      ipc({ type: 'verification', value: lane.status() });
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
            onlineSince = Date.now();
            risk.startSession(onlineSince);
            traffic.start(onlineSince);
            saveTraffic(true);
            // A session that only sits there still has to age on disk: without
            // this timer a quiet account leaves traffic.json frozen at online_ms
            // zero, which is exactly the state an overnight observation needs.
            clearInterval(trafficTimer);
            trafficTimer = setInterval(() => saveTraffic(false), 10000);
            state('online');
            for (const value of loginMessages.splice(0)) ipc(value);
            startRenewal();
          } else loginMessages.length = 0;
        } catch (error) {
          if (!shuttingDown) {
            const failure = loginFailure(error);
            ipc({ type: 'login_failure', value: failure });
            fatal(failure.code, 73);
          }
        }
      });
    } catch (error) { fatal(error.code === 'INSTANCE_IN_USE' ? 'PROTOCOL_INSTANCE_IN_USE' :
      ['ACCOUNT_IN_USE', 'ACCOUNT_PROFILE_CHANGED', 'LOGIN_COOLDOWN', 'LOGIN_BUDGET'].includes(error.code) ? error.code : 'CORE_INIT_FAILED'); }
    return;
  }
  if (request.type === 'stop') {
    const wasOnline = online;
    shuttingDown = true; online = false;
    renewal?.stop();
    lane?.stop();
    clearTimeout(loginTimer); clearQr();
    clearInterval(trafficTimer);
    try { saveTraffic(true); } catch { /* Shutdown must not depend on diagnostics. */ }
    if (wasOnline) appendOfflineHistory('PLANNED_STOP', '', healthSnapshot());
    // Close the QQ session the way a client does instead of dropping the socket.
    // Bounded so the parent's shutdown deadline still wins.
    if (bot?.isLoggedIn && typeof bot.offline === 'function') {
      try { await Promise.race([bot.offline(), delay(1500)]); }
      catch { try { if (process.connected) ipc({ type: 'diagnostic', code: 'GRACEFUL_OFFLINE_FAILED' }); } catch { /* The exit below still releases the locks. */ } }
    }
    scope?.cancel(); vault?.close(); accountSafety?.close(); process.exit(0);
  }
  if (request.type !== 'rpc') return;
  const { id, method, args } = request;
  try {
    if (!online) throw new ApiError(1503, 'QQ account is not online', 'OFFLINE');
    if (challenging) {
      // Naming the remaining seconds is not decoration: an application that
      // retries immediately on every rejected send is traffic the account cannot
      // afford while a confirmation is pending.
      const seconds = Math.ceil((lane?.status().remaining_ms ?? 0) / 1000);
      throw new ApiError(1503, `A server verification challenge is pending; scan the QR (${seconds}s left) before sending requests`, 'VERIFICATION_REQUIRED');
    }
    if (lane) lane.assertIdle();
    if (renewal?.busy) throw new ApiError(1503, 'Session renewal is in progress; request was not sent', 'SESSION_RENEWING');
    if (!['loginInfo', 'friends', 'groups', 'members', 'send', 'recall', 'invoke'].includes(method)) throw new ApiError(1405, 'Unsupported worker operation', 'UNSUPPORTED_ACTION');
    const riskClass = rpcRisk(method, args);
    const { delayMs } = risk.check(riskClass);
    // Jitter keeps the local pacing from being a constant interval. It is a
    // traffic-shape measure, not a claim to look like a human client.
    if (delayMs) await delay(delayMs);
    if (shuttingDown || !online) throw new ApiError(1503, 'QQ account is not online', 'OFFLINE');
    accountSafety.takeRpc(method, args);
    risk.record(riskClass);
    traffic.record(method === 'invoke' ? String(args[0]) : method);
    let value;
    activeRpc++;
    try { value = await adapter[method](...args); }
    finally { activeRpc--; }
    ipc({ type: 'safety', value: accountSafety.status() });
    ipc({ type: 'risk', value: risk.status() });
    ipc({ type: 'read_cache', value: readCache.status() });
    saveTraffic(false);
    ipc({ type: 'result', id, value });
  } catch (error) {
    const mutates = mutatingRpc(method, args);
    if (['SENSITIVE_ACTION_BLOCKED', 'RISK_WARMUP', 'OUTSIDE_ACTIVE_HOURS', 'HOURLY_SEND_BUDGET',
      'PEER_SEND_BUDGET', 'SESSION_CYCLE_DUE'].includes(error.code)) ipc({ type: 'risk', value: risk.status() });
    if (readCache) ipc({ type: 'read_cache', value: readCache.status() });
    if (mutates && (!(error instanceof ApiError) || error.code === 'OUTCOME_UNKNOWN')) {
      try { accountSafety.recordUnknown(); ipc({ type: 'safety', value: accountSafety.status() }); }
      catch { fatal('SAFETY_STATE_FAILED'); }
    }
    ipc({ type: 'result', id, error: { retcode: error instanceof ApiError ? error.retcode : mutates ? 1504 : 1500,
      message: error instanceof ApiError ? error.message : mutates ? 'Operation outcome is unknown; do not retry automatically' : 'Core operation failed',
      code: error instanceof ApiError ? error.code : mutates ? 'OUTCOME_UNKNOWN' : 'CORE_ERROR' } });
  }
});
