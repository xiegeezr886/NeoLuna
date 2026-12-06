import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ApiError, json, now } from './util.js';

function open(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  return db;
}

export class Store {
  constructor(path, account) {
    this.account = account;
    this.writes = 0;
    this.db = open(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT CHECK(id <= 2147483647),
      account TEXT NOT NULL, source_key TEXT NOT NULL, body TEXT NOT NULL,
      UNIQUE(account, source_key));
      CREATE INDEX IF NOT EXISTS messages_conversation_sequence ON messages(account, json_extract(body,'$.scene'),
        CAST(json_extract(body,'$.peer') AS TEXT), CAST(json_extract(body,'$.sequence') AS TEXT));
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL,
        event_key TEXT NOT NULL, body TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0,
        UNIQUE(account, event_key));
      CREATE TABLE IF NOT EXISTS counters (account TEXT, name TEXT, value TEXT NOT NULL, PRIMARY KEY(account,name));
      CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, account TEXT, action TEXT,
        state TEXT, started INTEGER, result TEXT);
      CREATE TABLE IF NOT EXISTS diagnostics (id INTEGER PRIMARY KEY, account TEXT, time INTEGER, code TEXT);`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS requests (flag TEXT PRIMARY KEY, account TEXT NOT NULL, source_key TEXT NOT NULL,
      body TEXT NOT NULL, state TEXT NOT NULL, UNIQUE(account,source_key));`);
    this.db.prepare("UPDATE actions SET state='unknown' WHERE account=? AND state='running'").run(account);
    this.db.prepare("UPDATE requests SET state='unknown' WHERE account=? AND state='processing'").run(account);
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  sourceKey(ref) {
    // Time and sender prevent sequence reuse in a different session/direction from aliasing.
    return json([ref.scene, String(ref.peer), String(ref.sender), String(ref.sequence), String(ref.time)]);
  }
  saveMessage(ref) { return this.transaction(() => this.upsertMessage(ref)); }
  upsertMessage(ref) {
    const key = this.sourceKey(ref);
    const existing = this.db.prepare('SELECT id, body FROM messages WHERE account=? AND source_key=?').get(this.account, key);
    if (existing) {
      const old = JSON.parse(existing.body);
      const merged = { ...old, ...ref, meta: { ...old.meta, ...ref.meta }, recalled: old.recalled || ref.recalled || false };
      this.db.prepare('UPDATE messages SET body=? WHERE id=?').run(json(merged), existing.id);
      return existing.id;
    }
    const last = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='messages'").get()?.seq ?? 0;
    if (last >= 2147483647) throw new ApiError(1507, 'Message ID space exhausted', 'ID_EXHAUSTED');
    return Number(this.db.prepare('INSERT INTO messages(account,source_key,body) VALUES(?,?,?)').run(this.account, key, json(ref)).lastInsertRowid);
  }
  getMessage(id) {
    const row = this.db.prepare('SELECT body FROM messages WHERE account=? AND id=?').get(this.account, id);
    if (!row) throw new ApiError(1404, 'Message is not stored for this account', 'MESSAGE_NOT_FOUND');
    return JSON.parse(row.body);
  }
  recalled(id) {
    const ref = this.getMessage(id);
    this.db.prepare('UPDATE messages SET body=? WHERE account=? AND id=?').run(json({ ...ref, recalled: true }), this.account, id);
  }
  receive(ref, makeEvent) {
    const id = this.transaction(() => {
      const id = this.upsertMessage(ref);
      this.db.prepare('INSERT OR IGNORE INTO outbox(account,event_key,body) VALUES(?,?,?)')
        .run(this.account, `message:${id}`, json(makeEvent(id)));
      return id;
    });
    this.touch();
    return id;
  }
  pending() { return this.db.prepare('SELECT id,body FROM outbox WHERE account=? AND sent=0 ORDER BY id LIMIT 1').get(this.account); }
  markSent(id) { this.db.prepare('UPDATE outbox SET sent=1 WHERE account=? AND id=?').run(this.account, id); }
  // The outbox is a queue, not an archive. Without a ceiling an application that
  // stays disconnected turns every group message into a row that is never read,
  // and the file grows for as long as the account is online. Sent rows are kept
  // for the console's event list; unsent rows are capped so a long disconnect
  // cannot grow the file without bound.
  touch() { if (++this.writes % 64 === 0) this.pruneOutbox(); }
  pruneOutbox({ sentLimit = 2000, pendingLimit = 5000 } = {}) {
    const cut = (flag, limit) => this.db.prepare(`DELETE FROM outbox WHERE account=? AND sent=?
      AND id < (SELECT id FROM outbox WHERE account=? AND sent=? ORDER BY id DESC LIMIT 1 OFFSET ?)`)
      .run(this.account, flag, this.account, flag, Math.max(0, limit - 1));
    return { sent: Number(cut(1, sentLimit).changes), pending: Number(cut(0, pendingLimit).changes) };
  }
  nextCounter(name, initial = 0n) {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT value FROM counters WHERE account=? AND name=?').get(this.account, name);
      const value = BigInt(row?.value ?? initial) + 1n;
      this.db.prepare('INSERT INTO counters VALUES(?,?,?) ON CONFLICT(account,name) DO UPDATE SET value=excluded.value')
        .run(this.account, name, value.toString());
      return value;
    });
  }
  startAction(action) {
    const id = randomUUID();
    this.db.prepare('INSERT INTO actions VALUES(?,?,?,?,?,?)').run(id, this.account, action, 'running', now(), null);
    return id;
  }
  finishAction(id, state, result) { this.db.prepare('UPDATE actions SET state=?,result=? WHERE id=? AND account=?').run(state, json(result), id, this.account); }
  diagnostic(code) { this.db.prepare('INSERT INTO diagnostics(account,time,code) VALUES(?,?,?)').run(this.account, now(), code); }
  enqueueEvent(body, key = randomUUID()) {
    this.db.prepare('INSERT OR IGNORE INTO outbox(account,event_key,body) VALUES(?,?,?)').run(this.account, `event:${key}`, json(body));
    this.touch();
  }
  saveRequest(ref) {
    const key = json(ref.kind === 'friend' ? [ref.kind, ref.initiatorUid] : [ref.kind, ref.groupUin, ref.sequence]);
    const old = this.db.prepare('SELECT flag,body,state FROM requests WHERE account=? AND source_key=?').get(this.account, key);
    if (old) {
      // Only a newer, timestamped friend-request snapshot may reopen a resolved request.
      const previous = JSON.parse(old.body);
      if (!(ref.kind === 'friend' && ['pending', 'done'].includes(old.state) && previous.time > 0 && ref.time > previous.time && ref.state === 'PENDING')) return old.flag;
      const replacement = randomUUID();
      this.db.prepare("UPDATE requests SET flag=?,body=?,state='pending' WHERE account=? AND flag=?").run(replacement, json(ref), this.account, old.flag);
      return replacement;
    }
    const flag = randomUUID();
    this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(flag, this.account, key, json(ref), ref.state === 'PENDING' ? 'pending' : 'done');
    return flag;
  }
  getRequest(flag) {
    const row = this.db.prepare('SELECT body,state FROM requests WHERE account=? AND flag=?').get(this.account, flag);
    if (!row) throw new ApiError(1404, 'Request flag not found for this account', 'REQUEST_NOT_FOUND');
    return { ...JSON.parse(row.body), status: row.state };
  }
  claimRequest(flag) {
    const result = this.db.prepare("UPDATE requests SET state='processing' WHERE account=? AND flag=? AND state='pending'").run(this.account, flag);
    if (result.changes !== 1) throw new ApiError(1409, 'Request was already handled or its outcome is unknown', 'REQUEST_NOT_PENDING');
  }
  finishRequest(flag, state) { this.db.prepare('UPDATE requests SET state=? WHERE account=? AND flag=?').run(state, this.account, flag); }
  findMessage(scene, peer, sequence, sender, time) {
    if (sender !== undefined && time !== undefined) {
      const key = this.sourceKey({ scene, peer, sequence, sender, time });
      return this.db.prepare('SELECT id FROM messages WHERE account=? AND source_key=?').get(this.account, key)?.id ?? null;
    }
    const rows = this.db.prepare(`SELECT id FROM messages WHERE account=? AND json_extract(body,'$.scene')=?
      AND CAST(json_extract(body,'$.peer') AS TEXT)=? AND CAST(json_extract(body,'$.sequence') AS TEXT)=?
      AND (? IS NULL OR json_extract(body,'$.sender')=?) LIMIT 2`).all(this.account, scene, peer, sequence, sender ?? null, sender ?? null);
    return rows.length === 1 ? rows[0].id : null;
  }
  close() { this.db.close(); }
}

// Synchronous snapshots are captured and committed inside the callback: no stale async overwrite.
export class SessionVault {
  constructor(path) {
    this.db = open(path);
    this.db.exec('CREATE TABLE IF NOT EXISTS sessions (account TEXT PRIMARY KEY, revision INTEGER NOT NULL, snapshot TEXT NOT NULL)');
  }
  read(account) { return this.db.prepare('SELECT revision,snapshot FROM sessions WHERE account=?').get(account); }
  save(account, snapshot) {
    this.db.prepare(`INSERT INTO sessions VALUES(?,1,?) ON CONFLICT(account) DO UPDATE SET
      revision=sessions.revision+1, snapshot=excluded.snapshot`).run(account, snapshot);
    return this.read(account).revision;
  }
  close() { this.db.close(); }
}
