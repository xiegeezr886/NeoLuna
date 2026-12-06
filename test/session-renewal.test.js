import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionRenewal, renewalPolicy } from '../src/session-renewal.js';

function fixture({ age = 0, issuedUnknown = false, drain = async () => {}, renew, policy, ttlHint = () => null, random = () => 0 } = {}) {
  let time = 100000000, issuedAt = issuedUnknown ? null : time - age, calls = 0, nextId = 0;
  const timers = new Map(), failures = [], states = [];
  // jitterMs defaults to 0 here so every scheduling assertion stays exact; the
  // jitter behaviour has its own test below.
  const controller = new SessionRenewal({ policy: { enabled: true, jitterMs: 0, ...policy }, clock: () => time,
    setTimer: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, at: time + ms }); return id; },
    clearTimer: id => timers.delete(id), credentials: () => ({ hasA1: true, issuedAt }), drain,
    ttlHint, random,
    renew: async () => { calls++; if (renew) await renew(); else issuedAt = time; },
    onChange: status => states.push(status.phase), onFailure: error => failures.push(error.code)
  });
  const advance = async ms => {
    time += ms;
    for (let i = 0; i < 40; i++) {
      for (const [id, timer] of [...timers]) if (timer.at <= time) { timers.delete(id); timer.fn(); }
      await Promise.resolve();
    }
  };
  return { controller, advance, failures, states, timers, calls: () => calls };
}

test('credentials renew repeatedly across the reported 2.5h and 6h boundaries', async () => {
  const f = fixture(); f.controller.start();
  await f.advance(7200000); assert.equal(f.calls(), 1);
  await f.advance(1800000); assert.equal(f.calls(), 1); // 2.5h: fresh ticket, no login fallback.
  await f.advance(5400000); assert.equal(f.calls(), 2);
  await f.advance(7200000); assert.equal(f.calls(), 3); // 6h: a third scheduled renewal.
  assert.equal(f.controller.status().successes, 3); assert.deepEqual(f.failures, []); f.controller.stop();
});

test('restart uses ticket age rather than granting another full process interval', async () => {
  const f = fixture({ age: 7100000 }); f.controller.start();
  await f.advance(99999); assert.equal(f.calls(), 0);
  await f.advance(1); assert.equal(f.calls(), 1); f.controller.stop();
});

test('legacy credentials without an issue timestamp renew once immediately', async () => {
  const f = fixture({ issuedUnknown: true }); f.controller.start(); await f.advance(0);
  assert.equal(f.calls(), 1); assert.equal(f.controller.status().phase, 'scheduled'); f.controller.stop();
});

test('renewal drains active work before replacing tickets and blocks overlapping runs', async () => {
  let release;
  const f = fixture({ age: 7200000, drain: () => new Promise(resolve => { release = resolve; }) });
  f.controller.start(); await f.advance(0);
  assert.equal(f.controller.busy, true); assert.equal(f.controller.status().phase, 'draining'); assert.equal(f.calls(), 0);
  await f.controller.run(); assert.equal(f.calls(), 0);
  release(); await f.advance(0); assert.equal(f.calls(), 1); f.controller.stop();
});

test('failed or verification-required renewal stops without another attempt', async () => {
  const f = fixture({ age: 7200000, renew: async () => { const error = new Error('private server text'); error.code = 'SESSION_VERIFICATION_REQUIRED'; throw error; } });
  f.controller.start(); await f.advance(0); await f.advance(21600000);
  assert.equal(f.calls(), 1); assert.deepEqual(f.failures, ['SESSION_VERIFICATION_REQUIRED']);
  assert.equal(f.controller.status().phase, 'failed'); assert.ok(!JSON.stringify(f.controller.status()).includes('private'));
});

for (const phase of ['drain', 'renew']) test(`${phase} timeout terminates maintenance instead of hanging`, async () => {
  const never = () => new Promise(() => {});
  const f = fixture({ age: 7200000, ...(phase === 'drain' ? { drain: never } : { renew: never }) });
  f.controller.start(); await f.advance(0); await f.advance(90000);
  assert.deepEqual(f.failures, [phase === 'drain' ? 'SESSION_RENEWAL_DRAIN_TIMEOUT' : 'SESSION_RENEWAL_TIMEOUT']);
});

