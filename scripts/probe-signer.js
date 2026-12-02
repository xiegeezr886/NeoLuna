import { parseArgs } from 'node:util';
import { loadSignerConfig } from '../src/config.js';
import { readSignerFixture, probeSigner } from '../src/signer-probe.js';

const help = `Offline check (no HTTP):
  node scripts/probe-signer.js --config config.signer.local.json
Explicit request using a caller-supplied signing fixture:
  node scripts/probe-signer.js --config config.signer.local.json --fixture data/signer-fixture.json --request
The config contains appInfoPath and signer, as in config.signer.example.json.
The fixture contains command, seq, body (hex); v2 also requires uin and guid (32 hex digits).
This tool never starts QQ login, a protocol worker, or OneBot networking.
CONTRACT_PASSED does not prove the signature is valid or accepted by QQ.`;

let stage = 'PROBE_ARGUMENTS_INVALID';
try {
  const { values } = parseArgs({ options: { config: { type: 'string' }, fixture: { type: 'string' },
    request: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } } });
  if (values.help) console.log(help);
  else {
    stage = 'PROBE_CONFIG_INVALID';
    if (!values.config) throw new Error();
    const acidify = loadSignerConfig(values.config);
    stage = 'PROBE_FIXTURE_INVALID';
    const fixture = values.fixture ? readSignerFixture(values.fixture, acidify.signer.format) : undefined;
    stage = 'PROBE_PREFLIGHT_FAILED';
    const report = await probeSigner(acidify, { fixture, request: values.request });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  }
} catch {
  // Do not echo paths, arguments, environment values or parser excerpts from local secrets.
  console.log(JSON.stringify({ ok: false, result: stage, network_started: false,
    qq_login: 'NOT_STARTED', signature_validity: 'NOT_TESTED', hint: 'Use --help and check the input format for this stage.' }, null, 2));
  process.exitCode = 1;
}
