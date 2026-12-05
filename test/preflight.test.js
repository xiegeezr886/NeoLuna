import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import net from 'node:net';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import * as core from '@acidify/core';
import { loadConfig } from '../src/config.js';
import { preflight } from '../src/preflight.js';
import { temporary } from './helpers.js';

import { configuration } from './fixtures/acidify-config.js';

test('live configuration preflight constructs actual core offline without creating runtime files or leaking tokens', async t => {
  const { dir, path } = configuration(t);
  const report = await preflight(loadConfig(path, true));
  assert.equal(report.network_started, false); assert.equal(report.live_login, 'NOT_TESTED');
  assert.ok(report.checks.includes('offline_bot_construction')); assert.ok(!JSON.stringify(report).includes('private-'));
  assert.ok(report.checks.includes('signing_policy_fingerprint')); assert.equal(report.signing_policy.protected_commands, 94);
  assert.equal(report.signing_policy.platform, 'linux'); assert.equal(report.signing_policy.known_required_commands, 432);
  assert.equal(report.signing_policy.sign_scope, 'ALL_COMMANDS');
  assert.equal(existsSync(join(dir, 'runtime')), false);
});

test('defaults refuse nothing locally: no login or send limit, no risk profile, no lane cooldown or cap', async t => {
  const { path, c } = configuration(t);
  const report = await preflight(loadConfig(path, true));
  assert.equal(report.risk_control.policy.enabled, false);
  assert.equal(report.account_safety.limits, 'off');
  assert.deepEqual(Object.values(report.account_safety.policy).filter(value => value > 0), []);
  assert.equal(report.verification.policy.cooldownMs, 0); assert.equal(report.verification.policy.maxPerDay, 0);
  assert.equal(report.commands.policy.cooldownMs, 0);
  // Each one still exists for an operator who wants it back.
  writeFileSync(path, JSON.stringify({ ...c, acidify: { ...c.acidify, risk: { enabled: true }, safety: { loginsPerHour: 2 } } }));
  const opted = await preflight(loadConfig(path, true));
  assert.equal(opted.risk_control.policy.enabled, true); assert.equal(opted.risk_control.policy.warmupMs, 120000);
  assert.equal(opted.account_safety.limits, 'configured'); assert.equal(opted.account_safety.policy.loginsPerHour, 2);
});

test('preflight reports how a QR reaches the operator and what the host reveals, without showing or playing anything', async t => {
  const { path, c } = configuration(t);
  const report = await preflight(loadConfig(path, true));
  assert.ok(report.checks.includes('qr_alert_policy'));
  assert.deepEqual(report.qr_alert.policy, { open: true, sound: true, remindMs: 30000, console: 'http://127.0.0.1:6712' });
  assert.equal(report.qr_alert.scope, 'operator_desktop');
  // Linux is declared; what the wire shows is the OS running the worker.
  assert.deepEqual(report.transport_platform, { declared: 'linux', worker_host: process.platform,
    tcp_fingerprint_source: 'os_running_the_worker', protocol_bytes_vary_by_host: false });
  const warning = (report.warnings ?? []).join('\n');
  if (process.platform === 'win32') {
    assert.match(warning, /AppInfo declares Linux, but this host is win32/);
    // The advice has to be true: the signer VM would not change the fingerprint.
    assert.match(warning, /user-mode networking, such as the signer VM, keeps the host fingerprint/);
  } else if (process.platform === 'linux') assert.equal(report.warnings, undefined);
  for (const [policy, message] of [[{ remindMs: 4999 }, /qrAlert\.remindMs/], [{ beep: true }, /unknown option/], [{ open: 'yes' }, /qrAlert\.open/]]) {
    c.acidify.qrAlert = policy; writeFileSync(path, JSON.stringify(c));
    assert.throws(() => loadConfig(path, true), message);
  }
});

test('configuration blocks every pinned required-signature command and rejects duplicate or malformed exemptions', t => {
  const { path, c } = configuration(t);
  for (const commands of [['trpc.login.ecdh.EcdhService.SsoNTLoginEasyLogin'], ['MessageSvc.PbSendMsg'], ['ping', 'ping'], ['ping\n']]) {
    c.acidify.signer.unsignedCommands = commands; writeFileSync(path, JSON.stringify(c));
    assert.throws(() => loadConfig(path, true), /signing policy|explicit list/);
  }
});

