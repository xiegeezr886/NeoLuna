import { Worker } from 'node:worker_threads';
import { ApiError, json } from './util.js';

const unknown = () => new ApiError(1504, 'Custom action outcome is unknown; inspect its nested action log before retrying', 'OUTCOME_UNKNOWN');
export class ScriptActions {
  constructor(paths, call, { timeoutMs = 5000 } = {}) {
    this.paths = paths; this.call = call; this.timeoutMs = timeoutMs; this.names = []; this.pending = new Map(); this.nextId = 1;
  }
  async start() {
    if (!this.paths.length) return;
    if (this.worker || this.stopped) throw new Error('Script host already started or stopped');
    const worker = this.worker = new Worker(new URL('./script-worker.js', import.meta.url), {
      workerData: { paths: this.paths }, execArgv: [], stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 64 },
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('NEOLUNA_') && !['NODE_OPTIONS', 'NODE_PATH'].includes(key.toUpperCase())))
    });
    // Local scripts are trusted code, not sandboxed. Keep accidental output out of account logs.
    worker.stdout.resume(); worker.stderr.resume();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.failed = true; reject(new Error('Custom action loading timed out')); void this.stop(); }, this.timeoutMs);
      this.rejectStart = () => { clearTimeout(timer); reject(new Error('Custom action host stopped before ready')); };
      const fail = () => { this.failed = true; clearTimeout(timer); reject(new Error('Custom action loading or execution failed')); void this.stop(); };
      worker.on('error', fail); worker.on('exit', () => { clearTimeout(timer); if (!this.stopped) fail(); });
      worker.on('message', m => {
        if (this.stopped) return;
        if (m.type === 'ready') { clearTimeout(timer); this.rejectStart = undefined; this.names = m.names; resolve(); }
        else if (m.type === 'fatal') fail();
        else if (m.type === 'result') {
          const pending = this.pending.get(m.id); if (!pending) return;
          this.pending.delete(m.id); clearTimeout(pending.timer);
          try {
            if (m.failed || pending.activeCalls || Buffer.byteLength(json(m.value)) > 262144) throw unknown();
            pending.resolve(m.value);
          } catch { pending.reject(unknown()); }
        } else if (m.type === 'call') {
          const pending = this.pending.get(m.runId);
          if (!pending) return;
          const denied = { status: 'failed', retcode: 1405, data: null, wording: 'SCRIPT_CALL_DENIED' };
          const send = response => { if (!this.stopped && this.pending.has(m.runId)) worker.postMessage({ type: 'call-result', id: m.id, response }); };
          if (++pending.calls > 32 || typeof m.action !== 'string' || m.action.startsWith('custom_')) send(denied);
          else {
            pending.activeCalls++;
            void Promise.resolve().then(() => this.call(m.action, m.params)).then(
              response => { pending.activeCalls--; send(response); },
              () => { pending.activeCalls--; send(denied); });
          }
        }
      });
    });
  }
  invoke(name, params) {
    if (this.stopped || !this.names.includes(name)) throw new ApiError(1503, 'Custom action host is unavailable', 'SCRIPT_UNAVAILABLE');
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.failed = true; void this.stop(); }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, calls: 0, activeCalls: 0 });
      try { this.worker.postMessage({ type: 'invoke', id, name, params }); } catch { void this.stop(); }
    });
  }
  stop() {
    if (this.stopTask) return this.stopTask;
    this.stopped = true;
    this.rejectStart?.(); this.rejectStart = undefined;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(unknown()); }
    this.pending.clear();
    this.stopTask = this.worker?.terminate() ?? Promise.resolve();
    return this.stopTask;
  }
}
