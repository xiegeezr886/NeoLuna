import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHistory, summarizeHistory } from '../src/offline-history.js';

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
    record('KICKED_OTHER_DEVICE', minute)
  ]);
  assert.equal(history.kicked, 4);
  assert.equal(history.verification_prompts, 2);
  assert.equal(history.categories.KICKED_OTHER_DEVICE, 1);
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

test('only the most recent sessions are summarised', () => {
  const rows = Array.from({ length: 12 }, (_, i) => record('KICKED_SESSION_EXPIRED', (10 + i) * minute));
  const history = summarizeHistory(rows, { limit: 3 });
  assert.equal(history.sessions, 3);
  assert.equal(history.duration.min, 19 * minute);
});
