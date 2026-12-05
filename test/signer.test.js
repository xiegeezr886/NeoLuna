import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as core from '@acidify/core';
import { createSignProvider, requestSignature } from '../src/backends/signer.js';

async function signerServer(t, handler) {
  const server = createServer(handler); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}/custom-sign`;
}
const config = url => ({ url, format: 'legacy', protocolVersion: 'test-version', unsignedCommands: [], timeoutMs: 1000 });
const context = { uin: '10001', guid: '0123456789abcdef0123456789abcdef' };

test('explicit HTTP signer sends exact bytes and returns actual Acidify SignResult', async t => {
  let captured;
  const url = await signerServer(t, async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    captured = { url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) };
    res.end(JSON.stringify({ version: 'test-version', value: { sign: '01ff', token: '', extra: 'a0' } }));
  });
  const provider = createSignProvider(core, { ...config(url), token: 'test-secret' }, () => context);
  const signature = await provider.sign('command', 5, new Int8Array([0, -1]));
  assert.ok(signature instanceof core.SignResult);
  assert.deepEqual([...signature.sign], [1, -1]);
  assert.deepEqual(captured, { url: '/custom-sign', auth: 'Bearer test-secret', body: { cmd: 'command', seq: 5, src: '00ff' } });
});
test('only explicitly configured unsigned commands return not_required without HTTP', async () => {
  const result = await requestSignature({ ...config('http://127.0.0.1:1'), unsignedCommands: ['ping'] }, context, 'ping', 1, new Int8Array(), () => { throw new Error('must not call'); });
  assert.equal(result.kind, 'not_required');
});
test('critical login/send commands cannot bypass signing via the unsigned list', async () => {
  let requested = false;
  await assert.rejects(() => requestSignature({ ...config('http://127.0.0.1:1'), unsignedCommands: ['MessageSvc.PbSendMsg'] }, context,
    'MessageSvc.PbSendMsg', 1, new Int8Array(), () => { requested = true; throw new Error('signing required'); }));
  assert.equal(requested, true);
});
test('v2 uses its exact request and response schema', async t => {
  let captured;
  const url = await signerServer(t, async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    captured = JSON.parse(Buffer.concat(chunks));
    res.end(JSON.stringify({ code: 0, value: { sec_sign: 'aa', sec_token: 'bb', sec_extra: '' } }));
  });
  const result = await requestSignature({ ...config(url), format: 'lagrange-v2', qua: 'explicit-qua' }, context, 'cmd', 10, new Int8Array([1]));
  assert.equal(result.kind, 'signed');
  assert.deepEqual(captured, { command: 'cmd', seq: 10, body: '01', uin: 10001, guid: context.guid, qua: 'explicit-qua' });
  assert.equal(result.versionEvidence, 'CONFIGURATION_ONLY');
});
test('signer failures terminate worker before the core can continue to send', { timeout: 20000 }, async t => {
  const cases = { http: 'SIGNER_HTTP_ERROR', empty: 'SIGNER_EMPTY_SIGNATURE', hex: 'SIGNER_INVALID_HEX',
    version: 'SIGNER_VERSION_MISMATCH', missing_version: 'SIGNER_VERSION_MISSING', redirect: 'SIGNER_REDIRECT',
    timeout: 'SIGNER_TIMEOUT', body_timeout: 'SIGNER_TIMEOUT', malformed: 'SIGNER_INVALID_RESPONSE', oversized: 'SIGNER_RESPONSE_TOO_LARGE' };
  for (const [kind, expected] of Object.entries(cases)) {
    await t.test(kind, async t => {
      const url = await signerServer(t, (req, res) => {
        if (kind === 'timeout') return;
        if (kind === 'body_timeout') { res.writeHead(200); res.flushHeaders(); res.write('{'); return; }
        if (kind === 'http') { res.writeHead(503); res.end(); return; }
        if (kind === 'redirect') { res.writeHead(302, { Location: '/other' }); res.end(); return; }
        if (kind === 'malformed') { res.end('{"secret":"private-response" broken'); return; }
        if (kind === 'oversized') { res.write('x'.repeat(65537)); res.end(); return; }
        res.end(JSON.stringify({ version: kind === 'version' ? 'wrong' : kind === 'missing_version' ? undefined : 'test-version',
          value: { sign: kind === 'empty' ? '' : kind === 'hex' ? 'zz' : 'aa', token: '', extra: '' } }));
      });
      const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/signer-child.js', import.meta.url)), url], { windowsHide: true });
      let output = '', errors = '';
      child.stdout.on('data', x => { output += x; }); child.stderr.on('data', x => { errors += x; });
      const [code] = await once(child, 'close');
      assert.equal(code, 70); assert.equal(output, ''); assert.equal(errors.trim(), `NEOLUNA_SIGNER_FATAL:${expected}`);
    });
  }
});

test('unversioned SignServer responses require explicit format and keep legacy version checks strict', async t => {
  const url = await signerServer(t, (req, res) => res.end(JSON.stringify({ value: { sign: 'aaff', token: '', extra: 'bb' } })));
  await assert.rejects(() => requestSignature(config(url), context, 'cmd', 1, new Int8Array()), { code: 'SIGNER_VERSION_MISSING' });
  const result = await requestSignature({ ...config(url), format: 'signserver' }, context, 'cmd', 1, new Int8Array());
  assert.deepEqual([...result.sign], [-86, -1]); assert.equal(result.versionEvidence, 'CONFIGURATION_ONLY');
});

test('v2 rejects unsuccessful replies, wrong declared version and malformed schema without echoing response data', async () => {
  const c = { ...config('http://127.0.0.1:1/'), format: 'lagrange-v2', qua: 'explicit-qua' };
  for (const [value, code] of [
    [{ code: 123, message: 'private-response' }, 'SIGNER_REJECTED'],
    [{ code: 0, version: 'private-version', value: {} }, 'SIGNER_VERSION_MISMATCH'],
    [{ code: 0, value: { sec_sign: '', sec_token: '', sec_extra: '' } }, 'SIGNER_EMPTY_SIGNATURE'],
    [null, 'SIGNER_INVALID_RESPONSE'],
    [{ code: 0, value: [] }, 'SIGNER_INVALID_RESPONSE'],
    [{ code: 0, value: { sec_sign: 'aa', sec_token: 'x', sec_extra: '' } }, 'SIGNER_INVALID_HEX']
  ]) {
    await assert.rejects(() => requestSignature(c, context, 'cmd', 1, new Int8Array(), async () => new Response(JSON.stringify(value))),
      error => error.code === code && !error.message.includes('private-'));
  }
});

test('redirects never forward the signing packet or bearer token to the destination', async t => {
  let destinationHits = 0;
  const destination = await signerServer(t, (req, res) => { destinationHits++; res.end('{}'); });
  const url = await signerServer(t, (req, res) => { res.writeHead(307, { Location: destination }); res.end(); });
  await assert.rejects(() => requestSignature({ ...config(url), token: 'private-token' }, context, 'cmd', 1, new Int8Array()), { code: 'SIGNER_REDIRECT' });
  assert.equal(destinationHits, 0);
});

test('invalid inputs fail before HTTP and transport failures redact their raw messages', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; throw new Error('private-url-and-token'); };
  const c = config('http://127.0.0.1:1');
  for (const [cmd, seq, bytes] of [['bad\ncommand', 1, new Int8Array()], ['cmd', 2147483648, new Int8Array()], ['cmd', 1, new Int8Array(1048577)]])
    await assert.rejects(() => requestSignature(c, context, cmd, seq, bytes, fetcher), { code: 'SIGNER_INVALID_REQUEST' });
  await assert.rejects(() => requestSignature({ ...c, format: 'lagrange-v2', qua: 'x' }, { ...context, guid: 'abcd' }, 'cmd', 1, new Int8Array(), fetcher), { code: 'SIGNER_INVALID_REQUEST' });
  assert.equal(calls, 0);
  await assert.rejects(() => requestSignature(c, context, 'unknown.command', 1, new Int8Array(), fetcher),
    error => error.code === 'SIGNER_NETWORK_ERROR' && !error.message.includes('private-'));
  assert.equal(calls, 1);
});

test('all pinned protected commands resist direct unsigned overrides, including new login and Mac-only commands', async () => {
  let calls = 0;
  const commands = ['trpc.login.ecdh.EcdhService.SsoNTLoginEasyLogin', 'AvatarInfoSvr.QQHeadUrlReq'];
  for (const cmd of commands) {
    await assert.rejects(() => requestSignature({ ...config('http://127.0.0.1:1'), unsignedCommands: [cmd] }, context,
      cmd, 1, new Int8Array(), async () => { calls++; throw new Error(); }), { code: 'SIGNER_NETWORK_ERROR' });
  }
  assert.equal(calls, commands.length);
});

test('the official engine list scope signs only listed commands and keeps required ones signed', async () => {
  const requested = [];
  const fetcher = async (url, init) => { requested.push(JSON.parse(init.body).cmd); throw new Error('offline test transport'); };
  const scoped = { ...config('http://127.0.0.1:1'), policyPlatform: 'linux', protocolVersion: '3.2.35-54395', signScope: 'OFFICIAL_ENGINE_LIST' };
  for (const command of ['trpc.qq_new_tech.status_svc.StatusService.UnRegister', 'OidbSvcTrpcTcp.0x11c4_100', 'unreviewed.new.command'])
    assert.equal((await requestSignature(scoped, context, command, 1, new Int8Array(), fetcher)).kind, 'not_required');
  assert.equal(requested.length, 0);
  for (const command of ['OidbSvcTrpcTcp.0x102a_1', 'MessageSvc.PbSendMsg', 'wtlogin.login']) await assert.rejects(() => requestSignature(scoped, context, command, 1, new Int8Array(), fetcher), { code: 'SIGNER_NETWORK_ERROR' });
  // The lists describe one build: for any other version the scope falls back to signing.
  await assert.rejects(() => requestSignature({ ...scoped, protocolVersion: '3.2.19-39038' }, context, 'trpc.qq_new_tech.status_svc.StatusService.UnRegister', 1, new Int8Array(), fetcher), { code: 'SIGNER_NETWORK_ERROR' });
  assert.deepEqual(requested, ['OidbSvcTrpcTcp.0x102a_1', 'MessageSvc.PbSendMsg', 'wtlogin.login', 'trpc.qq_new_tech.status_svc.StatusService.UnRegister']);
});
