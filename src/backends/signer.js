import { writeSync } from 'node:fs';
import { safeNumber, isObject } from '../util.js';
import { isProtectedCommand, validCommand } from './signing-policy.js';
import { SignerError, signerFailureCode, isSignerFailureCode } from './signer-errors.js';

function hex(value, nonEmpty = false) {
  if (typeof value !== 'string' || value.length % 2 || !/^[0-9a-f]*$/i.test(value)) throw new SignerError('SIGNER_INVALID_HEX');
  if (nonEmpty && !value.length) throw new SignerError('SIGNER_EMPTY_SIGNATURE');
  return new Int8Array(Buffer.from(value, 'hex'));
}

export async function requestSignature(config, context, cmd, seq, src, fetcher = fetch) {
  const v2 = config.format === 'lagrange-v2';
  let body;
  try {
    if (!['legacy', 'signserver', 'lagrange-v2'].includes(config.format) || !validCommand(cmd) ||
      !Number.isInteger(seq) || seq < -2147483648 || seq > 2147483647 ||
      !(src instanceof Int8Array || src instanceof Uint8Array) || src.byteLength > 1048576 ||
      !Number.isInteger(config.timeoutMs) || config.timeoutMs < 1 || config.timeoutMs > 60000)
      throw new Error();
    if (config.unsignedCommands.includes(cmd) && !isProtectedCommand(cmd, config.policyPlatform)) return { kind: 'not_required' };
    body = v2 ? { command: cmd, seq, body: Buffer.from(src).toString('hex'),
      uin: safeNumber(context.uin, 'signer account', 1), guid: context.guid, qua: config.qua } :
      { cmd, seq, src: Buffer.from(src).toString('hex') };
    if (v2 && (typeof context.guid !== 'string' || !/^[0-9a-f]{32}$/i.test(context.guid) ||
      typeof config.qua !== 'string' || !config.qua.trim())) throw new Error();
  } catch { throw new SignerError('SIGNER_INVALID_REQUEST'); }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let response, reader;
  try {
    response = await fetcher(config.url, { method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}) },
      body: JSON.stringify(body), signal: controller.signal });
    if (response.status >= 300 && response.status < 400) throw new SignerError('SIGNER_REDIRECT');
    if (!response.ok) throw new SignerError('SIGNER_HTTP_ERROR');
    if (!response.body) throw new SignerError('SIGNER_INVALID_RESPONSE');
    const declaredSize = response.headers.get('content-length');
    if (declaredSize && Number(declaredSize) > 65536) throw new SignerError('SIGNER_RESPONSE_TOO_LARGE');
    reader = response.body.getReader();
    const chunks = []; let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) throw new SignerError('SIGNER_RESPONSE_TOO_LARGE');
      chunks.push(value);
    }
    let result;
    try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new SignerError('SIGNER_INVALID_RESPONSE'); }
    if (!isObject(result)) throw new SignerError('SIGNER_INVALID_RESPONSE');
    if ((v2 && result.code !== 0) || (!v2 && result.code !== undefined && result.code !== 0)) throw new SignerError('SIGNER_REJECTED');
    if (config.format === 'legacy' && typeof result.version !== 'string') throw new SignerError('SIGNER_VERSION_MISSING');
    if (result.version !== undefined && result.version !== config.protocolVersion) throw new SignerError('SIGNER_VERSION_MISMATCH');
    const v = result.value;
    if (!isObject(v)) throw new SignerError('SIGNER_INVALID_RESPONSE');
    return { kind: 'signed', sign: hex(v2 ? v.sec_sign : v.sign, true),
      token: hex(v2 ? v.sec_token : v.token), extra: hex(v2 ? v.sec_extra : v.extra),
      versionEvidence: result.version === undefined ? 'CONFIGURATION_ONLY' : 'MATCHING_RESPONSE_DECLARATION' };
  } catch (error) {
    if (error instanceof SignerError) throw error;
    throw new SignerError(controller.signal.aborted ? 'SIGNER_TIMEOUT' : 'SIGNER_NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
    // Release failing/oversized response streams instead of leaving the connection occupied.
    if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    else if (response?.body) await response.body.cancel().catch(() => {});
  }
}

function terminateSigner(code) {
  // Do not reject into Acidify: it catches signing exceptions and can send unsigned.
  // Exit this isolated process synchronously, before resolving/rejecting the sign promise.
  try { writeSync(2, `NEOLUNA_SIGNER_FATAL:${isSignerFailureCode(code) ? code : 'SIGNER_FAILED'}\n`); } finally { process.exit(70); }
}

export function createSignProvider(core, config, context, { fetcher = fetch, terminate = terminateSigner, onSigned = () => {}, beforeTerminate = () => {} } = {}) {
  return {
    [core.SignProvider.Symbol]: true,
    async sign(cmd, seq, src) {
      try {
        const result = await requestSignature(config, context(), cmd, seq, src, fetcher);
        if (result.kind === 'not_required') return null;
        const signature = new core.SignResult(result.sign, result.token, result.extra);
        onSigned();
        return signature;
      } catch (error) {
        try { beforeTerminate(); } catch { /* Cleanup must never bypass synchronous termination. */ }
        terminate(signerFailureCode(error));
        // If a test double returns, stay pending; never fall through to the core catch block.
        return new Promise(() => {});
      }
    }
  };
}
