import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseHistory, sessionLedger, summarizeHistory } from '../src/offline-history.js';
import { compareScope } from '../src/signing-scope.js';

// Reads the account's own diagnostic files and prints a bounded, secret-free
// summary. It never contacts QQ, the signer, or the gateway.
const { values } = parseArgs({ options: {
  data: { type: 'string', default: 'data' },
  json: { type: 'boolean', default: false },
  // One line per session end. The aggregate verdict is a reading of these rows,
  // so being able to see the rows is what makes the verdict auditable.
  sessions: { type: 'boolean', default: false }
} });

const directory = resolve(values.data);
const read = name => {
  const path = resolve(directory, name);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { return { invalid: true }; }
};

const offline = read('last-offline.json'), health = read('session-health.json');
const historyPath = resolve(directory, 'offline-history.jsonl');
const historyRecords = existsSync(historyPath) ? parseHistory(readFileSync(historyPath, 'utf8')) : [];
const history = existsSync(historyPath) ? summarizeHistory(historyRecords) : null;
const ledger = values.sessions ? sessionLedger(historyRecords) : null;
// What scripts/signing-scope.js recorded before the scope changed. Reading it next
// to the session snapshot is the difference between "the scope is bad" and "the
// scope on paper was not the one on the wire".
const baselinePath = resolve(directory, 'signing-scope', 'baseline.json');
const baseline = existsSync(baselinePath) ? (() => {
  try { return JSON.parse(readFileSync(baselinePath, 'utf8')); } catch { return { invalid: true }; }
})() : null;
if (!offline && !health && !history) {
  console.error(`No session diagnostics under ${directory}. Start the gateway once with a live backend.`);
  process.exitCode = 1;
} else {
  const snapshot = offline?.session_health ?? health;
  const offlineMs = Number.isFinite(offline?.time) ? offline.time * 1000 : null;
  const endMs = Number.isFinite(snapshot?.time) ? snapshot.time : offlineMs;
  const online = Number.isFinite(snapshot?.online_since) && Number.isFinite(endMs) ? Math.max(0, endMs - snapshot.online_since) : null;
  const ticket = Number.isFinite(snapshot?.credential_issued_at) && Number.isFinite(endMs)
    ? Math.max(0, endMs - snapshot.credential_issued_at) : null;
  const risk = snapshot?.risk ?? null, transport = snapshot?.transport ?? null, renewal = snapshot?.renewal ?? null;
  const verification = snapshot?.verification ?? null, safety = snapshot?.account_safety ?? null;
  // A server-ended session that produced no requests is not explained by
  // anything the behavioural limits govern (2026-12-05: 0 requests, still kicked).
  const kicked = typeof offline?.category === 'string' && offline.category.startsWith('KICKED_');
  const requests = risk?.counts ? Object.values(risk.counts).reduce((sum, count) => sum + (Number(count) || 0), 0) : null;
  // Local limits are off by default since 2026-12-05. Advice to wait out a
  // cooldown is only true where one is configured; `null` means the snapshot
  // predates the field.
  const offlineWait = safety?.policy
    ? Number(safety.policy.offlineCooldownMs) > 0 || Number(safety.policy.maxOfflineCooldownMs) > 0 : null;
  const limitsOff = risk?.enabled === false && (!safety?.policy || Object.values(safety.policy).every(value => value === 0));
  const minutes = ms => ms === null ? 'unknown' : `${Math.floor(ms / 60000)}m ${Math.round(ms % 60000 / 1000)}s`;
  const iso = ms => Number.isFinite(ms) ? new Date(ms).toISOString() : 'unknown';
  // Local time, not ISO: these rows are read next to a phone's notification log,
  // and an eight-hour offset would make a matching sample look like a different one.
  const pad = value => String(value).padStart(2, '0');
  const clock = ms => {
    if (!Number.isFinite(ms)) return 'unknown';
    const at = new Date(ms);
    return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  };

  const report = {
    data_dir: directory,
    last_offline: offline ? { at: iso(offlineMs), category: offline.category ?? null, reason: offline.reason ?? null,
      server_code: offline.server_code ?? null, push: offline.push ?? null } : null,
    session: snapshot ? { time: iso(endMs), online_for: minutes(online), ticket_age: minutes(ticket),
      online_since: iso(snapshot.online_since ?? NaN), credential_issued_at: iso(snapshot.credential_issued_at ?? NaN) } : null,
    renewal: renewal ? { enabled: renewal.enabled, phase: renewal.phase, successes: renewal.successes } : null,
    verification: verification ? { state: verification.state, attempts_24h: verification.attempts_24h,
      max_per_day: verification.max_per_day, deadline_ms: verification.deadline_ms, last: verification.last } : null,
    transport: transport ? { retries: transport.retries, heartbeat_failures: transport.heartbeat_failures,
      last_event: transport.last_event ? { code: transport.last_event.code, server_code: transport.last_event.server_code ?? null,
        at: iso(transport.last_event.time) } : null } : null,
    risk: risk ? { enabled: risk.enabled, counts: risk.counts, blocked: risk.blocked,
      sends_last_hour: risk.sends_last_hour, cycle_due: risk.cycle_due, active_now: risk.active_now,
      policy: risk.policy } : null,
    // Which signing rule was in force. Absent from snapshots written before the
    // field existed, and from runs of that build.
    signing: snapshot?.signing ?? null,
    signing_baseline: baseline && !baseline.invalid ? { time: iso(baseline.time), signing: baseline.signing ?? null,
      comparison: compareScope(snapshot?.signing ?? null, baseline) } : null,
    history,
    ...(ledger ? { ledger } : {}),
    notes: []
  };

  if (offline?.invalid || health?.invalid) report.notes.push('One diagnostic file is not valid JSON; delete it after inspecting it by hand.');
  if (offline?.category === 'KICKED_VERIFICATION_REQUIRED')
    report.notes.push(offlineWait === false
      ? 'Server asked for verification: complete it on the phone, then start again. Retrying before it is complete is what turns one incident into several.'
      : 'Server asked for verification: complete it on the phone, wait for the offline cooldown, then start once. Do not retry in a loop.');
  if (offline?.category === 'KICKED_NO_TEXT')
    report.notes.push('The kick push carried neither title nor tip. That is the wire ceiling: KickNTResponse has two strings and the server sent neither, so no local table can name the reason.');
  if (offline?.category === 'KICKED_HEARTBEAT_REJECTED')
    report.notes.push(`The heartbeat was rejected (${offline.server_code ?? 'no code'}). Treat it as a server-side refusal, not a network glitch${offlineWait === false ? '.' : ', and wait out the cooldown.'}`);
  if (offline?.category === 'KICKED_SESSION_EXPIRED')
    report.notes.push('Server considered the session expired. Compare the phone notification time; do not assume the cause without it.');
  if (offline?.category === 'SESSION_VERIFICATION_UNANSWERED')
    report.notes.push('A device check arrived and nobody scanned the QR before the local deadline. Scan within the window next time.');
  if (offline?.category === 'SESSION_VERIFICATION_BUDGET')
    report.notes.push('The daily verification budget is exhausted. This route no longer fits the account: move the workload to the official bot API or run it by hand.');
  if (offline?.category === 'SESSION_VERIFICATION_COOLDOWN')
    report.notes.push('No challenge window was opened because the previous demand went unanswered. Keep the phone at hand, wait out the lane cooldown, then start once.');
  if (verification && verification.max_per_day > 0 && verification.attempts_24h >= verification.max_per_day)
    report.notes.push(`Verification demands reached the daily budget (${verification.attempts_24h}/${verification.max_per_day}). Raising maxPerDay does not make the account safer.`);
  if (risk?.enabled && risk.policy?.activeHours === null && requests !== 0)
    report.notes.push('No active-hours window is configured. Limiting mutations to daytime hours is the strongest local behavioural lever.');
  if (risk?.enabled && risk.counts?.message > 0)
    report.notes.push(`This session sent ${risk.counts.message} messages. If the offline time is close to a burst, lower messagesPerHour or enable activeHours.`);
  if (risk?.enabled && risk.counts?.sensitive > 0)
    report.notes.push('Sensitive actions were executed. They are the most visible surface for a session that claims to be a desktop client.');
  if (limitsOff && risk.counts && Object.values(risk.counts).some(count => count > 0))
    report.notes.push('No local login or send limit was active in this session: NeoLuna refused nothing.');
  if (transport?.heartbeat_failures > 0) report.notes.push('Heartbeat failures were observed; a transport problem can precede a kick.');
  if (history && history.verdict !== 'insufficient_data') report.notes.push(`History verdict: ${history.verdict} — ${history.reading}`);
  if (history && history.verification_prompts > 0) report.notes.push(`${history.verification_prompts} of ${history.kicked} kicks carried a verification prompt; treat that as a server-side challenge, not a bug.`);
  if (kicked && requests === 0)
    report.notes.push('This session made no requests and the server still ended it. Behaviour limits do not separate this class of kick; see docs/risk-control-route-v6.md.');
  if (report.signing?.scope === 'OFFICIAL_ENGINE_LIST')
    report.notes.push('This session signed by the official engine list: commands outside it went out unsigned. Compare a kick under ALL_COMMANDS before changing the scope.');
  if (baseline?.invalid)
    report.notes.push('signing-scope/baseline.json is not valid JSON: the recorded plan for this account is unreadable, so this report cannot say which scope the configuration promised.');
  const comparison = report.signing_baseline?.comparison;
  if (comparison?.verdict === 'session_unrecorded')
    report.notes.push('The session snapshot records no signing scope (written before the field existed), so it cannot be compared with the baseline.');
  if (comparison?.verdict === 'changed')
    report.notes.push(`The session ran under ${comparison.session.scope}, but the baseline recorded ${comparison.baseline.scope} `
      + `(${comparison.differences.join(', ')} differ): the configuration changed after this session started, so attribute the kick to ${comparison.session.scope}.`);
  if (history?.by_scope && Object.keys(history.by_scope).length > 1) {
    const parts = Object.entries(history.by_scope).map(([scope, value]) => `${scope} ${value.kicked}/${value.sessions}`);
    report.notes.push(`Session ends split by signing scope (kicked/sessions): ${parts.join(', ')}. Treat the two groups as separate experiments; a kick under one says nothing about the other.`);
  }
  if (!report.notes.length) report.notes.push('No local signal stands out. Collect the next incident before changing thresholds.');

  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Account diagnostics  ${directory}`);
    if (report.last_offline) console.log(`Last offline        ${report.last_offline.at}  ${report.last_offline.category ?? 'unknown'}`);
    if (report.last_offline?.reason) console.log(`Server text         ${report.last_offline.reason}`);
    if (report.session) console.log(`Session             online ${report.session.online_for}, ticket age ${report.session.ticket_age}`);
    if (report.transport) console.log(`Transport           retries ${report.transport.retries}, heartbeat failures ${report.transport.heartbeat_failures}`
      + (report.transport.last_event ? `, last ${report.transport.last_event.code}${report.transport.last_event.server_code === null ? '' : `(${report.transport.last_event.server_code})`}` : ''));
    if (report.signing) console.log(`Signing             scope ${report.signing.scope}`
      + `, protocol ${report.signing.protocol_version}`
      + (report.signing.profile ? `, profile ${report.signing.profile}` : '')
      + (report.signing.explicit_unsigned ? `, ${report.signing.explicit_unsigned} explicit unsigned command(s)` : ''));
    if (report.signing_baseline) console.log(`Signing baseline    ${report.signing_baseline.signing?.scope ?? 'unknown'}`
      + ` recorded ${report.signing_baseline.time}`
      + (report.signing_baseline.comparison.verdict === 'changed' ? `, this session ran under ${report.signing_baseline.comparison.session.scope}` : ''));
    if (report.risk) console.log(`Local risk budget   read ${report.risk.counts.read}, message ${report.risk.counts.message}, management ${report.risk.counts.management}, `
      + `sensitive ${report.risk.counts.sensitive}, blocked ${report.risk.blocked}`);
    if (report.verification) console.log(`Verification        state ${report.verification.state}, attempts 24h ${report.verification.max_per_day > 0 ? `${report.verification.attempts_24h}/${report.verification.max_per_day}` : `${report.verification.attempts_24h} (no daily cap)`}`
      + (report.verification.last ? `, last ${report.verification.last.outcome} (${report.verification.last.source})` : ''));
    if (history) {
      const median = history.duration.median === null ? 'unknown' : `${Math.floor(history.duration.median / 60000)}m`;
      console.log(`History             ${history.sessions} session(s), ${history.kicked} kicked, ${history.planned_stops} planned stop(s), `
        + `median kicked session ${median}, spread ${history.duration.spread ?? 'unknown'}, verdict ${history.verdict}`);
      if (history.lifetime_hint !== null) console.log(`Ticket boundary     shortest server-ended session at ${Math.floor(history.lifetime_hint / 60000)}m ticket age; renewal is scheduled inside it`);
    }
    if (ledger) {
      console.log(`Sessions            ${ledger.length} end(s), oldest first: online / ticket age / category / push_state`);
      for (const row of ledger) {
        // The date is what tells two samples of the same length apart.
        console.log(`  ${clock(row.at)}  online ${minutes(row.online_ms)}  ticket ${minutes(row.credential_age_ms)}  ${row.category}`
          + `${row.push_state ? `  ${row.push_state}` : ''}`);
      }
    }
    console.log('Notes');
    for (const note of report.notes) console.log(`- ${note}`);
  }
  if (offline?.invalid || health?.invalid) process.exitCode = 1;
}
