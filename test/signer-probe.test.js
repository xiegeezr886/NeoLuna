import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '@acidify/core';
import { temporary } from './helpers.js';

async function setup(t, format = 'legacy') {
  const directory = temporary(t), requests = [];
  let response = format === 'lagrange-v2' ? { code: 0, value: { sec_sign: 'abcd', sec_token: '', sec_extra: '' } } :
    { ...(format === 'legacy' ? { version: '3.2.19-39038' } : {}), value: { sign: 'abcd', token: '', extra: '' } };
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push({ body: JSON.parse(Buffer.concat(chunks)), auth: req.headers.authorization });
    res.end(JSON.stringify(response));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const configPath = join(directory, 'signer.json'), fixturePath = join(directory, 'fixture.json');
  writeFileSync(join(directory, 'appinfo.json'), core.AppInfo.Bundled.Linux_39038.toJson());
  const configuration = { appInfoPath: 'appinfo.json', signer: { url: `http://127.0.0.1:${server.address().port}/`,
    format, protocolVersion: '3.2.19-39038', timeoutMs: 1000, unsignedCommands: [], tokenEnv: 'NEOLUNA_PROBE_TEST_TOKEN',
    ...(format === 'lagrange-v2' ? { qua: 'V1_LNX_NQ_3.2.19_39038_GW_B' } : {}) } };
  writeFileSync(configPath, JSON.stringify(configuration));
  const fixture = { command: 'MessageSvc.PbSendMsg', seq: 8, body: '0001ff',
    ...(format === 'lagrange-v2' ? { uin: '10001', guid: '0123456789abcdef0123456789abcdef' } : {}) };
  writeFileSync(fixturePath, JSON.stringify(fixture));
  const before = readdirSync(directory);
  async function run(...args) {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/probe-signer.js', import.meta.url)), '--config', configPath, ...args],
      { windowsHide: true, env: { ...process.env, NEOLUNA_PROBE_TEST_TOKEN: 'private-probe-token' } });
    const closed = once(child, 'close');
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed; });
    let output = '', errors = '';
    child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { errors += b; });
    const [code] = await closed;
    assert.ok(!output.includes('private-') && !errors.includes('private-'));
    assert.deepEqual(readdirSync(directory), before, 'probe must not create session databases or runtime files');
    const report = JSON.parse(output);
    assert.equal(report.qq_login, 'NOT_STARTED'); assert.equal(report.signature_validity, 'NOT_TESTED');
    return { code, report };
  }
  return { directory, configPath, configuration, fixturePath, fixture, requests, run, setResponse: v => { response = v; } };
}

test('standalone probe defaults offline and requires an explicit fixture for HTTP', { timeout: 10000 }, async t => {
  const s = await setup(t);
  const dry = await s.run('--fixture', s.fixturePath);
  assert.equal(dry.code, 0); assert.equal(dry.report.result, 'OFFLINE_CHECK_PASSED'); assert.equal(dry.report.network_started, false);
  const missing = await s.run('--request');
  assert.equal(missing.code, 1); assert.equal(missing.report.result, 'PROBE_FIXTURE_REQUIRED');
  assert.equal(s.requests.length, 0);
});

