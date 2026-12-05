import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as core from '@acidify/core';
import { temporary } from '../helpers.js';

export function configuration(t) {
  const dir = temporary(t), path = join(dir, 'config.json');
  const c = { backend: 'acidify', account: '10001', dataDir: 'runtime',
    reverseWs: { url: 'ws://127.0.0.1:1/', tokenEnv: 'NEOLUNA_PREFLIGHT_TOKEN' },
    acidify: { appInfoPath: 'appinfo.json', signer: { url: 'http://127.0.0.1:1/', format: 'legacy',
      protocolVersion: '3.2.19-39038', unsignedCommands: [], tokenEnv: 'NEOLUNA_PREFLIGHT_SIGNER' } } };
  writeFileSync(join(dir, 'appinfo.json'), core.AppInfo.Bundled.Linux_39038.toJson());
  writeFileSync(path, JSON.stringify(c));
  process.env.NEOLUNA_PREFLIGHT_TOKEN = 'private-onebot-token'; process.env.NEOLUNA_PREFLIGHT_SIGNER = 'private-signer-token';
  t.after(() => { delete process.env.NEOLUNA_PREFLIGHT_TOKEN; delete process.env.NEOLUNA_PREFLIGHT_SIGNER; });
  return { dir, path, c };
}
