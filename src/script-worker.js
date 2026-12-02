import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

const actions = new Map(), calls = new Map(); let nextCall = 1;
try {
  for (const path of workerData.paths) {
    const module = await import(pathToFileURL(path));
    if (!module.actions || typeof module.actions !== 'object' || Array.isArray(module.actions)) throw new Error();
    for (const [name, fn] of Object.entries(module.actions)) {
      if (!/^custom_[a-z][a-z0-9_]{0,63}$/.test(name) || typeof fn !== 'function' || actions.has(name) || actions.size >= 64) throw new Error();
      actions.set(name, fn);
    }
  }
  parentPort.postMessage({ type: 'ready', names: [...actions.keys()] });
} catch { parentPort.postMessage({ type: 'fatal' }); }
parentPort.on('message', async m => {
  if (m.type === 'call-result') {
    const pending = calls.get(m.id); if (!pending) return; calls.delete(m.id);
    m.response.status === 'ok' ? pending.resolve(m.response.data) : pending.reject(new Error(m.response.wording));
  }
  if (m.type !== 'invoke') return;
  try {
    const result = await actions.get(m.name)(m.params, Object.freeze({
      call(action, params = {}) {
        const id = nextCall++;
        return new Promise((resolve, reject) => { calls.set(id, { resolve, reject }); parentPort.postMessage({ type: 'call', id, runId: m.id, action, params }); });
      }
    }));
    parentPort.postMessage({ type: 'result', id: m.id, value: result ?? null });
  } catch { parentPort.postMessage({ type: 'result', id: m.id, failed: true }); }
});
