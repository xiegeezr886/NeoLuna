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

export function renewalFailure(error) {
  const serverCode = error?.code;
  if (error instanceof core.SessionRenewalException || error instanceof core.UnstableNetworkException) {
    return { code: error instanceof core.UnstableNetworkException || serverCode === 140022011 || error.unusualSig != null
      ? 'SESSION_VERIFICATION_REQUIRED' : 'SESSION_RENEWAL_REJECTED',
      ...(Number.isInteger(serverCode) && Math.abs(serverCode) <= 2147483647 ? { server_code: serverCode } : {}) };
  }
  const codes = new Set(['SESSION_RENEWAL_DRAIN_TIMEOUT', 'SESSION_RENEWAL_TIMEOUT', 'SESSION_RENEWAL_NO_FRESH_TICKET', 'SESSION_CLOCK_INVALID',
    'SESSION_VERIFICATION_REQUIRED', 'SESSION_RENEWAL_REJECTED']);
  return { code: codes.has(serverCode) ? serverCode : 'SESSION_RENEWAL_FAILED' };
}

// The offline event carries the server's kick title and tip. The text stays in the
// account's own data directory; the log only receives a category.
export function offlineReason(reason) {
  const text = typeof reason === 'string' ? reason.slice(0, 512) : '';
  const category = [
    [/安全验证|设备确认|身份验证|security verification|device verification/i, 'KICKED_VERIFICATION_REQUIRED'],
    [/其他设备|另一台|别处|other device|another device/i, 'KICKED_OTHER_DEVICE'],
    [/风险|异常|冻结|违规|risk|frozen|violat/i, 'KICKED_RISK_CONTROL'],
    [/失效|过期|重新登录|expired|log ?in again/i, 'KICKED_SESSION_EXPIRED'],
    [/主动|手动|自己|manually|signed out/i, 'KICKED_SELF_INITIATED']
  ].find(([pattern]) => pattern.test(text))?.[1] ?? 'KICKED_REASON_UNCLASSIFIED';
  return { text, category };
}

// SnowLuma and NapCat both surface a forced offline as OneBot `notice_type:
// 'bot_offline'` with a short tag and a description. We keep the same shape but
// send our own wording: the server's raw text stays in the account data
// directory, and the application still gets a machine-readable tag plus a
// human-readable line it can act on.
const offlineNotices = {
  KICKED_VERIFICATION_REQUIRED: '服务器要求安全验证，本次会话已结束',
  KICKED_OTHER_DEVICE: '账号在其他设备登录，本次会话已结束',
  KICKED_RISK_CONTROL: '服务器以风控理由终止了本次会话',
  KICKED_SESSION_EXPIRED: '服务器判定本次会话已失效',
  KICKED_SELF_INITIATED: '账号已主动退出登录',
  KICKED_REASON_UNCLASSIFIED: '服务器终止了本次会话，原因未分类'
};

export function offlineNotice(category) {
  return offlineNotices[category] ?? '会话已结束';
}
