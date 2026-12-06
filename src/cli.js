import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { loadConfig } from './config.js';
import { Store } from './store.js';
import { Gateway } from './gateway.js';
import { AcidifyBackend } from './backends/acidify.js';
import { InstanceLock } from './instance-lock.js';
import { preflight } from './preflight.js';
import { QrAlert } from './qr-alert.js';

let gateway, store, lock, closing;
const close = () => closing ??= (async () => {
  try { await gateway?.stop(); }
  finally { try { store?.close(); } finally { lock?.close(); } }
})();
try {
  const { values } = parseArgs({ options: { config: { type: 'string', default: 'config.local.json' },
    live: { type: 'boolean', default: false }, check: { type: 'boolean', default: false } } });
  if (!values.live && !values.check) throw new Error('Use --check for offline validation or --live to start Acidify with --config <file>');
  const c = loadConfig(values.config, values.live || values.check);
  const report = await preflight(c);
  if (values.check) console.log(JSON.stringify(report, null, 2));
  else {
    // --check prints the blockers and exits 0 so it stays a read-only report.
    // --live refuses: a session whose declared client platform and worker host
    // disagree is the exact shape QQ has already labelled a non-official device.
    if (report.blockers?.length) {
      const [blocker] = report.blockers;
      throw Object.assign(new Error(blocker.message), { code: blocker.code });
    }
    lock = new InstanceLock(c.dataDir);
    store = new Store(join(c.dataDir, 'messages.sqlite'), `${c.backend}:${c.account}`);
    const backend = new AcidifyBackend(c);
    gateway = new Gateway(c, backend, store);
    gateway.on('connected', () => console.log('OneBot reverse WebSocket connected.'));
    gateway.on('transport', state => console.log(`OneBot transport: ${state}; will retry.`));
    // The code alone says what failed; the message says when it is worth trying
    // again ("Account login cooldown: retry after 2006000 ms"), which is the only
    // part an operator can act on.
    gateway.on('diagnostic', d => console.error(`Diagnostic: ${d.code}${d.message && d.message !== d.code ? ` (${d.message})` : ''}`));
    backend.on('state', state => console.log(`Backend state: ${state}`));
    backend.on('session_renewal', status => console.log(JSON.stringify({ type: 'session_renewal', time: Date.now(), ...status })));
    backend.on('session_transport', status => console.log(JSON.stringify({ type: 'session_transport', ...status })));
    new QrAlert(c.acidify.qrAlert, backend).start();
    backend.on('qr', path => console.log(`Independent QQ login QR: ${path}`));
    const onSignal = () => { void close().catch(() => { console.error('Shutdown failed'); process.exitCode = 1; }); };
    process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal);
    await gateway.start();
    if (!closing) console.log('EXPERIMENTAL QQ adapter started; live compatibility is unverified.');
  }
} catch (error) {
  console.error(`${error.code ?? 'STARTUP_FAILED'}: ${error.message}`);
  await close().catch(() => {}); process.exitCode = 1;
}
