import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { loadConfig } from './config.js';
import { Store } from './store.js';
import { Gateway } from './gateway.js';
import { MockBackend } from './backends/mock.js';
import { AcidifyBackend } from './backends/acidify.js';
import { UpstreamBackend } from './backends/upstream.js';
import { InstanceLock } from './instance-lock.js';
import { preflight } from './preflight.js';

let gateway, store, lock, closing;
const close = () => closing ??= (async () => {
  try { await gateway?.stop(); }
  finally { try { store?.close(); } finally { lock?.close(); } }
})();
try {
  const { values } = parseArgs({ options: { config: { type: 'string', default: 'config.mock.json' },
    live: { type: 'boolean', default: false }, check: { type: 'boolean', default: false } } });
  const c = loadConfig(values.config, values.live || values.check);
  const report = await preflight(c);
  if (values.check) console.log(JSON.stringify(report, null, 2));
  else {
    lock = new InstanceLock(c.dataDir);
    store = new Store(join(c.dataDir, 'messages.sqlite'), `${c.backend}:${c.account}`);
    const backend = c.backend === 'mock' ? new MockBackend(c.account, store)
      : c.backend === 'upstream' ? new UpstreamBackend(c) : new AcidifyBackend(c);
    gateway = new Gateway(c, backend, store);
    gateway.on('connected', () => console.log('OneBot reverse WebSocket connected.'));
    gateway.on('transport', state => console.log(`OneBot transport: ${state}; will retry.`));
    gateway.on('diagnostic', d => console.error(`Diagnostic: ${d.code}`));
    backend.on('state', state => console.log(`Backend state: ${state}`));
    backend.on('session_renewal', status => console.log(JSON.stringify({ type: 'session_renewal', time: Date.now(), ...status })));
    backend.on('session_transport', status => console.log(JSON.stringify({ type: 'session_transport', ...status })));
    backend.on('qr', path => console.log(`Independent QQ login QR: ${path}`));
    const onSignal = () => { void close().catch(() => { console.error('Shutdown failed'); process.exitCode = 1; }); };
    process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal);
    await gateway.start();
    if (!closing) console.log(c.backend === 'mock' ? 'OFFLINE SIMULATION — no QQ connection. Run pnpm demo for a complete local exchange.'
      : c.backend === 'upstream' ? 'UPSTREAM ONEBOT PROXY — this process owns no QQ session; the upstream does.'
        : 'EXPERIMENTAL QQ adapter started; live compatibility is unverified.');
  }
} catch (error) {
  console.error(`${error.code ?? 'STARTUP_FAILED'}: ${error.message}`);
  await close().catch(() => {}); process.exitCode = 1;
}
