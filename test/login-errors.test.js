import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@acidify/core';
import { loginFailure } from '../src/backends/login-errors.js';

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
