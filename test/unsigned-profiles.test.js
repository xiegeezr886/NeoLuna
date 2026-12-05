import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as core from '@acidify/core';
import catalog from '../src/backends/command-catalog.json' with { type: 'json' };
import policy from '../src/backends/signing-policy.json' with { type: 'json' };
import official from '../src/backends/official-sign-list.json' with { type: 'json' };
import { inspectUnsignedProfile, resolveUnsignedProfile, verifyCommandCatalog } from '../src/backends/unsigned-profiles.js';
import { loadConfig, loadSignerConfig } from '../src/config.js';
import { requestSignature } from '../src/backends/signer.js';
import { preflight } from '../src/preflight.js';
import { temporary } from './helpers.js';

function setup(t, profile = undefined, bundle = core.AppInfo.Bundled.Linux_39038) {
  const directory = temporary(t), path = join(directory, 'signer.json'), appPath = join(directory, 'appinfo.json');
  const app = JSON.parse(bundle.toJson());
  const c = { appInfoPath: 'appinfo.json', signer: { url: 'http://127.0.0.1:1/', format: 'signserver',
    protocolVersion: app.CurrentVersion, timeoutMs: 1000, unsignedCommands: [], ...(profile ? { unsignedProfile: profile } : {}) } };
  writeFileSync(appPath, JSON.stringify(app));
  const save = () => writeFileSync(path, JSON.stringify(c)); save();
  return { directory, path, appPath, app, c, save };
}

test('reviewed command catalog matches actual compiled constructors and source provenance', () => {
  const report = verifyCommandCatalog();
  assert.equal(report.service_definitions, 18); assert.equal(report.distinct_commands, 16);
  const root = new URL('../research/2026-12-01/phase2/LagrangeDev--acidify/', import.meta.url);
  for (const entry of catalog.services) {
    const content = readFileSync(new URL(entry.source.path, root));
    assert.equal(createHash('sha256').update(content).digest('hex'), entry.source.sha256);
    assert.match(content.toString('utf8').split('\n')[entry.source.line - 1], new RegExp(`\\b${entry.symbol}\\b`));
  }
  for (const evidence of catalog.flowEvidence) {
    const content = readFileSync(new URL(evidence.path, root));
    assert.equal(createHash('sha256').update(content).digest('hex'), evidence.sha256);
    assert.ok(content.toString('utf8').split('\n')[evidence.line - 1].trim());
  }
});

test('both profiles bind the full actual bundled identity and keep the exception list finite', () => {
  for (const [profile, bundle] of [['linux-39038-basic', core.AppInfo.Bundled.Linux_39038], ['linux-46494-basic', core.AppInfo.Bundled.Linux_46494]]) {
    const app = JSON.parse(bundle.toJson());
    const commands = resolveUnsignedProfile(profile, app);
    assert.equal(commands.length, 9);
    assert.ok(commands.includes('trpc.qq_new_tech.status_svc.StatusService.Register'));
    assert.ok(commands.includes('Heartbeat.Alive')); assert.ok(commands.includes('HttpConn.0x6ff_501'));
    for (const required of ['MessageSvc.PbSendMsg', 'wtlogin.login', 'wtlogin.trans_emp', 'OidbSvcTrpcTcp.0x102a_1'])
      assert.ok(!commands.includes(required));
    const report = inspectUnsignedProfile(profile);
    assert.equal(report.live_login, 'NOT_TESTED'); assert.equal(report.network_started, false);
    assert.equal(report.unknown_command_behavior, 'SIGNATURE_REQUIRED');
    assert.equal(report.services.find(s => s.service === 'FetchClientKey').decision, 'SIGNATURE_REQUIRED');
  }
});

test('profile selection is opt-in, reports manual/profile counts and merges only explicit additions', async t => {
  const s = setup(t);
  assert.deepEqual(loadSignerConfig(s.path).signer.unsignedCommands, []);
  s.c.signer.unsignedProfile = 'linux-39038-basic'; s.c.signer.unsignedCommands = ['Heartbeat.Alive', 'audited.custom.command']; s.save();
  const config = loadSignerConfig(s.path);
  assert.equal(config.signer.unsignedCommands.length, 10);
  const report = await preflight({ backend: 'acidify', acidify: config });
  assert.equal(report.signing_policy.unsigned_profile, 'linux-39038-basic');
  assert.equal(report.signing_policy.explicit_unsigned_commands, 2);
  assert.equal(report.signing_policy.profile_unsigned_commands, 9);
  assert.equal(report.signing_policy.effective_unsigned_commands, 10);
  assert.ok(report.checks.includes('unsigned_profile_binding')); assert.ok(report.checks.includes('command_catalog'));
  assert.equal(existsSync(join(s.directory, 'credentials.sqlite')), false);
});

