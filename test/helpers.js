import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function temporary(t) {
  const root = realpathSync(tmpdir());
  const path = mkdtempSync(join(root, 'neoluna-test-'));
  t.after(() => {
    const target = resolve(path);
    if (dirname(target) !== root || !basename(target).startsWith('neoluna-test-')) throw new Error('Unexpected temporary cleanup path');
    rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return path;
}
export async function until(fn, timeout = 5000) {
  const start = Date.now();
  while (!fn()) { if (Date.now() - start > timeout) throw new Error('Condition timed out'); await delay(10); }
}
