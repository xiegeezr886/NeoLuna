import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { temporary } from './helpers.js';

// The tool edits a real configuration file, so every case here works on a copy in
// a temporary directory: no repository file, no data directory, no network.
const script = fileURLToPath(new URL('../scripts/signing-scope.js', import.meta.url));
const appInfo = fileURLToPath(new URL('../docs/verification/appinfo-linux-54395.json', import.meta.url));
const appInfo39038 = fileURLToPath(new URL('../docs/verification/appinfo-linux-39038.json', import.meta.url));

function run(args) {
  const child = spawn(process.execPath, [script, ...args], { windowsHide: true });
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; }); child.stderr.on('data', chunk => { err += chunk; });
  return once(child, 'close').then(([code]) => ({ code, out, err, json: (() => {
    try { return JSON.parse(out); } catch { return null; }
  })() }));
}

function gateway(t, { protocolVersion = '3.2.35-54395', os } = {}) {
  const dir = temporary(t), path = join(dir, 'config.json');
  // The AppInfo and the declared protocol version must agree, so both move together.
  const info = JSON.parse(readFileSync(protocolVersion.startsWith('3.2.35') ? appInfo : appInfo39038, 'utf8'));
  if (os) info.Os = os;
  writeFileSync(join(dir, 'appinfo.json'), JSON.stringify(info));
  const config = { backend: 'acidify', account: '10001', dataDir: 'runtime',
    reverseWs: { url: 'ws://127.0.0.1:1/', tokenEnv: 'NEOLUNA_SCOPE_TOKEN' },
    acidify: { appInfoPath: 'appinfo.json', signer: { url: 'http://127.0.0.1:1/', format: 'legacy',
      protocolVersion, unsignedCommands: [], tokenEnv: 'NEOLUNA_SCOPE_SIGNER' } } };
  writeFileSync(path, JSON.stringify(config, null, 2));
  process.env.NEOLUNA_SCOPE_TOKEN = 'private-onebot-token'; process.env.NEOLUNA_SCOPE_SIGNER = 'private-signer-token';
  t.after(() => { delete process.env.NEOLUNA_SCOPE_TOKEN; delete process.env.NEOLUNA_SCOPE_SIGNER; });
  return { dir, path, config };
}

test('enable backs up the configuration byte for byte, flips the scope and records what preflight saw', async t => {
  const { dir, path } = gateway(t), before = readFileSync(path);
  const enabled = await run(['enable', '--config', path, '--json']);
  assert.equal(enabled.code, 0, enabled.out);
  assert.equal(enabled.json.ok, true);
  assert.equal(enabled.json.signing.scope, 'OFFICIAL_ENGINE_LIST');
  assert.equal(enabled.json.network_started, false);
  // The preflight ran offline and this build's list is the one that was checked.
  assert.ok(enabled.json.checks.includes('official_engine_list_scope'));
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).acidify.signer.signScope, 'OFFICIAL_ENGINE_LIST');
  const backups = readdirSync(join(dir, 'runtime', 'signing-scope', 'backups'));
  assert.equal(backups.length, 1);
  assert.deepEqual(readFileSync(join(dir, 'runtime', 'signing-scope', 'backups', backups[0])), before);
  const baseline = JSON.parse(readFileSync(join(dir, 'runtime', 'signing-scope', 'baseline.json'), 'utf8'));
  assert.equal(baseline.signing.scope, 'OFFICIAL_ENGINE_LIST');
  assert.equal(baseline.network_started, false);
  assert.deepEqual(baseline.blockers.map(blocker => blocker.code), process.platform === 'win32' ? ['PLATFORM_MISMATCH'] : []);
  // Exactly one flip is on the ledger, with both sides recorded.
  const ledger = readFileSync(join(dir, 'runtime', 'signing-scope', 'ledger.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(ledger.length, 1);
  assert.deepEqual([ledger[0].action, ledger[0].from.scope, ledger[0].to.scope], ['enable', 'ALL_COMMANDS', 'OFFICIAL_ENGINE_LIST']);
  // And the revert is byte-for-byte: nothing about the original formatting is lost.
  const reverted = await run(['revert', '--config', path, '--json']);
  assert.equal(reverted.code, 0, reverted.out);
  assert.equal(reverted.json.signing.scope, 'ALL_COMMANDS');
  assert.deepEqual(readFileSync(path), before);
});

