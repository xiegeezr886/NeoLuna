import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppInfo } from '@acidify/core';
import { AcidifyBackend } from '../src/backends/acidify.js';
import { QrAlert } from '../src/qr-alert.js';
import { Actions } from '../src/actions.js';
import { Store, SessionVault } from '../src/store.js';
import { InstanceLock } from '../src/instance-lock.js';
import { Gateway } from '../src/gateway.js';
import { WebSocketServer } from 'ws';
import { temporary, until } from './helpers.js';

const fastSafety = { loginMinIntervalMs: 0, offlineCooldownMs: 0, rpcMinIntervalMs: 0,
  mutationMinIntervalMs: 0, mutationsPerMinute: 120, duplicateWindowMs: 0, unknownCooldownMs: 0 };
function backendFor(t, mode, { directory = temporary(t), safety = fastSafety, risk, offlineMarker, sendLog, loginLog,
  // jitterMs is pinned to 0 here: these cases assert exact renewal timing, and the
  // jitter behaviour has its own test in test/session-renewal.test.js.
  verification, sessionRenewal = { enabled: mode.startsWith('renewal-'), jitterMs: 0 } } = {}) {
  const backend = new AcidifyBackend({ account: '10001', dataDir: directory, acidify: {
    appInfo: JSON.parse(AppInfo.Bundled.Linux_39038.toJson()), signer: {}, loginTimeoutMs: 1000, ...(safety && { safety }), sessionRenewal,
    ...(risk ? { risk } : {}), ...(verification ? { verification } : {})
  } }, { forkWorker: (file, args, options) => fork(file, args, { ...options,
    execArgv: ['--import', new URL('./fixtures/worker-core-stub.js', import.meta.url).href],
    env: { ...options.env, USERPROFILE: join(directory, 'home'), HOME: join(directory, 'home'), NEOLUNA_TEST_WORKER_MODE: mode,
      ...(offlineMarker ? { NEOLUNA_TEST_OFFLINE_MARKER: offlineMarker } : {}),
      ...(sendLog ? { NEOLUNA_TEST_SEND_LOG: sendLog } : {}),
      ...(loginLog ? { NEOLUNA_TEST_LOGIN_LOG: loginLog } : {}) }
  }) });
  return { directory, backend };
}
test('worker buffers events during login, flushes after identity confirmation and removes its QR', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'online'); const messages = [];
  backend.on('message', message => messages.push(message));
  try {
    await backend.start(); await until(() => backend.status().online && messages.length === 1);
    assert.equal(messages[0].message[0].data.text, 'arrived before login resolved');
    assert.equal(messages[0].meta.messageUid, '18446744073709551615');
    assert.equal(existsSync(join(directory, 'login-qr.png')), false);
    assert.equal(existsSync(join(directory, 'credentials.sqlite')), true);
  } finally { await backend.stop(); }
});

test('worker renews an old ticket, persists the fresh issue time, and never requests another QR', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'renewal-success'); let qrs = 0;
  backend.on('qr', () => qrs++);
  try {
    await backend.start(); await until(() => backend.status().neoluna.session_renewal?.successes === 1);
    assert.equal(backend.status().online, true); assert.equal(qrs, 1);
    const vault = new SessionVault(join(directory, 'credentials.sqlite'));
    try { assert.ok(Number(JSON.parse(vault.read('10001').snapshot).credentialsUpdatedAtEpochSeconds) > Date.now() / 1000 - 10); }
    finally { vault.close(); }
    const health = JSON.parse(readFileSync(join(directory, 'session-health.json'), 'utf8'));
    assert.equal(health.renewal.successes, 1); assert.ok(!JSON.stringify(health).includes('encryptedA1'));
  } finally { await backend.stop(); }
});

test('worker persists bounded transport evidence with the offline snapshot without raw exceptions', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'transport-diagnostics'); const events = [];
  backend.on('session_transport', event => events.push(event));
  try {
    await backend.start(); await until(() => backend.status().online);
    await assert.rejects(backend.friends(), { code: 'OUTCOME_UNKNOWN' });
    await backend.exited;
    const snapshot = JSON.parse(readFileSync(join(directory, 'last-offline.json'), 'utf8'));
    assert.equal(snapshot.category, 'KICKED_VERIFICATION_REQUIRED');
    assert.ok(snapshot.session_health.online_since > 0);
    assert.equal(snapshot.session_health.renewal.enabled, false);
    assert.equal(snapshot.session_health.transport.retries, 1);
    assert.equal(snapshot.session_health.transport.heartbeat_failures, 2);
    assert.equal(snapshot.session_health.transport.last_event.server_code, -100);
    // The signing rule travels with the snapshot: a kick cannot be read without
    // knowing whether the session signed everything or only the official list.
    assert.equal(snapshot.session_health.signing.scope, 'ALL_COMMANDS');
    assert.ok('protocol_version' in snapshot.session_health.signing);
    assert.equal(events.length, 3);
    assert.ok(!JSON.stringify([snapshot, events, backend.status()]).includes('private-session-material'));
  } finally { await backend.stop(); }
});

