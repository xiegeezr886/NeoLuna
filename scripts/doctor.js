import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import * as core from '@acidify/core';
import { signingPolicyReport } from '../src/backends/signing-policy.js';
import { verifyCommandCatalog } from '../src/backends/unsigned-profiles.js';

const pkg = JSON.parse(readFileSync(new URL('../node_modules/@acidify/core/package.json', import.meta.url)));
const artifact = readFileSync(new URL(import.meta.resolve('@acidify/core')));
const db = new DatabaseSync(':memory:');
const sqlite = db.prepare('SELECT sqlite_version() version').get().version; db.close();
const exports = ['Bot', 'AppInfo', 'SessionStore', 'SignResult', 'SignProvider', 'CoroutineScope', 'LogHandler'];
const missing = exports.filter(key => !core[key]);
const session = core.SessionStore.empty();
const roundtrip = core.SessionStore.fromJson(session.toJson()).uin === 0n;
const valid = pkg.version === '1.7.3' && missing.length === 0 && roundtrip;
const commandCatalog = verifyCommandCatalog();
const signingPolicy = signingPolicyReport();
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), node: process.version, sqlite,
  acidify: { version: pkg.version, license: pkg.license, sha256: createHash('sha256').update(artifact).digest('hex'), missingExports: missing, sessionRoundtrip: roundtrip },
  signingPolicy, commandCatalog, offlinePackageCheck: valid ? 'passed' : 'failed', qqConnection: 'NOT_TESTED',
  signatureValidity: 'NOT_TESTED', officialQQClientAccess: 'NOT_REQUESTED',
  note: 'Only public classes/session serialization were exercised; no Bot login or signer request was made.' }, null, 2));
if (!valid) process.exitCode = 1;