test('success without newly issued credentials cannot cause an immediate renewal loop', async () => {
  const f = fixture({ age: 7200000, renew: async () => {} });
  f.controller.start(); await f.advance(0); await f.advance(21600000);
  assert.equal(f.calls(), 1); assert.deepEqual(f.failures, ['SESSION_RENEWAL_NO_FRESH_TICKET']);
});

test('stop while draining never enters the renewal call', async () => {
  let release;
  const f = fixture({ age: 7200000, drain: () => new Promise(resolve => { release = resolve; }) });
  f.controller.start(); await f.advance(0); f.controller.stop(); release(); await f.advance(21600000);
  assert.equal(f.calls(), 0); assert.deepEqual(f.failures, []);
});

test('invalid policies fail offline', () => {
  // Renewal ships enabled: it is the only place the server can say "confirm this
  // device" in a machine-readable form, and a closed lane sees only blind kicks.
  assert.equal(renewalPolicy().enabled, true);
  assert.equal(renewalPolicy().jitterMs, 600000);
  for (const policy of [null, { enabled: 'true' }, { intervalMs: 0 }, { intervalMS: 60000 }, { timeoutMs: 120001 },
    { jitterMs: 3600001 }])
    assert.throws(() => renewalPolicy(policy));
});

test('scheduling jitter only ever moves a renewal earlier', async () => {
  // Half of a 10-minute jitter: the attempt lands 5 minutes before the 2h mark.
  const f = fixture({ age: 0, policy: { jitterMs: 600000 }, random: () => 0.5 });
  f.controller.start();
  await f.advance(7200000 - 300000 - 1); assert.equal(f.calls(), 0);
  await f.advance(1); assert.equal(f.calls(), 1);
  // Never later: with jitter at its maximum the attempt is still inside the base.
  const late = fixture({ age: 0, policy: { jitterMs: 600000 }, random: () => 0.999999 });
  late.controller.start();
  await late.advance(7200000); assert.equal(late.calls(), 1);
  f.controller.stop(); late.controller.stop();
});

test('jitter can never shorten a renewal by more than half of its base', async () => {
  // A 10-minute interval under the widest allowed jitter: the draw is capped at
  // half the base, so the attempt lands between 5 and 10 minutes instead of on
  // the one-minute floor.
  const f = fixture({ age: 0, policy: { intervalMs: 600000, jitterMs: 3600000 }, random: () => 0.999999 });
  f.controller.start();
  await f.advance(300000); assert.equal(f.calls(), 0);
  await f.advance(1); assert.equal(f.calls(), 1);
  f.controller.stop();
});

test('an observed shorter ticket lifetime pulls the renewal inside it', async () => {
  const f = fixture({ age: 0, ttlHint: () => 3600000 });
  f.controller.start();
  // 80% of the observed one-hour lifetime, not the two-hour configured interval.
  await f.advance(2880000 - 1); assert.equal(f.calls(), 0);
  await f.advance(1); assert.equal(f.calls(), 1);
  f.controller.stop();
});

test('a floor keeps a short observed lifetime from scheduling a renewal every few minutes', async () => {
  // Two sessions ended early, so the hint is 20 minutes: 80% of it is 16, which
  // would be a login the server sees every quarter of an hour.
  const f = fixture({ age: 0, policy: { minIntervalMs: 5400000 }, ttlHint: () => 1200000 });
  f.controller.start();
  await f.advance(5400000 - 1); assert.equal(f.calls(), 0);
  await f.advance(1); assert.equal(f.calls(), 1);
  f.controller.stop();
});

test('a floor larger than the interval is refused offline', () => {
  assert.throws(() => renewalPolicy({ intervalMs: 3600000, minIntervalMs: 7200000 }), /minIntervalMs/);
});

test('default-disabled renewal performs no authentication even after six hours', async () => {
  const f = fixture({ policy: { enabled: false } }); f.controller.start(); await f.advance(21600000);
  assert.equal(f.calls(), 0); assert.equal(f.controller.status().phase, 'disabled');
});