test('worker refuses new operations during renewal without terminating the session', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'renewal-slow');
  try {
    await backend.start(); await until(() => backend.status().neoluna.session_renewal?.busy);
    assert.throws(() => backend.friends(), { code: 'SESSION_RENEWING' });
    await until(() => backend.status().neoluna.session_renewal?.successes === 1);
    assert.deepEqual(await backend.friends(), []);
  } finally { await backend.stop(); }
});

test('renewal waits for an in-flight send and preserves its successful receipt', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'renewal-during-send');
  try {
    await backend.start(); await until(() => backend.status().online);
    const sent = backend.send('private', '10002', [{ type: 'text', data: { text: 'finish before renewal' } }], {});
    await until(() => backend.status().neoluna.session_renewal?.phase === 'draining');
    assert.throws(() => backend.friends(), { code: 'SESSION_RENEWING' });
    assert.equal((await sent).sequence, '1');
    await until(() => backend.status().neoluna.session_renewal?.successes === 1);
    assert.equal(backend.status().online, true);
  } finally { await backend.stop(); }
});

test('a device-verification demand is answered with an in-place QR instead of ending the session', { timeout: 15000 }, async t => {
  const { directory, backend } = backendFor(t, 'renewal-verify', { verification: { enabled: true, deadlineMs: 5000 } });
  const qrs = [], states = [];
  backend.on('qr', path => qrs.push(path)); backend.on('state', value => states.push(value));
  try {
    await backend.start();
    const terminal = () => backend.status().neoluna.terminal_failure;
    await until(() => backend.status().neoluna.verification?.state === 'completed' && backend.status().online, 10000);
    const status = backend.status().neoluna;
    assert.equal(terminal() ?? null, null, 'the demand must not terminate the session');
    assert.equal(backend.status().online, true);
    // The initial login QR plus the challenge QR; the second one is the answer.
    assert.equal(qrs.length, 2);
    assert.ok(states.includes('awaiting_user'));
    assert.equal(status.verification.source, 'renewal');
    assert.equal(status.verification.server_code, 140022011);
    assert.equal(status.verification.last.outcome, 'completed');
    // Maintenance restarted from the fresh tickets the challenge produced.
    assert.equal(status.session_renewal.phase, 'scheduled');
    assert.equal(existsSync(join(directory, 'last-offline.json')), false);
    assert.deepEqual(await backend.friends(), []);
    // The challenge is a device check, not a login: the hourly login budget is
    // still the one consumed by the initial start.
    assert.equal(backend.status().neoluna.account_safety.logins_last_hour, 1);
  } finally { await backend.stop(); }
});

test('the challenge lane blocks requests while the QR is unanswered', { timeout: 15000 }, async t => {
  const { backend } = backendFor(t, 'renewal-verify-stuck', { verification: { enabled: true, deadlineMs: 3000 } });
  try {
    await backend.start();
    await until(() => backend.status().neoluna.verification?.state === 'awaiting_user', 8000);
    assert.equal(backend.status().online, false);
    assert.throws(() => backend.friends(), { code: 'VERIFICATION_REQUIRED' });
    assert.throws(() => backend.send('private', '10002', [{ type: 'text', data: { text: 'held' } }], {}), { code: 'VERIFICATION_REQUIRED' });
    await until(() => backend.status().neoluna.terminal_failure === 'SESSION_VERIFICATION_UNANSWERED', 8000);
  } finally { await backend.stop(); }
});

