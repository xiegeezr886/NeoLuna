import { parseArgs } from 'node:util';
import { appendFileSync, copyFileSync, constants as fsConstants, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { loadConfig, loadSignerConfig } from '../src/config.js';
import { OFFICIAL_LIST_PROTOCOL, signingPolicyReport } from '../src/backends/signing-policy.js';
import { parseHistory } from '../src/offline-history.js';
import { BASELINE_SCHEMA, SCOPE_DIRECTORY, baselineRecord, compareScope, fingerprint, kicksByScope, parseLedger, scopeOf } from '../src/signing-scope.js';

// The rollback path for `signScope: OFFICIAL_ENGINE_LIST`. Everything here is
// offline: it edits one configuration file, keeps a byte-for-byte backup and a
// baseline of what the preflight said before the scope changed, and records every
// flip in an append-only ledger. It never starts a session, contacts QQ, or calls
// a signer — the switch is a claim about the wire, and only a real session can
// test that claim.
const HELP = `Switch the signer scope offline and keep the paperwork straight:
  node scripts/signing-scope.js status --config config.local.json [--data data] [--json]
  node scripts/signing-scope.js enable --config config.local.json [--data data] [--json]
  node scripts/signing-scope.js revert --config config.local.json [--data data] [--json]
      --from <backup>   restore this backup instead of the newest one

enable  backs up the configuration byte for byte, writes signScope OFFICIAL_ENGINE_LIST,
        reloads it through the same validation --check uses, runs the offline preflight,
        and stores the result as the baseline in <data>/signing-scope/baseline.json.
revert  restores the newest backup (or --from) and records the flip.
status  prints the scope on paper, the baseline, and how many kicks each scope has
        cost in <data>/offline-history.jsonl. Writes nothing.

Only 3.2.35-${OFFICIAL_LIST_PROTOCOL.split('-')[1]} has a pinned official engine list. Under that
scope every command outside the 167 listed ones goes out unsigned; that is an
account-level experiment, not a safer default.`;

let stage = 'SCOPE_ARGUMENTS_INVALID';
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    config: { type: 'string' }, data: { type: 'string' }, from: { type: 'string' },
    json: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } } });
  const action = positionals[0];
  if (values.help || !action) console.log(HELP);
  else if (!['status', 'enable', 'revert'].includes(action) || positionals.length > 1) throw new Error();
  else if (!values.config) throw new Error();
  else await run(action, values);
} catch (error) {
  console.log(JSON.stringify({ ok: false, result: stage, detail: detail(error), network_started: false,
    hint: 'Use --help; check the configuration path, the protocol version, and that the data directory is writable.' }));
  process.exitCode = 1;
}

// Local operator tool, local errors: the message names a path or a validation
// rule. Long opaque runs are replaced, so a stray token in an error string cannot
// reach the console even if a future error message starts carrying one.
function detail(error) {
  const message = typeof error?.message === 'string' ? error.message : String(error?.code ?? '');
  return message.replace(/[A-Za-z0-9+/=_-]{24,}/g, '<redacted>').slice(0, 160);
}

function load(file) {
  stage = 'SCOPE_CONFIG_INVALID';
  const raw = readFileSync(file, 'utf8');
  let json;
  try { json = JSON.parse(raw); } catch { throw new Error('Configuration is not valid JSON'); }
  // Two shapes are supported: a gateway configuration (backend + acidify.signer)
  // and the standalone signer configuration that probe-signer.js takes.
  const shape = json?.backend === 'acidify' ? 'gateway' : json && typeof json.signer === 'object' ? 'signer' : null;
  if (!shape) throw new Error('Configuration is neither a gateway config nor a signer config');
  const config = shape === 'gateway' ? loadConfig(file, true) : loadSignerConfig(file);
  return { raw, json, shape, config, signer: shape === 'gateway' ? config.acidify.signer : config.signer };
}

// The candidate is validated under its final name's directory, so relative
// appInfoPath and dataDir keep resolving exactly as they will after the rename.
function replaceConfig(file, text) {
  stage = 'SCOPE_WRITE_FAILED';
  const candidate = `${file}.next`;
  writeFileSync(candidate, text, { mode: 0o600 });
  try { load(candidate); } catch (error) { try { unlinkSync(candidate); } catch { /* keep the original error */ } throw error; }
  renameSync(candidate, file);
}

