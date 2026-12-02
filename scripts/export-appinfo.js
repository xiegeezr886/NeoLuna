import { parseArgs } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { AppInfo } from '@acidify/core';

const { values } = parseArgs({ options: { profile: { type: 'string' }, output: { type: 'string', default: 'data/acidify/appinfo.json' } } });
const profiles = { 'linux-39038': () => AppInfo.Bundled.Linux_39038, 'linux-46494': () => AppInfo.Bundled.Linux_46494 };
if (!Object.hasOwn(profiles, values.profile ?? '')) {
  console.error('Choose an explicit profile matching your signer: --profile linux-39038 or --profile linux-46494');
  process.exitCode = 1;
} else {
  const path = resolve(values.output), app = profiles[values.profile]();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(JSON.parse(app.toJson()), null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`Exported ${app.currentVersion} to ${path}. This does not verify signer compatibility.`);
}
