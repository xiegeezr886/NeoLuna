import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@acidify/core';
import { loginFailure, offlineReason, renewalFailure } from '../src/backends/login-errors.js';

test('offline reasons map to categories; the server text is returned separately for the account data directory only', () => {
  const cases = [['下线通知: 你的账号已在其他设备登录', 'KICKED_OTHER_DEVICE'], ['提示: 账号存在异常，请重新登录', 'KICKED_RISK_CONTROL'],
    ['请在手机完成安全验证或设备确认', 'KICKED_VERIFICATION_REQUIRED'],
    ['下线通知: 当前登录已失效，请重新登录', 'KICKED_SESSION_EXPIRED'], ['private reason', 'KICKED_REASON_UNCLASSIFIED']];
  for (const [reason, category] of cases) assert.deepEqual(offlineReason(reason), { text: reason, category });
  assert.deepEqual(offlineReason({ toString: () => 'private' }), { text: '', category: 'KICKED_REASON_UNCLASSIFIED' });
  assert.equal(offlineReason('x'.repeat(1000)).text.length, 512);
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
