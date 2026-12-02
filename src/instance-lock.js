import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from './util.js';

// SQLite provides an OS-managed lock, released even after a process crash.
export class InstanceLock {
  constructor(directory, role = 'gateway') {
    if (!['gateway', 'protocol'].includes(role)) throw new Error('Invalid instance lock role');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(directory, `${role}.lock.sqlite`));
    try {
      db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;');
      db.exec('CREATE TABLE IF NOT EXISTS owner (pid INTEGER); DELETE FROM owner;');
      db.prepare('INSERT INTO owner VALUES(?)').run(process.pid);
      this.db = db;
    } catch (error) {
      db.close();
      if ([5, 6].includes(error.errcode & 255))
        throw new ApiError(1509, `Another ${role} process is using this data directory`, 'INSTANCE_IN_USE');
      throw error;
    }
  }
  close() {
    if (!this.db) return;
    try { this.db.exec('ROLLBACK'); } finally { this.db.close(); this.db = undefined; }
  }
}
