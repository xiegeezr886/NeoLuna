import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { requestSignature } from '../src/backends/signer.js';
// The expected identity comes from the local, hash-verified module copy that was
// packaged into the VM. It is an expectation for the service, not a trust anchor:
// the service independently selects the same pinned profile from module.json.
const { values } = parseArgs({ options: { sample: { type: 'boolean', default: false },
  version: { type: 'string' } } });
const token = readFileSync(new URL('../data/signer-env/signer.token', import.meta.url), 'utf8').trim();
if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid local signer token');
// Default to the build that was last packaged for the VM, not to a constant that
// silently drifts out of step with what the service actually loaded.
const active = values.version ?? JSON.parse(readFileSync(new URL('../data/signer-env/active-module.json', import.meta.url), 'utf8')).version;
values.version = active;
const manifest = JSON.parse(readFileSync(new URL(`../data/signer-env/module-${active}/module.json`, import.meta.url), 'utf8'));
if (manifest.version !== active) throw new Error('Module manifest version does not match the selected build');
const headers = { Authorization: `Bearer ${token}` };
try {
  const unauthorized = await fetch('http://127.0.0.1:18081/health', { signal: AbortSignal.timeout(5000) });
  if (unauthorized.status !== 401) throw new Error('Signer authentication check failed');
  const response = await fetch('http://127.0.0.1:18081/health', { headers, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Signer health check failed');
  const health = await response.json();
  if (health.ready !== true || health.version !== values.version || health.module_sha256 !== manifest.sha256)
    throw new Error('Unexpected signer identity');
  const report = { result: 'LOCAL_SIGNER_READY', authenticated: true, protocol_version: health.version,
    module_sha256: health.module_sha256, entry_offset: manifest.offset, qq_login: 'NOT_STARTED', signature_validity: 'NOT_VERIFIED_WITH_QQ' };
  if (values.sample) {
    // Synthetic bytes are only sent to our local signer, never to QQ.
    const result = await requestSignature({ url: 'http://127.0.0.1:18081/', format: 'legacy',
      protocolVersion: values.version, policyPlatform: 'linux', timeoutMs: 5000, unsignedCommands: [], token },
    {}, 'wtlogin.trans_emp', 1, new Uint8Array([1, 2, 3, 4]));
    report.result = 'LOCAL_SIGNER_CONTRACT_PASSED';
    report.sample = { command: 'wtlogin.trans_emp', signature_bytes: result.sign.length,
      token_bytes: result.token.length, extra_bytes: result.extra.length };
    writeFileSync(new URL('../data/signer-env/contract.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(`LOCAL_SIGNER_CHECK_FAILED: ${error.code ?? 'UNAVAILABLE_OR_INVALID'}`);
  process.exitCode = 1;
}
