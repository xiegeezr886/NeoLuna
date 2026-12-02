import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { inspectUnsignedProfile, verifyCommandCatalog } from '../src/backends/unsigned-profiles.js';

let stage = 'PROFILE_ARGUMENTS_INVALID';
try {
  const { values } = parseArgs({ options: { profile: { type: 'string' }, output: { type: 'string' },
    list: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } } });
  if (values.help) console.log(`Inspect the pinned core offline; no QQ or signer traffic:
  node scripts/inspect-signing-profile.js --list
  node scripts/inspect-signing-profile.js --profile linux-39038-basic
  node scripts/inspect-signing-profile.js --profile linux-46494-basic --output data/profile-review.json
The optional output is a review report, not a gateway config. Existing files are never overwritten.
Choose unsignedProfile explicitly in signer config to enable its finite source-reviewed command list.
Profiles do not provide signing and do not prove that this QQ version can log in.`);
  else {
    if (Boolean(values.profile) === values.list) throw new Error();
    stage = 'PROFILE_AUDIT_FAILED';
    const report = values.list ? { ...verifyCommandCatalog(), network_started: false } : inspectUnsignedProfile(values.profile);
    const output = JSON.stringify(report, null, 2) + '\n';
    if (values.output) {
      stage = 'PROFILE_OUTPUT_FAILED';
      writeFileSync(values.output, output, { flag: 'wx', mode: 0o600 });
      console.log(JSON.stringify({ ok: true, report_written: true, network_started: false }));
    } else console.log(output);
  }
} catch {
  console.log(JSON.stringify({ ok: false, result: stage, network_started: false,
    hint: 'Use --help; check the profile name, pinned core, and a new writable output path.' }));
  process.exitCode = 1;
}
