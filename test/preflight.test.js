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

function configuration(t) {
  const dir = temporary(t), path = join(dir, 'config.json');
  const c = { backend: 'acidify', account: '10001', dataDir: 'runtime',
    reverseWs: { url: 'ws://127.0.0.1:1/', tokenEnv: 'NEOLUNA_PREFLIGHT_TOKEN' },
    acidify: { appInfoPath: 'appinfo.json', signer: { url: 'http://127.0.0.1:1/', format: 'legacy',
      protocolVersion: '3.2.19-39038', unsignedCommands: [], tokenEnv: 'NEOLUNA_PREFLIGHT_SIGNER' } } };
  writeFileSync(join(dir, 'appinfo.json'), core.AppInfo.Bundled.Linux_39038.toJson());
  writeFileSync(path, JSON.stringify(c));
  process.env.NEOLUNA_PREFLIGHT_TOKEN = 'private-onebot-token'; process.env.NEOLUNA_PREFLIGHT_SIGNER = 'private-signer-token';
  t.after(() => { delete process.env.NEOLUNA_PREFLIGHT_TOKEN; delete process.env.NEOLUNA_PREFLIGHT_SIGNER; });
  return { dir, path, c };
}
test('live configuration preflight constructs actual core offline without creating runtime files or leaking tokens', async t => {
  const { dir, path } = configuration(t);
  const report = await preflight(loadConfig(path, true));
  assert.equal(report.network_started, false); assert.equal(report.live_login, 'NOT_TESTED');
  assert.ok(report.checks.includes('offline_bot_construction')); assert.ok(!JSON.stringify(report).includes('private-'));
  assert.ok(report.checks.includes('signing_policy_fingerprint')); assert.equal(report.signing_policy.protected_commands, 94);
  assert.equal(report.signing_policy.platform, 'linux'); assert.equal(report.signing_policy.known_required_commands, 432);
  assert.equal(existsSync(join(dir, 'runtime')), false);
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
