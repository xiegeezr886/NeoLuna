import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHistory, sessionLedger, summarizeHistory, ticketLifetimeHint } from '../src/offline-history.js';

const minute = 60000;
const record = (category, onlineMs, extra = {}) => ({ time: Date.now(), category, online_ms: onlineMs, ...extra });

test('history parsing survives blank lines, garbage and a truncated tail', () => {
  const text = [
    JSON.stringify(record('KICKED_SESSION_EXPIRED', minute)),
    '',
    'not json at all',
    JSON.stringify({ time: 'x' }),
    '{"time":123,"category":"KICKED_RISK_CONTROL"}',
    '{"time":124,"categ'   // hard kill mid-write
  ].join('\n');
  const records = parseHistory(text);
  assert.equal(records.length, 2);
  assert.equal(records[1].category, 'KICKED_RISK_CONTROL');
  assert.deepEqual(parseHistory(''), []);
  assert.deepEqual(parseHistory(undefined), []);
});

test('a tight cluster of session lengths reads as a clock, not a judgement call', () => {
  const history = summarizeHistory([
    record('KICKED_SESSION_EXPIRED', 150 * minute),
    record('KICKED_SESSION_EXPIRED', 151 * minute),
    record('KICKED_SESSION_EXPIRED', 149 * minute),
    record('PLANNED_STOP', 40 * minute)
  ]);
  assert.equal(history.kicked, 3);
  assert.equal(history.planned_stops, 1);
  assert.equal(history.verdict, 'fixed_boundary');
  assert.ok(history.duration.spread <= 0.15);
  assert.match(history.reading, /票据/);
});

test('a wide spread reads as a scoring decision and refuses to point at a clock', () => {
  const history = summarizeHistory([
    record('KICKED_SESSION_EXPIRED', 20 * minute),
    record('KICKED_SESSION_EXPIRED', 300 * minute),
    record('KICKED_SESSION_EXPIRED', 90 * minute),
    record('KICKED_SESSION_EXPIRED', 400 * minute)
  ]);
  assert.equal(history.verdict, 'variable');
  assert.ok(history.duration.spread >= 0.35);
  assert.match(history.reading, /评分/);
});

test('fewer than three kicks never produces a verdict', () => {
  const history = summarizeHistory([record('KICKED_SESSION_EXPIRED', minute), record('KICKED_SESSION_EXPIRED', 2 * minute)]);
  assert.equal(history.verdict, 'insufficient_data');
  assert.match(history.reading, /不下结论/);
});

test('verification prompts are counted separately from plain expiries', () => {
  const history = summarizeHistory([
    record('KICKED_VERIFICATION_REQUIRED', 150 * minute),
    record('KICKED_VERIFICATION_REQUIRED', 152 * minute),
    record('KICKED_SESSION_EXPIRED', 151 * minute),
    record('KICKED_OTHER_DEVICE', minute),
    record('SESSION_VERIFICATION_UNANSWERED', 30 * minute),
    record('SESSION_VERIFICATION_BUDGET', 10 * minute)
  ]);
  assert.equal(history.kicked, 4);
  assert.equal(history.verification_prompts, 2);
  assert.equal(history.categories.KICKED_OTHER_DEVICE, 1);
  // An unanswered challenge is not a kick: it must not enter the duration verdict.
  assert.equal(history.verification_failures, 2);
  assert.equal(history.duration.count, 4);
});

test('ticket age is summarised next to session length', () => {
  const history = summarizeHistory([
    record('KICKED_SESSION_EXPIRED', 150 * minute, { credential_age_ms: 150 * minute }),
    record('KICKED_SESSION_EXPIRED', 151 * minute, { credential_age_ms: 151 * minute }),
    record('KICKED_SESSION_EXPIRED', 149 * minute, { credential_age_ms: 149 * minute })
  ]);
  assert.equal(history.ticket.count, 3);
  assert.equal(history.ticket.median, 150 * minute);
});

test('the ledger keeps one readable row per session end', () => {
  const rows = sessionLedger([
    { time: 1796557487, category: 'KICKED_SESSION_EXPIRED', online_ms: 7946493, credential_age_ms: 2632868, push_state: 'TEXT' },
    // A row that already carries milliseconds must not be read as seconds: that
    // printed a kick from the year 58897 while diagnosing 2026-12-06.
    { time: 1796557487000, category: 'PLANNED_STOP' },
    { time: 1, category: 'KICKED_NO_TEXT', online_ms: 60000 }
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].at, 1796557487000);
  assert.equal(rows[1].at, 1796557487000);
  assert.equal(rows[0].push_state, 'TEXT');
  // Absent numbers stay absent rather than turning into 0 minutes.
  assert.equal(rows[1].online_ms, null);
  assert.equal(rows[1].credential_age_ms, null);
  assert.equal(rows[2].push_state, null);
  assert.equal(sessionLedger([{ time: 1 }, { time: 2 }], { limit: 1 }).length, 1);
});

test('only the most recent sessions are summarised', () => {
  const rows = Array.from({ length: 12 }, (_, i) => record('KICKED_SESSION_EXPIRED', (10 + i) * minute));
  const history = summarizeHistory(rows, { limit: 3 });
  assert.equal(history.sessions, 3);
  assert.equal(history.duration.min, 19 * minute);
});

test('only sessions the server ended bound the ticket lifetime renewal is tightened to', () => {
  const history = summarizeHistory([
    record('KICKED_NO_TEXT', 110 * minute, { credential_age_ms: 151 * minute }),
    // The ticket was still good when the operator stopped, when another device
    // took over, and when the user signed this one out: none is a lifetime.
    record('PLANNED_STOP', 12 * minute, { credential_age_ms: 12 * minute }),
    record('KICKED_OTHER_DEVICE', 20 * minute, { credential_age_ms: 20 * minute }),
    record('KICKED_SELF_INITIATED', 25 * minute, { credential_age_ms: 25 * minute }),
    // A kick after a successful renewal: the age restarts with the new ticket.
    record('KICKED_NO_TEXT', 130 * minute, { credential_age_ms: 16 * minute }),
    // A refusal minutes after a hasty relogin, a session under the short-session
    // line, a ticket younger than the floor, and a local timeout are not either.
    record('KICKED_SESSION_EXPIRED', 3 * minute, { credential_age_ms: 3 * minute }),
    record('KICKED_SESSION_EXPIRED', 9 * minute, { credential_age_ms: 40 * minute }),
    record('KICKED_NO_TEXT', 60 * minute, { credential_age_ms: 2 * minute }),
    record('SESSION_RENEWAL_DRAIN_TIMEOUT', 60 * minute, { credential_age_ms: 45 * minute }),
    record('KICKED_NO_TEXT', 36 * minute, { credential_age_ms: 107 * minute })
  ]);
  assert.equal(history.lifetime_hint, 107 * minute);
});

test('a refused renewal or an unanswered demand is a boundary, and one sample says nothing', () => {
  const refused = record('SESSION_RENEWAL_REJECTED', 120 * minute, { credential_age_ms: 120 * minute });
  assert.equal(ticketLifetimeHint([refused]), null);
  assert.equal(ticketLifetimeHint([refused,
    record('SESSION_VERIFICATION_UNANSWERED', 125 * minute, { credential_age_ms: 125 * minute })]), 120 * minute);
  assert.equal(ticketLifetimeHint([]), null);
  assert.equal(ticketLifetimeHint([{ time: 1 }, { time: 2, category: 'KICKED_NO_TEXT' }]), null);
});