test('signing policy follows AppInfo platform and cannot be selected with a signer override', t => {
  const { dir, path, c } = configuration(t);
  c.acidify.signer.unsignedCommands = ['AvatarInfoSvr.QQHeadUrlReq']; writeFileSync(path, JSON.stringify(c));
  assert.equal(loadConfig(path, true).acidify.signer.policyPlatform, 'linux');
  writeFileSync(join(dir, 'appinfo.json'), core.AppInfo.Bundled.Mac_52892.toJson());
  c.acidify.signer.protocolVersion = '7.0.1-52892'; writeFileSync(path, JSON.stringify(c));
  assert.throws(() => loadConfig(path, true), /signing policy/);
  c.acidify.signer.policyPlatform = 'linux'; writeFileSync(path, JSON.stringify(c));
  assert.throws(() => loadConfig(path, true), /unknown option/);
});
test('CLI --check accepts live configuration without --live and exits without starting the worker', { timeout: 10000 }, async t => {
  const { dir, path } = configuration(t);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), '--config', path, '--check'], { windowsHide: true });
  let output = '', errors = ''; child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { errors += b; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, errors); assert.equal(JSON.parse(output).network_started, false);
  assert.equal(existsSync(join(dir, 'runtime')), false); assert.ok(!output.includes('private-'));
});
test('preflight rejects incomplete AppInfo before any protocol worker can start', async t => {
  const { dir, path } = configuration(t);
  writeFileSync(join(dir, 'appinfo.json'), '{"CurrentVersion":"3.2.19-39038"}');
  await assert.rejects(() => preflight(loadConfig(path, true)), /incomplete or invalid/);
});
test('configuration rejects typos, excessive waits and control characters with redacted errors', t => {
  const { path, c } = configuration(t);
  const save = x => writeFileSync(path, JSON.stringify(x));
  save({ ...c, reveresWs: {} }); assert.throws(() => loadConfig(path, true), /unknown option/);
  c.acidify.loginTimeoutMs = 900001; save(c); assert.throws(() => loadConfig(path, true), /loginTimeoutMs/);
  c.acidify.loginTimeoutMs = 180000; c.acidify.signer.timeoutMs = 60001; save(c); assert.throws(() => loadConfig(path, true), /Signer timeout/);
  c.acidify.signer.timeoutMs = 1000; save(c);
  process.env.NEOLUNA_PREFLIGHT_TOKEN = 'secret\nheader';
  assert.throws(() => loadConfig(path, true), error => !error.message.includes('secret') && /Token/.test(error.message));
  writeFileSync(path, '{"password":"very-secret" broken');
  assert.throws(() => loadConfig(path, true), error => !error.message.includes('very-secret') && /valid JSON/.test(error.message));
});

test('v2 QUA must match the same AppInfo identity used by the protocol client', t => {
  const { path, c } = configuration(t);
  c.acidify.signer.format = 'lagrange-v2';
  for (const qua of ['V1_LNX_NQ_3.2.26_46494_GW_B', 'V1_MAC_NQ_3.2.19_39038_GW_B']) {
    c.acidify.signer.qua = qua; writeFileSync(path, JSON.stringify(c));
    assert.throws(() => loadConfig(path, true), /qua must match/);
  }
  c.acidify.signer.qua = 'V1_LNX_NQ_3.2.19_39038_GW_B'; writeFileSync(path, JSON.stringify(c));
  assert.equal(loadConfig(path, true).acidify.signer.qua, c.acidify.signer.qua);
});

test('offline actual-core construction schedules no network work, even after event-loop turns', async t => {
  const { path } = configuration(t);
  let attempts = 0;
  const forbidden = () => { attempts++; throw new Error('Network forbidden in offline preflight'); };
  for (const [object, method] of [[net.Socket.prototype, 'connect'], [dns, 'lookup'], [http, 'request'], [https, 'request'],
    [tls, 'connect'], [globalThis, 'fetch']]) t.mock.method(object, method, forbidden);
  const report = await preflight(loadConfig(path, true));
  await delay(30);
  assert.ok(report.checks.includes('cancelled_scope_before_construction'));
  assert.equal(attempts, 0);
  assert.equal(report.network_started, false);
});