test('an unanswered challenge ends the session with its own code and a recorded attempt', { timeout: 15000 }, async t => {
  const { directory, backend } = backendFor(t, 'renewal-verify-stuck', { verification: { enabled: true, deadlineMs: 1000 } });
  try {
    await backend.start();
    await until(() => backend.status().neoluna.terminal_failure === 'SESSION_VERIFICATION_UNANSWERED', 10000);
    await backend.exited;
    const status = backend.status().neoluna;
    assert.equal(backend.status().online, false);
    assert.equal(status.verification.state, 'unanswered');
    assert.equal(status.verification.last.outcome, 'unanswered');
    const attempts = JSON.parse(readFileSync(join(directory, 'verification-history.json'), 'utf8'));
    assert.equal(attempts.at(-1).source, 'renewal');
    assert.equal(attempts.at(-1).outcome, 'unanswered');
    const history = readFileSync(join(directory, 'offline-history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(history.at(-1).category, 'SESSION_VERIFICATION_UNANSWERED');
    assert.equal(existsSync(join(directory, 'login-qr.png')), false);
  } finally { await backend.stop(); }
});

test('repeated demands hit the daily budget instead of opening a second window', { timeout: 15000 }, async t => {
  const { backend } = backendFor(t, 'renewal-verify-always',
    { verification: { enabled: true, deadlineMs: 1000, maxPerDay: 1 } });
  try {
    await backend.start();
    await until(() => backend.status().neoluna.terminal_failure === 'SESSION_VERIFICATION_BUDGET', 10000);
    await backend.exited;
    const status = backend.status().neoluna;
    assert.equal(status.verification.attempts_24h, 1);
    assert.equal(status.verification.max_per_day, 1);
  } finally { await backend.stop(); }
});

test('cancelling the challenge QR is recorded like any other unanswered demand', { timeout: 15000 }, async t => {
  const { directory, backend } = backendFor(t, 'renewal-verify-cancel', { verification: { enabled: true, deadlineMs: 5000 } });
  try {
    await backend.start();
    await until(() => backend.status().neoluna.terminal_failure === 'SESSION_VERIFICATION_CANCELLED', 10000);
    await backend.exited;
    assert.equal(backend.status().neoluna.verification.state, 'abandoned');
    const attempts = JSON.parse(readFileSync(join(directory, 'verification-history.json'), 'utf8'));
    assert.equal(attempts.at(-1).outcome, 'abandoned');
    const history = readFileSync(join(directory, 'offline-history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(history.at(-1).category, 'SESSION_VERIFICATION_CANCELLED');
  } finally { await backend.stop(); }
});

test('disabling the challenge lane restores the v2 behaviour, with its own code', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'renewal-verify', { verification: { enabled: false } });
  const qrs = [];
  backend.on('qr', path => qrs.push(path));
  try {
    await backend.start();
    await until(() => backend.status().neoluna.terminal_failure === 'SESSION_VERIFICATION_DISABLED', 8000);
    await backend.exited;
    assert.equal(backend.status().online, false);
    assert.equal(qrs.length, 1);
    assert.equal(backend.status().neoluna.session_renewal.phase, 'failed');
  } finally { await backend.stop(); }
});

test('an unanswered challenge refuses the next window after a restart, under its own code', { timeout: 10000 }, async t => {
  const directory = temporary(t);
  writeFileSync(join(directory, 'verification-history.json'), JSON.stringify([
    { at: Date.now(), source: 'renewal', server_code: 140022011, outcome: 'unanswered' }]));
  const { backend } = backendFor(t, 'renewal-verify', { directory, verification: { enabled: true, cooldownMs: 3600000 } });
  const qrs = [];
  backend.on('qr', path => qrs.push(path));
  try {
    await backend.start();
    await until(() => backend.status().neoluna.terminal_failure === 'SESSION_VERIFICATION_COOLDOWN', 8000);
    await backend.exited;
    const status = backend.status().neoluna;
    // Only the login QR: the demand never reached the core.
    assert.equal(qrs.length, 1);
    assert.equal(status.session_renewal.phase, 'failed');
    assert.equal(status.verification.last.outcome, 'unanswered');
    assert.equal(status.verification.attempts_24h, 1);
    assert.ok(status.verification.cooldown_remaining_ms > 3540000);
    const history = readFileSync(join(directory, 'offline-history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(history.at(-1).category, 'SESSION_VERIFICATION_COOLDOWN');
    assert.equal(existsSync(join(directory, 'last-offline.json')), false);
  } finally { await backend.stop(); }
});

test('the challenge record carries what preceded the demand', { timeout: 15000 }, async t => {
  const { directory, backend } = backendFor(t, 'renewal-verify', { verification: { enabled: true, deadlineMs: 5000 } });
  try {
    await backend.start();
    await until(() => backend.status().neoluna.verification?.state === 'completed' && backend.status().online, 10000);
    const { context } = JSON.parse(readFileSync(join(directory, 'verification-history.json'), 'utf8')).at(-1);
    assert.deepEqual(Object.keys(context).sort(), ['credential_age_ms', 'online_ms', 'read_cache', 'renewals', 'sends_last_hour']);
    // The stub logs in with a two-hour-old ticket, so the demand arrives with that age.
    assert.ok(context.credential_age_ms >= 7201000 && context.credential_age_ms < 7300000, String(context.credential_age_ms));
    assert.equal(context.renewals, 0);
    assert.equal(context.sends_last_hour, 0);
    assert.equal(context.read_cache, 0);
    assert.ok(context.online_ms >= 0 && context.online_ms < 10000, String(context.online_ms));
  } finally { await backend.stop(); }
});

test('the answering window polls the QR at the policy interval, not the login default', { timeout: 15000 }, async t => {
  const directory = temporary(t), loginLog = join(directory, 'login-intervals.txt');
  const { backend } = backendFor(t, 'renewal-verify', { directory, loginLog,
    verification: { enabled: true, deadlineMs: 5000, queryIntervalMs: 7000 } });
  try {
    await backend.start();
    await until(() => backend.status().neoluna.verification?.state === 'completed' && backend.status().online, 10000);
    // The first login keeps the 3s pace; only the challenge window is slowed.
    assert.equal(readFileSync(loginLog, 'utf8'), '3000\n7000\n');
    assert.equal(backend.status().neoluna.verification.query_interval_ms, 7000);
  } finally { await backend.stop(); }
});

test('the demand reaches the operator as a countdown, while the login QR stays an ordinary QR', { timeout: 15000 }, async t => {
  const { backend } = backendFor(t, 'renewal-verify', { verification: { enabled: true, deadlineMs: 5000 } });
  const opened = [], lines = [], timers = [];
  // `desktop: null`: no handshake with a console server that may be running on this machine.
  new QrAlert({}, backend, { platform: 'win32', run: (...command) => opened.push(command), log: line => lines.push(line), desktop: null,
    setInterval: (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; },
    clearInterval: timer => timers.splice(timers.indexOf(timer), 1) }).start();
  try {
    await backend.start();
    await until(() => backend.status().neoluna.verification?.state === 'completed' && backend.status().online, 10000);
    // Both QRs reach the screen: the login one and the demand (the viewer is the
    // command that carries an -EncodedCommand script).
    assert.equal(opened.filter(([, args]) => Array.isArray(args) && args.includes('-EncodedCommand')).length, 2);
    // Only the demand gets a countdown, and it carries the window's own deadline.
    // The number is rounded up, and a busy runner can be a tick late: the window is
    // 5 s here, so anything from 1 to 6 s left is still this window.
    assert.equal(lines.length, 1);
    const countdown = /^DEVICE CONFIRMATION REQUIRED — (\d{1,2})s left: scan .*login-qr\.png with QQ on the phone\. Requests stay blocked until then\.$/.exec(lines[0]);
    assert.ok(countdown, `unexpected demand line: ${lines[0]}`);
    assert.ok(Number(countdown[1]) >= 1 && Number(countdown[1]) <= 6,
      `countdown ${countdown[1]}s is outside the 5 s window`);
    // The countdown ended with the window.
    assert.deepEqual(timers, []);
  } finally { await backend.stop(); }
});

const seedHistory = (directory, rows) => writeFileSync(join(directory, 'offline-history.jsonl'),
  `${rows.map(([category, online, age = online]) => JSON.stringify({ time: Date.now(), category, online_ms: online * 60000, credential_age_ms: age * 60000 })).join('\n')}\n`);
const renewalDelay = directory => {
  const { credential_issued_at, renewal } = JSON.parse(readFileSync(join(directory, 'session-health.json'), 'utf8'));
  return renewal.next_at - credential_issued_at;
};

test('renewal moves inside the shortest server-ended session, but not inside an ordinary restart', { timeout: 15000 }, async t => {
  const boundaries = temporary(t), restarts = temporary(t);
  seedHistory(boundaries, [['KICKED_NO_TEXT', 60], ['KICKED_NO_TEXT', 151], ['PLANNED_STOP', 12], ['KICKED_OTHER_DEVICE', 20],
    ['KICKED_NO_TEXT', 130, 16]]);
  seedHistory(restarts, [['PLANNED_STOP', 12], ['KICKED_OTHER_DEVICE', 20], ['KICKED_SELF_INITIATED', 25]]);
  for (const [directory, expected] of [[boundaries, 2880000], [restarts, 7200000]]) {
    const { backend } = backendFor(t, 'renewal-success', { directory });
    try {
      await backend.start();
      await until(() => backend.status().neoluna.session_renewal?.successes === 1 && backend.status().neoluna.session_renewal?.phase === 'scheduled');
      // 80% of the shortest boundary is 48 minutes. Restarts, another device and
      // a kick after a successful renewal are not boundaries; with nothing to
      // learn from, the configured two hours stand.
      assert.equal(renewalDelay(directory), expected);
    } finally { await backend.stop(); }
  }
});

test('cancelled first QR retains the device identity for the next launch', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'cancel');
  await backend.start(); await until(() => backend.status().neoluna.terminal_failure === 'QR_CANCELLED');
  await backend.stop();
  const vault = new SessionVault(join(directory, 'credentials.sqlite'));
  const before = JSON.parse(vault.read('10001').snapshot); vault.close();
  const next = backendFor(t, 'cancel', { directory }).backend;
  try {
    await next.start(); await until(() => next.status().neoluna.terminal_failure === 'QR_CANCELLED'); await next.stop();
    const reopened = new SessionVault(join(directory, 'credentials.sqlite'));
    try { assert.deepEqual(JSON.parse(reopened.read('10001').snapshot), before); }
    finally { reopened.close(); }
  } finally { await next.stop(); }
});

test('worker enforces send deduplication at the RPC boundary', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'online', { safety: { ...fastSafety, duplicateWindowMs: 60000 } });
  const message = [{ type: 'text', data: { text: 'only once' } }];
  try {
    await backend.start(); await until(() => backend.status().online);
    await backend.send('private', '10002', message, {});
    await assert.rejects(backend.send('private', '10002', message, {}), { code: 'DUPLICATE_ACTION', retcode: 1429 });
    assert.equal(backend.status().online, true);
    assert.equal(backend.status().neoluna.account_safety.profile_bound, true);
  } finally { await backend.stop(); }
});

