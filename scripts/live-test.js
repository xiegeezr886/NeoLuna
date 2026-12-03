import { parseArgs } from 'node:util';
import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { preflight } from '../src/preflight.js';
import { startLiveObserver, livePlan, liveTargets, observerUrl } from '../src/live-observer.js';

export function prepareLiveTest(path) {
  const file = resolve(path), root = dirname(file);
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error('Cannot read live test configuration JSON'); }
  if (raw?.backend !== 'acidify') throw new Error('Live test requires the acidify backend');
  if (!Array.isArray(raw.scripts) || raw.scripts.length) throw new Error('Live test requires scripts: []');
  observerUrl(raw.reverseWs?.url);
  const tokenEnv = raw.reverseWs?.tokenEnv;
  if (tokenEnv !== 'NEOLUNA_ONEBOT_TOKEN' || raw.acidify?.signer?.tokenEnv === tokenEnv)
    throw new Error('Use NEOLUNA_ONEBOT_TOKEN only for the local OneBot connection');
  const missing = [], required = (value, key) => {
    if (typeof value !== 'string' || !value.trim() || value.startsWith('REPLACE_')) missing.push(key);
  };
  required(raw.acidify?.signer?.url, 'acidify.signer.url');
  required(raw.acidify?.signer?.format, 'acidify.signer.format');
  required(raw.acidify?.signer?.protocolVersion, 'acidify.signer.protocolVersion');
  required(raw.acidify?.appInfoPath, 'acidify.appInfoPath');
  if (!missing.includes('acidify.appInfoPath') && !existsSync(resolve(root, raw.acidify.appInfoPath))) missing.push('acidify.appInfoPath');
  if (missing.length) return { report: { result: 'NEEDS_SETUP', missing, network_started: false, qq_login: 'NOT_STARTED' } };
  const previous = process.env[tokenEnv];
  try {
    process.env[tokenEnv] = randomBytes(32).toString('hex');
    return { config: loadConfig(file, true) };
  } finally {
    if (previous === undefined) delete process.env[tokenEnv]; else process.env[tokenEnv] = previous;
  }
}

// Targets come from the command line of this process only; a plan file cannot widen them.
export function liveOptions(values) {
  const targets = liveTargets({ private: values['allow-private'], group: values['allow-group'], user: values['allow-user'], qzone: values['allow-qzone'] });
  let plan;
  if (values.plan !== undefined) {
    let text, input;
    try { text = readFileSync(resolve(values.plan), 'utf8'); } catch { throw new Error('Cannot read the live plan file'); }
    try { input = JSON.parse(text); } catch { throw new Error('Live plan is not valid JSON'); }
    plan = livePlan(input);
  }
  return { targets, plan, inbox: values.inbox === true };
}

