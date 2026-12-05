import test from 'node:test';
import assert from 'node:assert/strict';
import { VerificationLane, verificationPolicy, verificationDefaults } from '../src/verification-lane.js';

function fixture({ policy, history = [] } = {}) {
  let time = 100000000, nextId = 0;
  const timers = new Map(), changes = [];
  const lane = new VerificationLane({ policy: { enabled: true, ...policy }, history, clock: () => time,
    setTimer: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, at: time + ms }); return id; },
    clearTimer: id => timers.delete(id), onChange: status => changes.push(status.state) });
  const advance = async ms => {
    time += ms;
    for (let i = 0; i < 40; i++) {
      for (const [id, timer] of [...timers]) if (timer.at <= time) { timers.delete(id); timer.fn(); }
      await Promise.resolve();
    }
  };
  return { lane, advance, changes, timers };
}

test('policy defaults stay answerable without a cooldown or daily cap, and reject bad options', () => {
  assert.deepEqual(verificationPolicy(), verificationDefaults);
  assert.equal(verificationPolicy().enabled, true);
  assert.equal(verificationPolicy().cooldownMs, 0);
  assert.equal(verificationPolicy().maxPerDay, 0);
  assert.equal(verificationPolicy().deadlineMs, 180000);
  assert.equal(verificationPolicy().queryIntervalMs, 5000);
  for (const policy of [null, { enabled: 'yes' }, { deadlineMs: 0 }, { deadlineMs: 900001 }, { maxPerDay: -1 },
    { cooldownMs: 86400001 }, { queryIntervalMs: 999 }, { queryIntervalMs: 30001 }, { deadlineMS: 1000 }])
    assert.throws(() => verificationPolicy(policy));
});

test('the attempt records what preceded the demand', () => {
  const f = fixture();
  f.lane.begin({ source: 'renewal', serverCode: 140022011, context: { credential_age_ms: 1234, renewals: 2 } });
  assert.deepEqual(f.lane.status().last.context, { credential_age_ms: 1234, renewals: 2 });
  assert.equal(f.lane.status().query_interval_ms, verificationDefaults.queryIntervalMs);
});

test('a challenge that produced no answer cannot reopen before the cooldown', async () => {
  const f = fixture({ policy: { deadlineMs: 1000, cooldownMs: 60000, maxPerDay: 0 } });
  f.lane.begin({ source: 'renewal' });
  const waiting = f.lane.wait();
  await f.advance(1000);
  await assert.rejects(waiting, { code: 'SESSION_VERIFICATION_UNANSWERED' });
  assert.equal(f.lane.status().cooldown_remaining_ms, 59000);
  // maxPerDay is off here: the cooldown alone has to refuse the second window.
  assert.throws(() => f.lane.begin({ source: 'renewal' }), { code: 'VERIFICATION_COOLDOWN', retcode: 1429 });
  await f.advance(59000);
  assert.doesNotThrow(() => f.lane.begin({ source: 'renewal' }));
});

test('a completed challenge clears instead of starting a cooldown', () => {
  const f = fixture({ policy: { cooldownMs: 3600000 } });
  f.lane.begin({ source: 'renewal' }); f.lane.complete();
  assert.equal(f.lane.status().cooldown_remaining_ms, 0);
  assert.doesNotThrow(() => f.lane.begin({ source: 'renewal' }));
});

test('a challenge blocks requests until the human confirms', async () => {
  const f = fixture(); const status = f.lane.begin({ source: 'renewal', serverCode: 140022011 });
  assert.equal(status.state, 'awaiting_user'); assert.equal(status.blocking, true);
  assert.equal(status.server_code, 140022011); assert.equal(status.remaining_ms, verificationDefaults.deadlineMs);
  assert.throws(() => f.lane.assertIdle(), { code: 'VERIFICATION_REQUIRED' });
  const waiting = f.lane.wait();
  f.lane.complete();
  assert.equal(f.lane.status().state, 'completed'); assert.equal(f.lane.status().blocking, false);
  assert.doesNotThrow(() => f.lane.assertIdle());
  // The race partner resolves on its own success path, so the wait must not reject.
  await f.advance(verificationDefaults.deadlineMs * 2);
  await Promise.race([waiting, Promise.resolve()]);
  assert.deepEqual(f.lane.status().last.outcome, 'completed');
});

test('an unanswered challenge reaches its deadline exactly once and records the outcome', async () => {
  const f = fixture({ policy: { deadlineMs: 5000 } });
  f.lane.begin({ source: 'renewal' });
  const waiting = f.lane.wait();
  await f.advance(4999);
  assert.equal(f.lane.status().state, 'awaiting_user');
  await f.advance(1);
  await assert.rejects(waiting, { code: 'SESSION_VERIFICATION_UNANSWERED', retcode: 1503 });
  assert.equal(f.lane.status().state, 'unanswered'); assert.equal(f.lane.status().blocking, false);
  assert.equal(f.lane.status().last.outcome, 'unanswered');
  assert.equal(f.timers.size, 0);
});

test('the daily budget stops the route instead of opening another window', () => {
  const f = fixture({ policy: { maxPerDay: 1 } });
  f.lane.begin({ source: 'renewal' }); f.lane.complete();
  assert.throws(() => f.lane.begin({ source: 'renewal' }), { code: 'VERIFICATION_BUDGET', retcode: 1429 });
  assert.equal(f.lane.status().attempts_24h, 1);
});

test('the budget keeps counting all the way to its own ceiling', () => {
  // maxPerDay accepts up to 64. A shorter history ring would forget the oldest
  // attempts, and the budget would silently stop counting past its length.
  const f = fixture({ policy: { maxPerDay: 64 } });
  for (let i = 0; i < 64; i++) { f.lane.begin({ source: 'renewal' }); f.lane.complete(); }
  assert.equal(f.lane.status().attempts_24h, 64);
  assert.throws(() => f.lane.begin({ source: 'renewal' }), { code: 'VERIFICATION_BUDGET' });
});

test('a disabled lane refuses to open a challenge and never blocks requests', () => {
  const f = fixture({ policy: { enabled: false } });
  assert.equal(f.lane.status().state, 'disabled');
  assert.throws(() => f.lane.begin(), { code: 'VERIFICATION_DISABLED' });
  assert.doesNotThrow(() => f.lane.assertIdle());
});

test('history survives a restart and old attempts fall out of the 24h window', () => {
  const now = 100000000;
  const history = [{ at: now - 90000000, source: 'renewal', outcome: 'unanswered' }, { at: now - 1000, source: 'renewal', outcome: 'completed' }];
  const f = fixture({ policy: { maxPerDay: 2 }, history });
  assert.equal(f.lane.status().attempts_24h, 1);
  assert.equal(f.lane.status().last.outcome, 'completed');
  f.lane.begin({ source: 'renewal' });
  f.lane.complete();
  assert.throws(() => f.lane.begin({ source: 'renewal' }), { code: 'VERIFICATION_BUDGET' });
});

test('abandoning a challenge records the local failure code, not a server reason', () => {
  const f = fixture();
  f.lane.begin({ source: 'renewal' });
  f.lane.abandon('SESSION_VERIFICATION_FAILED');
  assert.equal(f.lane.status().state, 'abandoned');
  assert.equal(f.lane.status().outcome, 'SESSION_VERIFICATION_FAILED');
  assert.equal(f.lane.status().last.outcome, 'abandoned');
  assert.equal(f.timers.size, 0);
});