test('worker closes the QQ session cleanly instead of dropping the socket', { timeout: 10000 }, async t => {
  const marker = join(temporary(t), 'graceful-offline.marker');
  const { backend } = backendFor(t, 'online', { offlineMarker: marker });
  try {
    await backend.start(); await until(() => backend.status().online);
    await backend.stop();
    assert.equal(readFileSync(marker, 'utf8'), 'graceful');
    assert.equal(backend.status().online, false);
    assert.equal(backend.status().neoluna.terminal_failure ?? null, null);
  } finally { await backend.stop(); }
});

test('worker applies the risk profile before any protocol request is sent', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'online', { risk: { enabled: true, warmupMs: 60000 } });
  try {
    await backend.start(); await until(() => backend.status().online);
    await assert.rejects(backend.send('private', '10002', [{ type: 'text', data: { text: 'too early' } }], {}),
      { code: 'RISK_WARMUP', retcode: 1429 });
    assert.deepEqual(await backend.friends(), []);
    const risk = backend.status().neoluna.risk_control;
    assert.equal(risk.enabled, true);
    assert.equal(risk.blocked, 1);
    assert.equal(risk.counts.message, 0);
    assert.equal(risk.counts.read, 1);
  } finally { await backend.stop(); }
});

test('worker denies sensitive surfaces by default and exposes the local policy', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'online', { risk: { enabled: true, warmupMs: 0 } });
  try {
    await backend.start(); await until(() => backend.status().online);
    await assert.rejects(backend.invoke('send_qzone_msg', { content: 'not from a Linux desktop QQ' }, {}),
      { code: 'SENSITIVE_ACTION_BLOCKED', retcode: 1405 });
    const risk = backend.status().neoluna.risk_control;
    assert.equal(risk.policy.allowSensitive, false);
    assert.equal(risk.counts.sensitive, 0);
    assert.equal(risk.blocked, 1);
  } finally { await backend.stop(); }
});