function rewrite(json, shape, scope) {
  const copy = structuredClone(json);
  if (shape === 'gateway') copy.acidify.signer.signScope = scope;
  else copy.signer.signScope = scope;
  return `${JSON.stringify(copy, null, 2)}\n`;
}

function directories(file, shape, config, data) {
  if (data) return { dataDir: resolve(data) };
  // A gateway config already resolved dataDir against its own directory.
  return { dataDir: shape === 'gateway' ? config.dataDir : resolve(dirname(resolve(file)), 'data') };
}

function stamp() { return new Date().toISOString().replace(/[:.]/g, '-'); }
function backupName(file) { return `${stamp()}-${basename(file)}`; }

async function evidence(loaded) {
  if (loaded.shape !== 'gateway') {
    stage = 'SCOPE_AUDIT_FAILED';
    return { checks: ['signing_policy'], policy: signingPolicyReport(loaded.signer.unsignedCommands, loaded.signer.policyPlatform, loaded.signer),
      blockers: [] };
  }
  stage = 'SCOPE_PREFLIGHT_FAILED';
  const { preflight } = await import('../src/preflight.js');
  const report = await preflight(loaded.config);
  return { checks: report.checks, policy: report.signing_policy, blockers: report.blockers ?? [] };
}

async function run(action, values) {
  const file = resolve(values.config);
  const loaded = load(file);
  const { dataDir } = directories(file, loaded.shape, loaded.config, values.data);
  const directory = join(dataDir, SCOPE_DIRECTORY);
  const baselinePath = join(directory, 'baseline.json'), ledgerPath = join(directory, 'ledger.jsonl');
  const before = scopeOf(loaded.signer);

  if (action === 'status') {
    stage = 'SCOPE_STATUS_FAILED';
    const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : null;
    const ledger = existsSync(ledgerPath) ? parseLedger(readFileSync(ledgerPath, 'utf8')).slice(-5) : [];
    const historyPath = join(dataDir, 'offline-history.jsonl');
    const history = existsSync(historyPath) ? kicksByScope(parseHistory(readFileSync(historyPath, 'utf8'))) : null;
    const result = { ok: true, action, config: file, config_shape: loaded.shape, data_dir: dataDir,
      signing: before, platform: loaded.signer.policyPlatform,
      baseline: baseline ? { time: new Date(baseline.time).toISOString(), signing: baseline.signing,
        config_sha256: baseline.config_sha256, checked: baseline.checks.length, blockers: baseline.blockers?.length ?? 0 } : null,
      comparison: compareScope(before, baseline), ledger, history, network_started: false };
    return report(result, values.json, lines => {
      lines.push(`Signing scope      ${before.scope}, protocol ${before.protocol_version}`
        + `${before.profile ? `, profile ${before.profile}` : ''}, ${before.explicit_unsigned} explicit unsigned`);
      if (!baseline) lines.push('Baseline           none: this configuration has no recorded preflip state');
      else {
        lines.push(`Baseline           ${baseline.signing.scope}, recorded ${new Date(baseline.time).toISOString()}`
          + `, ${baseline.checks.length} offline check(s)`);
        const comparison = compareScope(before, baseline);
        if (comparison.verdict === 'changed') lines.push(`Drift              ${comparison.differences.join(', ')} differs from the baseline: the configuration was edited after the flip`);
      }
      for (const entry of ledger) lines.push(`Ledger             ${new Date(entry.time).toISOString()}  ${entry.action}  ${entry.from?.scope} -> ${entry.to?.scope}`);
      if (history) {
        const parts = Object.entries(history).map(([scope, value]) => `${scope} ${value.kicked} kick(s) / ${value.sessions} session(s)`);
        lines.push(`Kicks by scope     ${parts.length ? parts.join('; ') : 'no session ends recorded'}`);
      }
    });
  }

  if (action === 'enable') {
    stage = 'SCOPE_NOT_APPLICABLE';
    if (loaded.signer.protocolVersion !== OFFICIAL_LIST_PROTOCOL)
      throw new Error(`signScope OFFICIAL_ENGINE_LIST requires protocolVersion ${OFFICIAL_LIST_PROTOCOL}, the only build with a pinned official engine list`);
    stage = 'SCOPE_WRITE_FAILED';
    mkdirSync(join(directory, 'backups'), { recursive: true, mode: 0o700 });
    const backup = join(directory, 'backups', backupName(file));
    copyFileSync(file, backup, fsConstants.COPYFILE_EXCL);
    const text = rewrite(loaded.json, loaded.shape, 'OFFICIAL_ENGINE_LIST');
    const after = (() => { try { replaceConfig(file, text); return load(file); }
      catch (error) { restore(backup, file); throw error; } })();
    const signing = scopeOf(after.signer), { checks, policy, blockers } = await evidence(after);
    stage = 'SCOPE_BASELINE_FAILED';
    const baseline = baselineRecord({ configPath: file, raw: text, configShape: loaded.shape, signing, checks, policy,
      note: 'Commands outside the official engine lists go out unsigned under this scope. Compare kicks against the ALL_COMMANDS baseline before judging it.' });
    writeAtomic(baselinePath, `${JSON.stringify({ ...baseline, blockers }, null, 2)}\n`);
    appendLedger(ledgerPath, { action, file, from: before, to: signing, backup, baselinePath, text });
    return report({ ok: true, action, config: file, data_dir: dataDir, signing, backup, baseline: baselinePath,
      checks, blockers, network_started: false }, values.json, lines => {
      lines.push(`Signing scope      ${signing.scope}, protocol ${signing.protocol_version}`);
      lines.push(`Backup             ${backup}`);
      lines.push(`Baseline           ${baselinePath}  (${checks.length} offline check(s), no network)`);
      if (blockers.length) lines.push(`Blockers           ${blockers.map(blocker => blocker.code).join(', ')}: preflight refuses --live under this configuration`);
      lines.push('Next               start once, then read `pnpm report` after any offline; revert with the same command and `revert`');
    });
  }

  // revert
  stage = 'SCOPE_RESTORE_FAILED';
  const backups = existsSync(join(directory, 'backups'))
    ? readdirSync(join(directory, 'backups')).filter(name => name.endsWith(basename(file))).sort().reverse() : [];
  const chosen = values.from ? resolve(values.from) : backups.length ? join(directory, 'backups', backups[0]) : null;
  if (!chosen || !existsSync(chosen)) throw new Error('No backup to restore');
  const restored = (() => { replaceConfig(file, readFileSync(chosen, 'utf8')); return load(file); })();
  const signing = scopeOf(restored.signer);
  appendLedger(ledgerPath, { action: 'revert', file, from: before, to: signing, restoredFrom: chosen,
    text: readFileSync(file, 'utf8') });
  return report({ ok: true, action: 'revert', config: file, data_dir: dataDir, signing, restored_from: chosen,
    network_started: false }, values.json, lines => {
    lines.push(`Signing scope      ${signing.scope}, protocol ${signing.protocol_version}`);
    lines.push(`Restored from      ${chosen}`);
    lines.push('Next               the backup is byte-for-byte; `pnpm check:config` should pass unchanged');
  });
}

function restore(backup, file) {
  try { copyFileSync(backup, file); }
  catch { throw new Error('The configuration was changed and the backup could not be restored'); }
}

function writeAtomic(path, text) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, path);
}

function appendLedger(path, { action, file, from, to, backup, baselinePath, restoredFrom, text }) {
  const entry = { schema: BASELINE_SCHEMA, time: Date.now(), action, config_path: file,
    config_sha256: fingerprint(text), from, to,
    ...(backup ? { backup } : {}), ...(baselinePath ? { baseline: baselinePath } : {}),
    ...(restoredFrom ? { restored_from: restoredFrom } : {}) };
  appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

function report(result, json, lines) {
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Signing scope tool ${result.action}  ${result.config}`);
    const output = [];
    lines(output);
    for (const line of output) console.log(line);
  }
}
