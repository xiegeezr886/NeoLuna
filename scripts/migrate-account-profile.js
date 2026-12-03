import { parseArgs } from 'node:util';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { accountProfileFingerprint } from '../src/account-safety.js';

// The protocol worker refuses to log in when the configured data directory or
// AppInfo no longer matches the profile bound to the account. That guard is what
// stops a restart from silently becoming a second device. This tool is the
// explicit migration it asks for: it rebinds the account to the identity in a
// config, keeps the cooldown state, and backs up the previous file first.
//
// Dry run by default. Nothing is written without --apply.
const { values } = parseArgs({ options: {
  config: { type: 'string' },
  apply: { type: 'boolean', default: false },
  root: { type: 'string' }
} });
if (!values.config) {
  console.error('Usage: node scripts/migrate-account-profile.js --config <config.json> [--apply]');
  process.exitCode = 2;
} else {
  const file = resolve(values.config), root = dirname(file);
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof config.account !== 'string' || !config.account) throw new Error('Config has no account');
  if (!config.acidify || typeof config.acidify.appInfoPath !== 'string')
    throw new Error('Config has no acidify.appInfoPath; this tool only migrates a protocol identity');
  const dataDir = resolve(root, config.dataDir ?? 'data');
  const appInfo = JSON.parse(readFileSync(resolve(root, config.acidify.appInfoPath), 'utf8'));
  const accountRoot = resolve(values.root ?? join(homedir(), '.neoluna', 'accounts'));
  const directory = join(accountRoot, createHash('sha256').update(config.account).digest('hex'));
  const statePath = join(directory, 'safety.sqlite');
  if (!existsSync(statePath)) {
    console.log(`No bound profile for ${config.account} under ${accountRoot}; the next login binds it automatically.`);
  } else {
    const db = new DatabaseSync(statePath);
    let state, row;
    try { row = db.prepare('SELECT body FROM safety WHERE id=1').get(); state = row ? JSON.parse(row.body) : {}; }
    finally { db.close(); }
    let proposedDirectory = dataDir;
    if (values.apply) {
      mkdirSync(dataDir, { recursive: true });
      proposedDirectory = realpathSync(dataDir);
    }
    const proposed = { directory: proposedDirectory, appInfo: accountProfileFingerprint(appInfo) };
    const current = state.profile ?? null;
    const same = current && current.directory === proposed.directory && current.appInfo === proposed.appInfo;
    console.log(`Account             ${config.account}`);
    console.log(`State file          ${statePath}`);
    console.log(`Bound directory     ${current?.directory ?? '(none)'}`);
    console.log(`Proposed directory  ${proposed.directory}`);
    console.log(`Bound AppInfo       ${current?.appInfo ?? '(none)'}`);
    console.log(`Proposed AppInfo    ${proposed.appInfo}  (${config.acidify.appInfoPath})`);
    const now = Date.now();
    for (const key of ['loginNotBefore', 'offlineNotBefore']) {
      const at = state[key];
      if (Number.isFinite(at)) console.log(`${key.padEnd(19)} ${new Date(at).toISOString()}${at > now ? '  (still in the future)' : ''}`);
    }
    if (same) {
      console.log('Result              already bound to this identity; nothing to do');
    } else if (!values.apply) {
      console.log('Result              dry run; re-run with --apply to rebind. Cooldowns and offline history are preserved.');
    } else {
      const backup = `${statePath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      copyFileSync(statePath, backup);
      const db2 = new DatabaseSync(statePath);
      try {
        state.profile = proposed;
        db2.prepare('INSERT INTO safety VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(JSON.stringify(state));
      } finally { db2.close(); }
      console.log(`Backup              ${backup}`);
      console.log('Result              rebind applied; the next login uses this identity');
    }
  }
}