test('an unknown core send pauses subsequent changes while allowing queries', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'unknown-send', { safety: { ...fastSafety, unknownCooldownMs: 60000 } });
  try {
    await backend.start(); await until(() => backend.status().online);
    await assert.rejects(backend.send('private', '10002', [{ type: 'text', data: { text: 'first' } }], {}), { code: 'OUTCOME_UNKNOWN' });
    await assert.rejects(backend.send('private', '10002', [{ type: 'text', data: { text: 'second' } }], {}), { code: 'MUTATION_COOLDOWN' });
    assert.deepEqual(await backend.friends(), []);
  } finally { await backend.stop(); }
});

// `safety: null` leaves the block out of the configuration, so the worker runs on
// the real defaults: every login and send limit is off since 2026-12-05.
test('worker sends identical messages back to back when no limit is configured', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'online', { safety: null });
  const message = [{ type: 'text', data: { text: 'twice on purpose' } }];
  try {
    await backend.start(); await until(() => backend.status().online);
    const first = await backend.send('private', '10002', message, {});
    const second = await backend.send('private', '10002', message, {}); // not refused as a duplicate
    assert.ok(first, 'the first identical send reached the core'); assert.ok(second, 'the second was not refused as a duplicate');
    assert.equal(backend.status().neoluna.account_safety.policy.duplicateWindowMs, 0);
    assert.equal(backend.status().neoluna.account_safety.policy.mutationMinIntervalMs, 0);
  } finally { await backend.stop(); }
});

test('worker restarts right after a kick when no cooldown is configured', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'offline-login', { safety: null });
  await backend.start(); await until(() => backend.status().neoluna.terminal_failure === 'ACCOUNT_OFFLINE'); await backend.stop();
  const next = backendFor(t, 'online', { directory, safety: null }).backend;
  try {
    await next.start(); await until(() => next.status().online);
    assert.equal(next.status().neoluna.terminal_failure ?? null, null);
    assert.ok(next.status().neoluna.account_safety.offline_count_24h >= 1, 'the kick is still counted for reports');
  } finally { await next.stop(); }
});