async function main() {
  const { values } = parseArgs({ options: {
    config: { type: 'string', default: 'config.local.json' },
    live: { type: 'boolean', default: false }, check: { type: 'boolean', default: false },
    plan: { type: 'string' }, inbox: { type: 'boolean', default: false },
    'allow-private': { type: 'string', multiple: true }, 'allow-group': { type: 'string', multiple: true },
    'allow-user': { type: 'string', multiple: true }, 'allow-qzone': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false }
  } });
  if (values.help) {
    console.log(`node scripts/live-test.js --config <local.json> [--check | --live]
  [--plan <plan.json>] [--inbox] [--allow-private <qq>] [--allow-group <id>] [--allow-user <qq>] [--allow-qzone]
Default: offline check. --live starts a loopback observer and independent QQ login.
Only version, status and own-account queries are automatic. A plan adds steps: read-only
actions run as written; sending, group changes and QQ space writes are refused unless the
destination was designated with --allow-*. --inbox also runs plans dropped into <dataDir>/live-inbox.`);
    return;
  }
  if (values.live && values.check) throw new Error('Choose --check or --live');
  const { config, report } = prepareLiveTest(values.config);
  if (report) { console.log(JSON.stringify(report, null, 2)); process.exitCode = 2; return; }
  let options;
  try { options = liveOptions(values); }
  catch (error) { console.error(`LIVE_PLAN_INVALID: ${error.message}`); process.exitCode = 1; return; }
  const designated = { private: options.targets.private.length, group: options.targets.group.length,
    user: options.targets.user.length, qzone: options.targets.qzone };
  const checked = await preflight(config);
  console.log(JSON.stringify({ ...checked, result: 'OFFLINE_CHECK_PASSED', signer_availability: 'NOT_TESTED',
    plan_steps: options.plan?.steps.length ?? 0, inbox: options.inbox, designated_targets: designated }, null, 2));
  if (!values.live) return;
  // Runtime modules are only needed after the explicit live flag and successful preflight.
  const { Store } = await import('../src/store.js');
  const { Gateway } = await import('../src/gateway.js');
  const { AcidifyBackend } = await import('../src/backends/acidify.js');
  const { InstanceLock } = await import('../src/instance-lock.js');
  let observer, lock, store, gateway, closing, stopping = false, done;
  const finished = new Promise(resolve => { done = resolve; });
  const close = (reason = 'STOPPED') => closing ??= (async () => {
    stopping = true;
    try { await observer?.close(reason); }
    finally {
      try { await gateway?.stop(); }
      finally { try { store?.close(); } finally { lock?.close(); done(); } }
    }
  })();
  const stop = reason => { void close(reason).catch(() => { process.exitCode = 1; }); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  // The console proves liveness from <dataDir>/live-test.log, so the runner writes
  // its own observer records there instead of relying on the operator to tee stdout
  // into the right path. Non-JSON lines are ignored by the reader.
  const logPath = join(config.dataDir, 'live-test.log');
  const emit = value => {
    const line = typeof value === 'string' ? value : JSON.stringify(value);
    console.log(line);
    try { appendFileSync(logPath, `${line}\n`); } catch { /* Diagnostics only. */ }
  };
  try {
    emit({ type: 'plan_mode', startup_steps: options.plan?.steps.length ?? 0, inbox: options.inbox, designated });
    observer = await startLiveObserver({ url: config.reverseWs.url, account: config.account, token: config.reverseWs.token,
      targets: options.targets, plan: options.plan, inbox: options.inbox ? join(config.dataDir, 'live-inbox') : undefined,
      heartbeatTimeoutMs: 3 * config.reverseWs.heartbeatMs + 5000,
      report(event) {
        emit(event);
        if (event.type === 'failure') { process.exitCode = 1; stop(); }
      }
    });
    if (stopping) { await observer.close(); return; }
    lock = new InstanceLock(config.dataDir);
    store = new Store(join(config.dataDir, 'messages.sqlite'), `acidify:${config.account}`);
    const backend = new AcidifyBackend(config);
    gateway = new Gateway(config, backend, store);
    backend.on('qr', path => emit(`Independent QQ login QR: ${path}`));
    backend.on('qr_state', state => emit({ type: 'qr_state', state }));
    backend.on('login_failure', failure => emit({ type: 'login_failure', ...failure }));
    backend.on('session_renewal', status => emit({ type: 'session_renewal', time: Date.now(), ...status }));
    backend.on('session_transport', status => emit({ type: 'session_transport', ...status }));
    backend.on('state', state => {
      emit({ type: 'backend_state', state });
      if (state === 'offline' && !stopping) { process.exitCode = 1; stop('ACCOUNT_WENT_OFFLINE'); }
    });
    gateway.on('diagnostic', d => console.error(`Diagnostic: ${d.code}`));
    await gateway.start();
    if (!stopping) emit('Waiting for QR login and read-only checks. Ctrl+C stops this test.');
    await finished;
  } finally {
    await close();
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    // Do not echo parser excerpts, endpoint URLs, credentials or packet bytes.
    console.error('LIVE_TEST_FAILED: check configuration, AppInfo, port availability and diagnostics.');
    process.exitCode = 1;
  });
}
