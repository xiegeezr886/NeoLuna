import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@acidify/core';
import { loginFailure, offlineReason, renewalFailure } from '../src/backends/login-errors.js';

// `push_state` separates three wire shapes that used to collapse into one
// string: TEXT (title/tips present), EMPTY (the server sent two empty fields,
// which the core joins as ": ") and NO_SEPARATOR (the text never had ": ").
test('offline reasons map to categories; the server text is returned separately for the account data directory only', () => {
  const cases = [
    ['下线通知: 你的账号已在其他设备登录', 'KICKED_OTHER_DEVICE', { push_state: 'TEXT', push: { title: '下线通知', tips: '你的账号已在其他设备登录' } }],
    ['提示: 账号存在异常，请重新登录', 'KICKED_RISK_CONTROL', { push_state: 'TEXT', push: { title: '提示', tips: '账号存在异常，请重新登录' } }],
    ['请在手机完成安全验证或设备确认', 'KICKED_VERIFICATION_REQUIRED', { push_state: 'NO_SEPARATOR' }],
    ['下线通知: 当前登录已失效，请重新登录', 'KICKED_SESSION_EXPIRED', { push_state: 'TEXT', push: { title: '下线通知', tips: '当前登录已失效，请重新登录' } }],
    ['private reason', 'KICKED_REASON_UNCLASSIFIED', { push_state: 'NO_SEPARATOR' }]
  ];
  for (const [reason, category, extra] of cases) assert.deepEqual(offlineReason(reason), { text: reason, category, ...extra });
  assert.deepEqual(offlineReason({ toString: () => 'private' }), { text: '', category: 'KICKED_NO_TEXT', push_state: 'NO_SEPARATOR' });
  assert.equal(offlineReason('x'.repeat(1000)).text.length, 512);
});

// KickNTResponse carries tips_title (f4) and tips_content (f3) and nothing else:
// no timestamp, no code. SnowLuma's parser reads exactly those two fields, so an
// empty push is a wire-format property, not a classification gap.
test('an empty push and a heartbeat rejection are named instead of left unclassified', () => {
  assert.deepEqual(offlineReason(''), { text: '', category: 'KICKED_NO_TEXT', push_state: 'NO_SEPARATOR' });
  assert.deepEqual(offlineReason('   '), { text: '   ', category: 'KICKED_NO_TEXT', push_state: 'NO_SEPARATOR' });
  // Real captures from 2026-12-03: the core joins two empty fields into ": ".
  assert.deepEqual(offlineReason(': '), { text: ': ', category: 'KICKED_NO_TEXT', push_state: 'EMPTY' });
  assert.deepEqual(offlineReason(' :  '), { text: ' :  ', category: 'KICKED_NO_TEXT', push_state: 'EMPTY' });
  assert.deepEqual(offlineReason('心跳包返回错误码 -100'), { text: '心跳包返回错误码 -100', category: 'KICKED_HEARTBEAT_REJECTED', push_state: 'NO_SEPARATOR', server_code: -100 });
  assert.deepEqual(offlineReason('你已离线: '), { text: '你已离线: ', category: 'KICKED_REASON_UNCLASSIFIED', push_state: 'TEXT', push: { title: '你已离线', tips: '' } });
});

test('login failures classify exact pinned QR errors without forwarding arbitrary text', () => {
  for (const [message, code] of [['二维码已过期', 'QR_EXPIRED'], ['用户取消了登录', 'QR_CANCELLED'], ['未知的二维码状态', 'QR_STATE_UNKNOWN']])
    assert.deepEqual(loginFailure(new Error(message)), { code });
  for (const error of [null, new Error('二维码已过期 private-session'), new Error('private-token'), { code: 237 }])
    assert.deepEqual(loginFailure(error), { code: 'LOGIN_FAILED' });
});

test('network verification error preserves only its category and bounded numeric code', () => {
  const error = new core.UnstableNetworkException('private-tag', 'private-message', 'https://private-url.invalid/');
  assert.deepEqual(loginFailure(error), { code: 'LOGIN_NETWORK_UNSTABLE', server_code: 237 });
});

test('renewal classifies a device challenge without exposing challenge material', () => {
  for (const code of [140022011, 42]) {
    const error = Object.create(core.SessionRenewalException.prototype);
    Object.defineProperties(error, { code: { value: code }, unusualSig: { value: null } });
    assert.deepEqual(renewalFailure(error), { code: code === 140022011 ? 'SESSION_VERIFICATION_REQUIRED' : 'SESSION_RENEWAL_REJECTED', server_code: code });
  }
  assert.deepEqual(renewalFailure(new Error('private session data')), { code: 'SESSION_RENEWAL_FAILED' });
});

test('service and web diagnostics read declared numeric fields and omit invalid values', () => {
  for (const [type, field, expected] of [
    [core.ServiceException, 'retCode', 'LOGIN_SERVICE_FAILED'],
    [core.ServiceInternalException, 'retCode', 'LOGIN_SERVICE_FAILED'],
    [core.WebApiException, 'statusCode', 'LOGIN_WEB_API_FAILED']
  ]) {
    for (const number of [403, -1, 2 ** 40, 'private-token']) {
      const error = Object.create(type.prototype);
      Object.defineProperty(error, field, { value: number });
      assert.deepEqual(loginFailure(error), { code: expected, ...([403, -1].includes(number) ? { server_code: number } : {}) });
    }
  }
});
