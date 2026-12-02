import * as core from '@acidify/core';

// Exact strings from the pinned core's LoginOps. Never forward exception text:
// it may contain session material. The QR event can race the rejected promise.
export function loginFailure(error) {
  const qr = new Map([
    ['二维码已过期', 'QR_EXPIRED'], ['用户取消了登录', 'QR_CANCELLED'],
    ['未知的二维码状态', 'QR_STATE_UNKNOWN']
  ]);
  if (qr.has(error?.message)) return { code: qr.get(error.message) };
  for (const [type, code, numberField] of [
    [core.UnstableNetworkException, 'LOGIN_NETWORK_UNSTABLE', 'code'],
    [core.WtLoginException, 'LOGIN_REJECTED', 'code'],
    [core.BotOnlineException, 'LOGIN_ONLINE_REJECTED'],
    [core.SessionRenewalException, 'LOGIN_SESSION_REJECTED', 'code'],
    [core.ServiceException, 'LOGIN_SERVICE_FAILED', 'retCode'],
    [core.ServiceInternalException, 'LOGIN_SERVICE_FAILED', 'retCode'],
    [core.WebApiException, 'LOGIN_WEB_API_FAILED', 'statusCode']
  ]) {
    if (error instanceof type) {
      const number = numberField ? error[numberField] : undefined;
      return { code, ...(Number.isInteger(number) && Math.abs(number) <= 2147483647 ? { server_code: number } : {}) };
    }
  }
  return { code: 'LOGIN_FAILED' };
}