test('worker restart during an offline cooldown stops before generating a QR', { timeout: 10000 }, async t => {
  const safety = { ...fastSafety, offlineCooldownMs: 60000, maxOfflineCooldownMs: 60000 };
  const { directory, backend } = backendFor(t, 'offline-login', { safety });
  await backend.start(); await until(() => backend.status().neoluna.terminal_failure === 'ACCOUNT_OFFLINE'); await backend.stop();
  const next = backendFor(t, 'online', { directory, safety }).backend;
  try {
    await assert.rejects(next.start(), /LOGIN_COOLDOWN/);
    assert.equal(next.status().neoluna.terminal_failure, 'LOGIN_COOLDOWN');
    assert.equal(existsSync(join(directory, 'login-qr.png')), false);
  } finally { await next.stop(); }
});
for (const [mode, failure] of [['timeout', 'LOGIN_TIMEOUT'], ['cancel', 'QR_CANCELLED'], ['signer-fail', 'SIGNER_INVALID_REQUEST'],
  ['expired-race', 'QR_EXPIRED'], ['cancel-race', 'QR_CANCELLED'], ['private-failure', 'LOGIN_FAILED']]) {
  test(`worker ${mode} terminates login and removes the generated QR`, { timeout: 10000 }, async t => {
    const { directory, backend } = backendFor(t, mode);
    try {
      await backend.start(); await until(() => backend.status().neoluna.last_failure === failure);
      await backend.stop();
      assert.equal(backend.status().online, false); assert.equal(existsSync(join(directory, 'login-qr.png')), false);
    } finally { await backend.stop(); }
  });
}

test('confirmed offline during login terminates the worker without flushing unconfirmed messages', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'offline-login'), messages = [], states = [], diagnostics = [];
  backend.on('message', message => messages.push(message)); backend.on('state', state => states.push(state));
  backend.on('diagnostic', d => diagnostics.push(d.code));
  try {
    await backend.start(); await until(() => backend.status().neoluna.terminal_failure === 'ACCOUNT_OFFLINE');
    await backend.exited;
    assert.equal(backend.status().online, false); assert.ok(!states.includes('online'));
    assert.deepEqual(messages, []); assert.equal(existsSync(join(directory, 'login-qr.png')), false);
    // The server's reason text goes to the account directory only; the log receives its category.
    assert.ok(diagnostics.includes('KICKED_REASON_UNCLASSIFIED')); assert.equal(diagnostics.includes('private account reason'), false);
    const saved = JSON.parse(readFileSync(join(directory, 'last-offline.json'), 'utf8'));
    assert.deepEqual([saved.category, saved.reason], ['KICKED_REASON_UNCLASSIFIED', 'private account reason']);
    assert.ok(Number.isInteger(saved.time));
    const lock = new InstanceLock(directory, 'protocol'); lock.close();
  } finally { await backend.stop(); }
});

for (const mode of ['offline-query', 'offline-send']) {
  test(`confirmed ${mode} terminates the actual worker and settles in-flight calls`, { timeout: 10000 }, async t => {
    const { directory, backend } = backendFor(t, mode);
    const store = new Store(':memory:', 'acidify:10001'), actions = new Actions(backend, store);
    try {
      await backend.start(); await until(() => backend.status().online);
      if (mode === 'offline-query') {
        const response = await actions.handle({ action: 'send_private_msg', params: { user_id: 10002, message: 'acknowledged first' } });
        assert.equal(response.status, 'ok');
        await assert.rejects(backend.friends(), { code: 'OUTCOME_UNKNOWN' });
        assert.equal(store.db.prepare('SELECT state FROM actions').get().state, 'succeeded');
        assert.equal(store.getMessage(response.data.message_id).message[0].data.text, 'acknowledged first');
      }
      else {
        const response = await actions.handle({ action: 'send_private_msg', params: { user_id: 10002, message: 'hi' }, echo: 'send' });
        assert.equal(response.wording, 'OUTCOME_UNKNOWN'); assert.equal(response.echo, 'send');
        assert.equal(store.db.prepare('SELECT state FROM actions').get().state, 'unknown');
        assert.equal(store.db.prepare('SELECT COUNT(*) n FROM messages').get().n, 0);
      }
      await backend.exited;
      assert.equal(backend.status().online, false);
      assert.equal(backend.status().neoluna.terminal_failure, 'ACCOUNT_OFFLINE');
      assert.ok(!JSON.stringify(backend.status()).includes('private account reason'));
      assert.throws(() => backend.send('private', '10002', []), { code: 'OFFLINE' });
      const lock = new InstanceLock(directory, 'protocol'); lock.close();
    } finally { await backend.stop(); store.close(); }
  });
}

test('an invalid post-send receipt crosses worker IPC and is journaled as unknown without a message ID', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'bad-send-result');
  const store = new Store(':memory:', 'acidify:10001'), actions = new Actions(backend, store);
  try {
    await backend.start(); await until(() => backend.status().online);
    const response = await actions.handle({ action: 'send_private_msg', params: { user_id: 10002, message: 'hi' } });
    assert.equal(response.wording, 'OUTCOME_UNKNOWN'); assert.equal(response.retcode, 1504); assert.equal(response.data, null);
    assert.equal(store.db.prepare('SELECT state FROM actions').get().state, 'unknown');
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM messages').get().n, 0);
  } finally { await backend.stop(); store.close(); }
});

