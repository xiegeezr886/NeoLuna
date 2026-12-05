import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import catalog from '../src/backends/command-catalog.json' with { type: 'json' };
import { inspectUnsignedProfile, verifyCommandCatalog } from '../src/backends/unsigned-profiles.js';
import { isProtectedCommand, officialListSigns, officialSignListReport } from '../src/backends/signing-policy.js';

let stage = 'PROFILE_ARGUMENTS_INVALID';
try {
  const { values } = parseArgs({ options: { profile: { type: 'string' }, output: { type: 'string' },
    list: { type: 'boolean', default: false }, 'official-list': { type: 'boolean', default: false }, help: { type: 'boolean', default: false } } });
  if (values.help) console.log(`Inspect the pinned core offline; no QQ or signer traffic:
  node scripts/inspect-signing-profile.js --list
  node scripts/inspect-signing-profile.js --profile linux-39038-basic
  node scripts/inspect-signing-profile.js --profile linux-46494-basic --output data/profile-review.json
  node scripts/inspect-signing-profile.js --official-list
The optional output is a review report, not a gateway config. Existing files are never overwritten.
Choose unsignedProfile explicitly in signer config to enable its finite source-reviewed command list.
--official-list shows the official client's own engine command lists and what signer signScope
OFFICIAL_ENGINE_LIST would decide for each catalogued service; it is static evidence, not a live result.
Profiles do not provide signing and do not prove that this QQ version can log in.`);
  else {
    // parseArgs keeps the declared spelling; there is no camelCase mapping.
    const officialList = values['official-list'];
    if ([values.profile, values.list, officialList].filter(Boolean).length !== 1) throw new Error();
    stage = 'PROFILE_AUDIT_FAILED';
    const report = officialList
      ? { ...verifyCommandCatalog(), network_started: false, official_engine_list: officialSignListReport(),
        scope: 'OFFICIAL_ENGINE_LIST', live_verified: false,
        note: 'Commands outside every official list would be sent unsigned. The lists are what the official engine constructs, but the code that consults them was not located: the set is never queried, and the module only does string-key membership tests on an ordered set at two sites.',
        services: catalog.services.map(s => ({ service: s.symbol, command: s.command, purpose: s.purpose,
          decision: isProtectedCommand(s.command, 'linux') || officialListSigns(s.command) ? 'SIGNATURE_REQUIRED' : 'UNSIGNED_BY_OFFICIAL_ENGINE_LIST' })) }
      : values.list ? { ...verifyCommandCatalog(), network_started: false } : inspectUnsignedProfile(values.profile);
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