test('changed AppInfo, different platform/version, unknown profiles and protected manual overrides are rejected', t => {
  const s = setup(t, 'linux-39038-basic');
  for (const app of [{ ...s.app, AppId: s.app.AppId + 1 }, { ...s.app, SubAppId: s.app.SubAppId + 1 },
    { ...s.app, Os: 'Mac' }, { ...s.app, unexpected: 'field' }, JSON.parse(core.AppInfo.Bundled.Linux_46494.toJson())]) {
    writeFileSync(s.appPath, JSON.stringify(app)); s.c.signer.protocolVersion = app.CurrentVersion; s.save();
    assert.throws(() => loadSignerConfig(s.path), /exact bundled AppInfo/);
  }
  writeFileSync(s.appPath, JSON.stringify(s.app)); s.c.signer.protocolVersion = s.app.CurrentVersion;
  for (const value of ['unknown', null, false, '__proto__']) {
    s.c.signer.unsignedProfile = value; s.save(); assert.throws(() => loadSignerConfig(s.path), /Unknown unsigned profile/);
  }
  s.c.signer.unsignedProfile = 'linux-39038-basic'; s.c.signer.unsignedCommands = ['OidbSvcTrpcTcp.0x102a_1']; s.save();
  assert.throws(() => loadSignerConfig(s.path), /signing policy/);
});

test('source-reviewed exemptions skip HTTP, while login, client-key, sends and unreviewed commands still require signatures', async t => {
  const s = setup(t, 'linux-39038-basic'), config = loadSignerConfig(s.path).signer;
  let requests = 0;
  const fetcher = async () => { requests++; throw new Error('offline test transport'); };
  for (const command of config.unsignedCommands) {
    const result = await requestSignature(config, {}, command, 1, new Uint8Array(), fetcher);
    assert.equal(result.kind, 'not_required');
  }
  assert.equal(requests, 0);
  const required = ['wtlogin.trans_emp', 'wtlogin.login', 'MessageSvc.PbSendMsg', 'OidbSvcTrpcTcp.0x102a_1',
    'trpc.login.ecdh.EcdhService.SsoKeyExchange', 'unreviewed.new.command', 'Heartbeat.Alive.extra'];
  for (const command of required) await assert.rejects(() => requestSignature(config, {}, command, 1, new Uint8Array(), fetcher), { code: 'SIGNER_NETWORK_ERROR' });
  assert.equal(requests, required.length);
});

test('the pinned official engine list is self-consistent and covers every command the policy requires', () => {
  const signed = new Set(official.signed);
  assert.equal(official.protocolVersion, '3.2.35-54395'); assert.equal(official.liveVerified, false);
  assert.deepEqual(official.lists.map(list => [list.id, ...list.copies.map(copy => copy.commandCount)]), [['A', 98, 98], ['B', 160, 159]]);
  for (const list of official.lists) for (const copy of list.copies) {
    assert.equal(new Set(copy.commands).size, copy.commandCount);
    for (const command of copy.commands) assert.ok(signed.has(command));
  }
  assert.equal(signed.size, 167);
  assert.deepEqual(official.policyCoverage, { platform: 'linux', required: 94, covered: 94, missing: [] });
  // The scope may never drop a required signature, and each list starts with the trpc.o3 group.
  for (const command of policy.linux) assert.ok(signed.has(command));
  assert.deepEqual(official.lists[0].copies[0].commands.slice(0, 5), ['trpc.o3.ecdh_access.EcdhAccess.SsoEstablishShareKey',
    'trpc.o3.ecdh_access.EcdhAccess.SsoSecureAccess', 'trpc.o3.report.Report.SsoReport',
    'trpc.o3.ecdh_access.EcdhAccess.SsoSecureA2Access', 'trpc.o3.ecdh_access.EcdhAccess.SsoSecureA2Establish']);
  for (const command of ['MessageSvc.PbSendMsg', 'OidbSvcTrpcTcp.0x102a_1', 'trpc.login.ecdh.EcdhService.SsoNTLoginRefreshTicket'])
    assert.ok(signed.has(command));
  for (const command of ['trpc.qq_new_tech.status_svc.StatusService.UnRegister', 'trpc.qq_new_tech.status_svc.StatusService.Register',
    'Heartbeat.Alive', 'OidbSvcTrpcTcp.0x9154_1', 'OidbSvcTrpcTcp.0x11c4_100']) assert.ok(!signed.has(command));
});