test('OneBot reports unknown in-flight send, refuses queued sends and stays offline across WS reconnect', { timeout: 15000 }, async t => {
  const { backend } = backendFor(t, 'offline-send'), sockets = [], packets = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server.on('connection', ws => {
    sockets.push(ws); ws.on('message', raw => packets.push(JSON.parse(raw.toString())));
  });
  await once(server, 'listening');
  const store = new Store(':memory:', 'acidify:10001');
  const gateway = new Gateway({ account: '10001', reverseWs: {
    url: `ws://127.0.0.1:${server.address().port}/onebot/v11/ws`, token: 'local-test', heartbeatMs: 50, reconnectMs: 50
  } }, backend, store);
  const send = (ws, echo) => ws.send(JSON.stringify({ action: 'send_private_msg', params: { user_id: 10002, message: echo }, echo }));
  try {
    await gateway.start(); await until(() => backend.status().online && sockets.length === 1);
    send(sockets[0], 'in-flight'); send(sockets[0], 'queued');
    await until(() => packets.some(x => x.echo === 'queued'));
    assert.equal(packets.find(x => x.echo === 'in-flight').wording, 'OUTCOME_UNKNOWN');
    assert.equal(packets.find(x => x.echo === 'queued').wording, 'OFFLINE');
    sockets[0].send(JSON.stringify({ action: 'get_status', echo: 'offline-status' }));
    await until(() => packets.some(x => x.echo === 'offline-status'));
    const status = packets.find(x => x.echo === 'offline-status').data;
    assert.equal(status.online, false); assert.equal(status.good, false);
    assert.equal(status.neoluna.transport_connected, true);
    assert.equal(status.neoluna.terminal_failure, 'ACCOUNT_OFFLINE');
    await until(() => packets.some(x => x.meta_event_type === 'heartbeat' && x.status.neoluna.terminal_failure === 'ACCOUNT_OFFLINE'));
    assert.equal(packets.find(x => x.meta_event_type === 'heartbeat' && x.status.neoluna.terminal_failure).status.online, false);
    sockets[0].terminate(); await until(() => sockets.length === 2);
    send(sockets[1], 'after-reconnect');
    await until(() => packets.some(x => x.echo === 'after-reconnect'));
    assert.equal(packets.find(x => x.echo === 'after-reconnect').wording, 'OFFLINE');
    assert.deepEqual(store.db.prepare('SELECT state FROM actions').all().map(x => x.state), ['unknown']);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM messages').get().n, 1); // Only the fixture's pre-login incoming event.
  } finally {
    await gateway.stop(); for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve)); store.close();
  }
});

test('real worker and OneBot WS deliver requests, approve once, change a group and deliver notices', { timeout: 15000 }, async t => {
  const { backend } = backendFor(t, 'features'), sockets = [], packets = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server.on('connection', ws => { sockets.push(ws); ws.on('message', raw => packets.push(JSON.parse(raw.toString()))); });
  await once(server, 'listening');
  const store = new Store(':memory:', 'acidify:10001');
  const gateway = new Gateway({ account: '10001', reverseWs: { url: `ws://127.0.0.1:${server.address().port}/`, token: 'test', heartbeatMs: 1000, reconnectMs: 1000 } }, backend, store);
  let seq = 0;
  const call = async (action, params = {}) => {
    const echo = ++seq; sockets[0].send(JSON.stringify({ action, params, echo }));
    await until(() => packets.some(x => x.echo === echo)); return packets.find(x => x.echo === echo);
  };
  try {
    await gateway.start(); await until(() => packets.filter(x => x.post_type === 'request').length === 2);
    const friend = packets.find(x => x.request_type === 'friend'), group = packets.find(x => x.request_type === 'group');
    assert.equal(friend.user_id, 10002); assert.equal(group.group_id, 20001); assert.equal(group.sub_type, 'add');
    assert.equal((await call('set_friend_add_request', { flag: friend.flag })).status, 'ok');
    assert.equal((await call('set_friend_add_request', { flag: friend.flag })).wording, 'REQUEST_NOT_PENDING');
    assert.equal((await call('set_group_add_request', { flag: group.flag, sub_type: 'add', approve: false, reason: 'test' })).status, 'ok');
    assert.equal((await call('get_friend_list')).data[0].remark, '2');
    assert.equal((await call('set_group_name', { group_id: 20001, group_name: 'after' })).status, 'ok');
    assert.equal((await call('get_group_info', { group_id: 20001 })).data.group_name, 'after');
    assert.equal((await call('set_group_ban', { group_id: 20001, user_id: 10002, duration: 30 })).status, 'ok');
    await until(() => packets.some(x => x.notice_type === 'group_ban'));
    assert.equal(packets.find(x => x.notice_type === 'group_ban').duration, 30);
    assert.ok((await call('neoluna_get_actions')).data.actions.some(x => x.action === 'upload_group_file'));
  } finally {
    await gateway.stop(); for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve)); store.close();
  }
});

