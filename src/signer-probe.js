import { readFileSync, statSync } from 'node:fs';
import { isObject, safeNumber } from './util.js';
import { validCommand } from './backends/signing-policy.js';
import { requestSignature } from './backends/signer.js';
import { signerFailureCode } from './backends/signer-errors.js';
import { preflight } from './preflight.js';

function validateFixture(value, format) {
  if (!isObject(value) || Object.keys(value).some(key => !['command', 'seq', 'body', 'uin', 'guid'].includes(key)) ||
    !validCommand(value.command) || !Number.isInteger(value.seq) || value.seq < -2147483648 || value.seq > 2147483647 ||
    typeof value.body !== 'string' || value.body.length > 2 * 1048576 || value.body.length % 2 || !/^[a-f0-9]*$/i.test(value.body)) throw new Error();
  if (format === 'lagrange-v2') {
    safeNumber(value.uin, 'fixture account', 1);
    if (typeof value.guid !== 'string' || !/^[a-f0-9]{32}$/i.test(value.guid)) throw new Error();
  }
  return value;
}

export function readSignerFixture(path, format) {
  try {
    const limit = 2 * 1048576 + 4096;
    if (statSync(path).size > limit) throw new Error();
    const bytes = readFileSync(path);
    if (bytes.length > limit) throw new Error();
    return validateFixture(JSON.parse(bytes.toString('utf8')), format);
  } catch { throw new Error('Fixture must contain a valid command, int32 seq and hex body; v2 also requires a positive uin and 32-digit hex guid'); }
}

export async function probeSigner(acidify, { fixture, request = false, fetcher = fetch } = {}) {
  const report = { ok: false, mode: request ? 'request' : 'offline', network_started: false,
    qq_login: 'NOT_STARTED', signature_validity: 'NOT_TESTED',
    format: acidify.signer.format, protocol_version: acidify.signer.protocolVersion };
  // This checks the actual pinned core without starting a protocol worker.
  const offline = await preflight({ backend: 'acidify', acidify });
  report.checks = offline.checks.filter(check => check !== 'token_presence');
  report.signing_policy = offline.signing_policy;
  report.response_version_required = acidify.signer.format === 'legacy';
  if (!request) return { ...report, ok: true, result: 'OFFLINE_CHECK_PASSED' };
  if (!fixture) return { ...report, result: 'PROBE_FIXTURE_REQUIRED' };
  try { validateFixture(fixture, acidify.signer.format); }
  catch { return { ...report, result: 'PROBE_FIXTURE_INVALID' }; }
  try {
    const signed = await requestSignature(acidify.signer, { uin: fixture.uin, guid: fixture.guid },
      fixture.command, fixture.seq, Buffer.from(fixture.body, 'hex'), (...args) => {
        report.network_started = true;
        return fetcher(...args);
      });
    if (signed.kind === 'not_required') return { ...report, result: 'SKIPPED_UNSIGNED_COMMAND' };
    // Round-4 static analysis: the pinned module builds a lazily-initialised
    // signer context whose fields no bare-dlopen caller fills, so the token and
    // extra engines have nothing to emit. Reporting the three lengths turns that
    // into something observable: a non-empty token/extra means some context was
    // populated after all, and the operator should know before trusting it.
    return { ...report, ok: true, result: 'CONTRACT_PASSED', version_evidence: signed.versionEvidence,
      signature_bytes: signed.sign.length, token_bytes: signed.token.length, extra_bytes: signed.extra.length,
      signer_context: signed.token.length || signed.extra.length ? 'UNEXPECTED_TOKEN_OR_EXTRA'
        : 'NO_CONTEXT_EXPECTED_FOR_PINNED_MODULE',
      note: 'Transport and response schema passed. No QQ login or cryptographic verification was performed.' };
  } catch (error) { return { ...report, result: signerFailureCode(error) }; }
}