test('enable refuses a build with no pinned list and leaves the configuration untouched', async t => {
  const { path } = gateway(t, { protocolVersion: '3.2.19-39038' }), before = readFileSync(path);
  const refused = await run(['enable', '--config', path, '--json']);
  assert.equal(refused.code, 1);
  assert.equal(refused.json.ok, false);
  assert.equal(refused.json.result, 'SCOPE_NOT_APPLICABLE');
  assert.match(refused.json.detail, /requires protocolVersion 3\.2\.35-54395/);
  assert.deepEqual(readFileSync(path), before);
});

test('status reports drift when the configuration is edited after the flip', async t => {
  const { path, config } = gateway(t);
  assert.equal((await run(['enable', '--config', path, '--json'])).code, 0);
  writeFileSync(path, JSON.stringify({ ...config, acidify: { ...config.acidify,
    signer: { ...config.acidify.signer, signScope: 'ALL_COMMANDS' } } }, null, 2));
  const status = await run(['status', '--config', path, '--json']);
  assert.equal(status.code, 0, status.out);
  assert.equal(status.json.comparison.verdict, 'changed');
  assert.deepEqual(status.json.comparison.differences, ['scope']);
  assert.equal(status.json.baseline.signing.scope, 'OFFICIAL_ENGINE_LIST');
});

test('status counts session ends per signing scope instead of mixing them', async t => {
  const { dir, path } = gateway(t);
  assert.equal((await run(['enable', '--config', path, '--json'])).code, 0);
  writeFileSync(join(dir, 'runtime', 'offline-history.jsonl'), [JSON.stringify({ time: 1, category: 'KICKED_SESSION_EXPIRED' }),
    JSON.stringify({ time: 2, category: 'KICKED_SESSION_EXPIRED', signing: { scope: 'ALL_COMMANDS' } }),
    JSON.stringify({ time: 3, category: 'KICKED_SESSION_EXPIRED', signing: { scope: 'OFFICIAL_ENGINE_LIST' } }),
    JSON.stringify({ time: 4, category: 'PLANNED_STOP', signing: { scope: 'OFFICIAL_ENGINE_LIST' } })].join('\n'));
  const status = await run(['status', '--config', path, '--json']);
  assert.equal(status.code, 0, status.out);
  assert.deepEqual(status.json.history, {
    UNRECORDED: { sessions: 1, kicked: 1, verification: 0, categories: { KICKED_SESSION_EXPIRED: 1 } },
    ALL_COMMANDS: { sessions: 1, kicked: 1, verification: 0, categories: { KICKED_SESSION_EXPIRED: 1 } },
    OFFICIAL_ENGINE_LIST: { sessions: 2, kicked: 1, verification: 0,
      categories: { KICKED_SESSION_EXPIRED: 1, PLANNED_STOP: 1 } } });
});

test('revert without a backup fails cleanly instead of guessing', async t => {
  const { dir, path } = gateway(t), before = readFileSync(path);
  mkdirSync(join(dir, 'runtime'), { recursive: true });
  const reverted = await run(['revert', '--config', path, '--json']);
  assert.equal(reverted.code, 1);
  assert.equal(reverted.json.result, 'SCOPE_RESTORE_FAILED');
  assert.match(reverted.json.detail, /No backup to restore/);
  assert.deepEqual(readFileSync(path), before);
});

test('the tool never prints a token, and needs an explicit config path', async t => {
  const { path } = gateway(t);
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /status --config/); assert.match(help.out, /only 3\.2\.35-54395|Only 3\.2\.35-54395/);
  const missing = await run(['status']);
  assert.equal(missing.code, 1);
  assert.equal(missing.json.result, 'SCOPE_ARGUMENTS_INVALID');
  const enabled = await run(['enable', '--config', path]);
  assert.equal(enabled.code, 0);
  assert.doesNotMatch(`${enabled.out}${enabled.err}`, /private-signer-token|private-onebot-token/);
});
