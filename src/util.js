export class ApiError extends Error {
  constructor(retcode, message, code = 'ERROR') {
    super(message);
    this.retcode = retcode;
    this.code = code;
  }
}

export const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v);
export const now = () => Math.floor(Date.now() / 1000);
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// The two places NeoLuna speaks HTTP itself (Qzone's web CGI and image CDN
// downloads) present the same client. Keeping one string avoids the case where
// one path looks like a browser and the other looks like a script.
export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function decimal(value, name = 'id') {
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw new ApiError(1400, `${name} must be an exact integer`, 'INVALID_ID');
  if (!['number', 'string', 'bigint'].includes(typeof value) || !/^[1-9]\d*$/.test(String(value)))
    throw new ApiError(1400, `${name} must be a positive decimal integer`, 'INVALID_ID');
  return String(value);
}

export function safeNumber(value, name = 'value', min = 0) {
  if (!['number', 'string', 'bigint'].includes(typeof value) || !/^-?\d+$/.test(String(value)))
    throw new ApiError(1400, `${name} must be an integer`, 'INVALID_NUMBER');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min)
    throw new ApiError(1400, `${name} is outside the JSON safe integer range`, 'PRECISION_LOSS');
  return n;
}

export function messageId(value) {
  const n = safeNumber(value, 'message_id', 1);
  if (n > 2147483647) throw new ApiError(1400, 'message_id exceeds int32', 'INVALID_ID');
  return n;
}

export function boolean(value, fallback = false) {
  if (value === undefined) return fallback;
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  throw new ApiError(1400, 'Invalid boolean parameter', 'INVALID_PARAMETER');
}

export function failed(error) {
  return { status: 'failed', retcode: error instanceof ApiError ? error.retcode : 1500,
    data: null, message: error instanceof ApiError ? error.message : 'Internal operation failed',
    wording: error instanceof ApiError ? error.code : 'INTERNAL_ERROR' };
}
