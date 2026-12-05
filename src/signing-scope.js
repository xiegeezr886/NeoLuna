import { createHash } from 'node:crypto';

// Switching the signing scope is the one round-4 difference an operator can turn
// on, so it is also the one that needs a paper trail: what was declared before the
// session, what actually produced the packets, and how many kicks each scope has
// cost. All three are plain local files; nothing here contacts QQ or a signer.
export const SCOPE_DIRECTORY = 'signing-scope';
export const BASELINE_SCHEMA = 1;

// The fields that decide which commands go out unsigned. A baseline written
// before an experiment and a session-health snapshot written during it are
// compared field by field, so both sides are built here.
export function scopeOf(signer = {}) {
  return { scope: signer.signScope ?? 'ALL_COMMANDS', protocol_version: signer.protocolVersion ?? null,
    profile: signer.unsignedProfile ?? null,
    // The explicit list only: a profile's commands are merged into unsignedCommands
    // after validation, and calling that number "explicit" would double-count them.
    explicit_unsigned: signer.configuredUnsignedCount ?? (Array.isArray(signer.unsignedCommands) ? signer.unsignedCommands.length : 0) };
}

export function fingerprint(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function baselineRecord({ configPath, raw, configShape, signing, checks, policy, note, at = Date.now() }) {
  return { schema: BASELINE_SCHEMA, time: at, action: 'enable', config_path: configPath,
    config_sha256: fingerprint(raw), config_shape: configShape, signing,
    // Offline evidence only: the preflight result (gateway config) or the policy
    // report (signer-only config), never a live login or a signer round trip.
    checks: checks ?? [], policy: policy ?? null, network_started: false, note };
}

// A truncated last line is expected after a hard kill, same as offline-history.
export function parseLedger(text) {
  const entries = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object' && Number.isFinite(entry.time)) entries.push(entry);
    } catch { /* The ledger is diagnostic; one bad line does not hide the rest. */ }
  }
  return entries;
}

// Did the session run under the plan that was recorded before it started? A kick
// read without this comparison cannot tell "the scope is bad" from "the scope on
// paper was not the scope on the wire".
export function compareScope(session, baseline) {
  if (!baseline?.signing) return { verdict: 'no_baseline', differences: [] };
  if (!session) return { verdict: 'session_unrecorded', differences: [] };
  const differences = ['scope', 'protocol_version', 'profile']
    .filter(key => (session[key] ?? null) !== (baseline.signing[key] ?? null));
  return { verdict: differences.length ? 'changed' : 'match', differences,
    session, baseline: baseline.signing };
}

const isKick = category => typeof category === 'string' && category.startsWith('KICKED');
const isVerification = category => typeof category === 'string' && category.startsWith('SESSION_VERIFICATION');

// Session ends grouped by the rule that produced them. Rows written before the
// field existed land under UNRECORDED rather than being guessed at: a kick whose
// scope is unknown cannot be counted for either side of the comparison.
export function kicksByScope(records) {
  const scopes = {};
  for (const record of records) {
    const key = record?.signing?.scope ?? 'UNRECORDED';
    const entry = (scopes[key] ??= { sessions: 0, kicked: 0, verification: 0, categories: {} });
    const category = record.category ?? 'UNKNOWN';
    entry.sessions++;
    entry.categories[category] = (entry.categories[category] ?? 0) + 1;
    if (isKick(category)) entry.kicked++;
    if (isVerification(category)) entry.verification++;
  }
  return scopes;
}
