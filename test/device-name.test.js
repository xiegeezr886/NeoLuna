import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceNamePolicy, defaultDeviceName, applyDeviceName, implementationMarker } from '../src/device-name.js';

// @acidify/core hardcodes "Lagrange-" + random hex as the session device name,
// and that string is sent to the server in the login packet.
test('the implementation family is rejected as a device name', () => {
  assert.throws(() => deviceNamePolicy('Lagrange-a1b2c3'), /must not advertise/);
  assert.throws(() => deviceNamePolicy('lagrange-fff000'), /must not advertise/);
  assert.match('Lagrange-85a1df', implementationMarker);
  assert.doesNotMatch('linux-pc', implementationMarker);
});

test('a device name must still look like one', () => {
  assert.throws(() => deviceNamePolicy('ab'), /3-32/);
  assert.throws(() => deviceNamePolicy('x'.repeat(33)), /3-32/);
  assert.throws(() => deviceNamePolicy('bad name'), /letters, digits/);
  assert.throws(() => deviceNamePolicy(42), /must be a string/);
  assert.equal(deviceNamePolicy('  my-box.local  '), 'my-box.local');
});

test('the default comes from the host name, not from a brand', () => {
  assert.equal(defaultDeviceName('DESKTOP-4F2K9LQ.example.com'), 'DESKTOP-4F2K9LQ');
  assert.equal(defaultDeviceName('a'), 'Linux-PC', 'too short to be a host name');
  assert.equal(defaultDeviceName(''), 'Linux-PC');
  const fallback = defaultDeviceName();
  assert.ok(fallback.length >= 3);
  assert.doesNotMatch(fallback, implementationMarker);
});

test('renaming reports whether anything actually changed', () => {
  const session = { deviceName: 'Lagrange-abcdef' };
  assert.equal(applyDeviceName(session, 'my-box'), true);
  assert.equal(session.deviceName, 'my-box');
  assert.equal(applyDeviceName(session, 'my-box'), false, 'a second call must not force another save');
  assert.equal(applyDeviceName(null, 'my-box'), false);
  assert.equal(applyDeviceName(session, ''), false);
});