for (const format of ['legacy', 'signserver', 'lagrange-v2']) {
  test(`standalone ${format} probe checks the real loopback HTTP contract without login or leaking material`, { timeout: 10000 }, async t => {
    const s = await setup(t, format);
    const { code, report } = await s.run('--request', '--fixture', s.fixturePath);
    assert.equal(code, 0); assert.equal(report.result, 'CONTRACT_PASSED'); assert.equal(report.network_started, true);
    assert.equal(report.version_evidence, format === 'legacy' ? 'MATCHING_RESPONSE_DECLARATION' : 'CONFIGURATION_ONLY');
    assert.equal(report.signature_bytes, 2); assert.equal(s.requests.length, 1);
    // Round-4: the pinned module carries no signer context under a bare dlopen,
    // so token/extra stay empty and the probe says so instead of leaving blanks.
    assert.equal(report.token_bytes, 0); assert.equal(report.extra_bytes, 0);
    assert.equal(report.signer_context, 'NO_CONTEXT_EXPECTED_FOR_PINNED_MODULE');
    assert.equal(s.requests[0].auth, 'Bearer private-probe-token');
    assert.ok(!JSON.stringify(report).includes(s.fixture.body));
    assert.ok(!JSON.stringify(report).includes('abcd'));
    assert.deepEqual(s.requests[0].body, format === 'lagrange-v2' ? { ...s.fixture, uin: 10001, qua: s.configuration.signer.qua } :
      { cmd: s.fixture.command, seq: s.fixture.seq, src: s.fixture.body });
  });
}

test('a signer that returns token or extra is reported as an unexpected signer context', { timeout: 10000 }, async t => {
  const s = await setup(t);
  s.setResponse({ version: '3.2.19-39038', value: { sign: 'abcd', token: 'ffee', extra: '' } });
  const { code, report } = await s.run('--request', '--fixture', s.fixturePath);
  assert.equal(code, 0); assert.equal(report.result, 'CONTRACT_PASSED');
  assert.equal(report.signature_bytes, 2);
  assert.equal(report.token_bytes, 2); assert.equal(report.extra_bytes, 0);
  assert.equal(report.signer_context, 'UNEXPECTED_TOKEN_OR_EXTRA');
  // The lengths are reported; the material itself never is.
  assert.ok(!JSON.stringify(report).includes('ffee'));
});

test('probe reports missing version precisely and never treats explicit unsigned commands as a service check', { timeout: 10000 }, async t => {
  const s = await setup(t);
  s.setResponse({ value: { sign: 'aa', token: '', extra: '' } });
  const missing = await s.run('--request', '--fixture', s.fixturePath);
  assert.equal(missing.code, 1); assert.equal(missing.report.result, 'SIGNER_VERSION_MISSING');
  s.configuration.signer.unsignedCommands = ['ping']; writeFileSync(s.configPath, JSON.stringify(s.configuration));
  writeFileSync(s.fixturePath, JSON.stringify({ ...s.fixture, command: 'ping' }));
  const skipped = await s.run('--request', '--fixture', s.fixturePath);
  assert.equal(skipped.code, 1); assert.equal(skipped.report.result, 'SKIPPED_UNSIGNED_COMMAND');
  assert.equal(skipped.report.network_started, false); assert.equal(s.requests.length, 1);
});

test('invalid fixture, malformed JSON and protected-command exemptions fail before any network', { timeout: 10000 }, async t => {
  const s = await setup(t, 'lagrange-v2');
  for (const fixture of [{ ...s.fixture, body: '0' }, { ...s.fixture, seq: 2147483648 }, { ...s.fixture, guid: 'abcd' },
    { ...s.fixture, uin: 9007199254740992 }, { ...s.fixture, private_extra: 'private-secret' }]) {
    writeFileSync(s.fixturePath, JSON.stringify(fixture));
    const { code, report } = await s.run('--request', '--fixture', s.fixturePath);
    assert.equal(code, 1); assert.equal(report.result, 'PROBE_FIXTURE_INVALID'); assert.equal(report.network_started, false);
  }
  writeFileSync(s.fixturePath, '{"body":"private-secret" broken');
  assert.equal((await s.run('--request', '--fixture', s.fixturePath)).report.result, 'PROBE_FIXTURE_INVALID');
  s.configuration.signer.unsignedCommands = ['trpc.login.ecdh.EcdhService.SsoNTLoginEasyLogin'];
  writeFileSync(s.configPath, JSON.stringify(s.configuration));
  assert.equal((await s.run('--request', '--fixture', s.fixturePath)).report.result, 'PROBE_CONFIG_INVALID');
  assert.equal(s.requests.length, 0);
});