test('worker records emitted requests and cache absorption in traffic.json', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'online');
  try {
    await backend.start();
    await until(() => backend.status().online);
    await backend.invoke('get_group_info', { group_id: '20001', no_cache: false });
    await backend.invoke('get_group_info', { group_id: '20001', no_cache: false });
    await backend.invoke('get_group_info', { group_id: '20001', no_cache: true });
  } finally { await backend.stop(); }
  // The snapshot is written on stop as well as on a timer, so the counters
  // survive a normal shutdown and a cache hit is visible next to the requests.
  const traffic = JSON.parse(readFileSync(join(directory, 'traffic.json'), 'utf8'));
  assert.equal(traffic.total, 3);
  assert.equal(traffic.by_action.get_group_info, 3);
  assert.equal(traffic.by_family.lists, 3);
  assert.equal(traffic.cache.hits, 1);
  assert.equal(traffic.cache.misses, 2);
  // A clean stop is recorded too, so a later report can separate "the operator
  // shut it down" from "the server cut the session".
  const history = readFileSync(join(directory, 'offline-history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(history.at(-1).category, 'PLANNED_STOP');
  assert.ok(Number.isFinite(history.at(-1).online_ms));
  // The rule that produced this session's packets travels with the row, so a
  // report can count kicks per scope without reading the snapshot.
  assert.equal(history.at(-1).signing.scope, 'ALL_COMMANDS');
  assert.deepEqual(Object.keys(history.at(-1).signing).sort(),
    ['explicit_unsigned', 'profile', 'protocol_version', 'scope']);
});

test('#nl is answered locally and never forwarded to the OneBot application', { timeout: 15000 }, async t => {
  const directory = temporary(t);
  const sendLog = join(directory, 'sent.txt');
  const { backend } = backendFor(t, 'status-command', { directory, sendLog });
  const forwarded = [];
  backend.on('message', message => forwarded.push(message));
  try {
    await backend.start();
    await until(() => backend.status().online, 10000);
    // The stub injects the #nl message inside this call, which can only happen
    // once the worker is online — no timer race.
    await backend.loginInfo();
    await until(() => existsSync(sendLog) && readFileSync(sendLog, 'utf8').includes('Neoluna 状态'), 10000);
    await backend.stop();
    const reply = readFileSync(sendLog, 'utf8');
    assert.match(reply, /^Neoluna 状态\n/);
    assert.match(reply, /\n版本: \d+\.\d+\.\d+\n/);
    assert.match(reply, /\n平台: /);
    assert.match(reply, /\n运行时长: \d+ 分钟 \d{2} 秒$/);
    assert.ok(!forwarded.some(m => m.message?.some(s => s.data?.text === '#nl')),
      'the command must not reach the application, or it would answer twice');
  } finally { await backend.stop(); }
});

test('an empty kick push is recorded as no-text instead of a classification failure', { timeout: 10000 }, async t => {
  const { directory, backend } = backendFor(t, 'offline-no-text');
  try {
    await backend.start();
    await until(() => backend.status().online);
    await backend.friends().catch(() => {});
    await backend.exited;
    const saved = JSON.parse(readFileSync(join(directory, 'last-offline.json'), 'utf8'));
    assert.equal(saved.category, 'KICKED_NO_TEXT');
    assert.equal(saved.reason, '');
    assert.equal(saved.push ?? null, null);
    const history = readFileSync(join(directory, 'offline-history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(history.at(-1).category, 'KICKED_NO_TEXT');
  } finally { await backend.stop(); }
});

test('a forced offline reaches the application as a bot_offline notice', { timeout: 10000 }, async t => {
  const { backend } = backendFor(t, 'offline-query');
  const events = [];
  backend.on('event', event => events.push(event));
  try {
    await backend.start();
    await until(() => backend.status().online, 8000);
    // This stub mode fires the account-offline callback from inside getFriends.
    await backend.friends().catch(() => {});
    await until(() => events.some(e => e.body?.notice_type === 'bot_offline'), 8000);
    const notice = events.find(e => e.body?.notice_type === 'bot_offline').body;
    assert.equal(notice.post_type, 'notice');
    assert.equal(notice.tag, 'KICKED_REASON_UNCLASSIFIED', 'the category is the machine-readable tag');
    assert.ok(Number.isInteger(notice.time) && notice.time > 0);
    assert.ok(typeof notice.message === 'string' && notice.message.length > 0);
    assert.ok(!JSON.stringify(notice).includes('private account reason'),
      "the server's raw text must not be forwarded to the application");
  } finally { await backend.stop(); }
});