test('the official engine list scope is opt-in, bound to its build and reported by preflight', async t => {
  const s = setup(t), defaultReport = await preflight({ backend: 'acidify', acidify: loadSignerConfig(s.path) });
  assert.equal(defaultReport.signing_policy.sign_scope, 'ALL_COMMANDS');
  assert.equal(defaultReport.signing_policy.unknown_command_behavior, 'SIGNATURE_REQUIRED');
  assert.equal(defaultReport.signing_policy.official_engine_list.applies_to_protocol, false);
  s.c.signer.signScope = 'OFFICIAL_ENGINE_LIST'; s.save();
  assert.throws(() => loadSignerConfig(s.path), /requires protocolVersion 3\.2\.35-54395/);
  s.c.signer.signScope = 'EVERYTHING'; s.save(); assert.throws(() => loadSignerConfig(s.path), /Unknown signer signScope/);
  s.c.signer.signScope = 'OFFICIAL_ENGINE_LIST';
  const app = JSON.parse(readFileSync(new URL('../docs/verification/appinfo-linux-54395.json', import.meta.url), 'utf8'));
  writeFileSync(s.appPath, JSON.stringify(app)); s.c.signer.protocolVersion = app.CurrentVersion; s.save();
  const config = loadSignerConfig(s.path);
  assert.equal(config.signer.signScope, 'OFFICIAL_ENGINE_LIST'); assert.equal(config.signer.policyPlatform, 'linux');
  const report = await preflight({ backend: 'acidify', acidify: config });
  assert.equal(report.signing_policy.sign_scope, 'OFFICIAL_ENGINE_LIST');
  assert.equal(report.signing_policy.unknown_command_behavior, 'UNSIGNED_UNLESS_IN_OFFICIAL_ENGINE_LIST');
  assert.equal(report.signing_policy.official_engine_list.applies_to_protocol, true);
  assert.equal(report.signing_policy.official_engine_list.live_verified, false);
  assert.ok(report.checks.includes('official_engine_list_scope'));
});

test('gateway config uses the same profile binding as the independent signer config', t => {
  const s = setup(t, 'linux-46494-basic', core.AppInfo.Bundled.Linux_46494);
  const gateway = { backend: 'acidify', account: '10001', dataDir: 'runtime',
    reverseWs: { url: 'ws://127.0.0.1:1', tokenEnv: 'NEOLUNA_PROFILE_TEST_TOKEN' }, acidify: s.c };
  const path = join(s.directory, 'gateway.json'); writeFileSync(path, JSON.stringify(gateway));
  process.env.NEOLUNA_PROFILE_TEST_TOKEN = 'test-only-token'; t.after(() => { delete process.env.NEOLUNA_PROFILE_TEST_TOKEN; });
  assert.deepEqual(loadConfig(path, true).acidify.signer, loadSignerConfig(s.path).signer);
  assert.equal(existsSync(join(s.directory, 'runtime')), false);
});

test('an edited command catalog fails the compiled-constructor audit before use', () => {
  const entry = catalog.services.find(s => s.symbol === 'Alive'), previous = entry.command;
  try { entry.command = 'Unexpected.Alive'; assert.throws(() => verifyCommandCatalog(), /differs from the installed core/); }
  finally { entry.command = previous; }
});

test('offline profile CLI exports a review report, refuses overwrite and rejects unspecified or unknown profiles', { timeout: 10000 }, async t => {
  const directory = temporary(t), output = join(directory, 'report.json');
  const run = async (...args) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/inspect-signing-profile.js', import.meta.url)), ...args], { windowsHide: true });
    const closed = once(child, 'close');
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed; });
    let text = ''; child.stdout.on('data', b => { text += b; }); child.stderr.resume();
    const [code] = await closed; return { code, value: JSON.parse(text) };
  };
  assert.equal((await run('--profile', 'linux-39038-basic', '--output', output)).code, 0);
  const bytes = readFileSync(output);
  assert.equal(JSON.parse(bytes).effective_unsigned_commands.length, 9);
  const repeated = await run('--profile', 'linux-46494-basic', '--output', output);
  assert.equal(repeated.code, 1); assert.equal(repeated.value.result, 'PROFILE_OUTPUT_FAILED');
  assert.deepEqual(readFileSync(output), bytes);
  assert.equal((await run()).value.result, 'PROFILE_ARGUMENTS_INVALID');
  assert.equal((await run('--profile', 'missing-profile')).value.result, 'PROFILE_AUDIT_FAILED');
  const official = await run('--official-list');
  assert.equal(official.code, 0); assert.equal(official.value.official_engine_list.signed_commands, 167);
  assert.equal(official.value.official_engine_list.required_commands_covered, 94);
  assert.equal(official.value.services.find(s => s.service === 'FetchClientKey').decision, 'SIGNATURE_REQUIRED');
  assert.equal(official.value.services.find(s => s.service === 'Alive').decision, 'UNSIGNED_BY_OFFICIAL_ENGINE_LIST');
  assert.equal((await run('--list', '--official-list')).value.result, 'PROFILE_ARGUMENTS_INVALID');
});
