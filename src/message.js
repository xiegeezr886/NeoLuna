import { ApiError, decimal, isObject, messageId, safeNumber } from './util.js';

const unescape = (s, param = false) => s.replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&#44;/g, param ? ',' : '&#44;').replace(/&amp;/g, '&');
const escape = (s, param = false) => String(s).replace(/&/g, '&amp;').replace(/\[/g, '&#91;').replace(/\]/g, '&#93;').replace(/,/g, param ? '&#44;' : ',');

// Decode wire syntax independently of the stricter outbound segment schema.
export function decodeCQ(input) {
  const segments = [];
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf('[CQ:', cursor);
    if (start < 0) { segments.push({ type: 'text', data: { text: unescape(input.slice(cursor)) } }); break; }
    if (start > cursor) segments.push({ type: 'text', data: { text: unescape(input.slice(cursor, start)) } });
    const end = input.indexOf(']', start);
    if (end < 0) throw new ApiError(1400, 'Unterminated CQ segment', 'INVALID_MESSAGE');
    const [type, ...pairs] = input.slice(start + 4, end).split(',');
    const data = Object.create(null);
    for (const pair of pairs) {
      const equal = pair.indexOf('=');
      if (equal < 1 || Object.hasOwn(data, pair.slice(0, equal)))
        throw new ApiError(1400, 'Malformed CQ parameter', 'INVALID_MESSAGE');
      data[pair.slice(0, equal)] = unescape(pair.slice(equal + 1), true);
    }
    if (segments.length >= 256) throw new ApiError(1400, 'Too many CQ segments', 'INVALID_MESSAGE');
    segments.push({ type, data });
    cursor = end + 1;
  }
  if (segments.length > 256) throw new ApiError(1400, 'Too many CQ segments', 'INVALID_MESSAGE');
  return segments;
}

export function parseMessage(input, autoEscape = false) {
  const segments = typeof input === 'string'
    ? (autoEscape ? [{ type: 'text', data: { text: input } }] : decodeCQ(input))
    : (Array.isArray(input) ? input : [input]);
  if (!segments.length || segments.length > 256) throw new ApiError(1400, 'Message must contain 1–256 segments', 'INVALID_MESSAGE');
  const result = segments.map(segment => {
    if (!isObject(segment) || !isObject(segment.data)) throw new ApiError(1400, 'Invalid segment', 'INVALID_MESSAGE');
    const { type, data } = segment;
    let normalized;
    switch (type) {
      case 'text':
        if (typeof data.text !== 'string') throw new ApiError(1400, 'Text must be a string', 'INVALID_MESSAGE');
        normalized = { text: data.text }; break;
      case 'at': normalized = { qq: data.qq === 'all' ? 'all' : decimal(data.qq, 'at.qq') }; break;
      case 'face': {
        const id = safeNumber(data.id, 'face.id');
        if (id > 2147483647) throw new ApiError(1400, 'face.id exceeds int32', 'INVALID_MESSAGE');
        normalized = { id: String(id) }; break;
      }
      case 'reply': normalized = { id: String(messageId(data.id)) }; break;
      case 'image':
      case 'record':
      case 'video': {
        if (typeof data.file !== 'string' || !data.file || data.file.length > 65536) throw new ApiError(1400, 'Media requires a bounded file reference', 'INVALID_MESSAGE');
        normalized = { file: data.file };
        if (type !== 'image') normalized.duration = safeNumber(data.duration, 'duration', 1);
        if (type === 'video') {
          normalized.width = safeNumber(data.width, 'width', 1); normalized.height = safeNumber(data.height, 'height', 1);
          if (normalized.width > 32768 || normalized.height > 32768 || typeof data.thumb !== 'string' || !data.thumb) throw new ApiError(1400, 'Video requires dimensions and thumbnail', 'INVALID_MESSAGE');
          normalized.thumb = data.thumb;
        }
        break;
      }
      case 'json':
        if (typeof data.data !== 'string' || data.data.length > 32768) throw new ApiError(1400, 'Invalid JSON segment', 'INVALID_MESSAGE');
        try { JSON.parse(data.data); } catch { throw new ApiError(1400, 'Invalid JSON segment', 'INVALID_MESSAGE'); }
        normalized = { data: data.data }; break;
      default: throw new ApiError(1405, `Unsupported message segment: ${String(type)}`, 'UNSUPPORTED_SEGMENT');
    }
    if (Object.keys(data).some(key => !Object.hasOwn(normalized, key)))
      throw new ApiError(1405, `Unsupported ${type} parameter`, 'UNSUPPORTED_PARAMETER');
    return { type, data: normalized };
  });
  if (!result.some(s => s.type !== 'text' || s.data.text.length)) throw new ApiError(1400, 'Empty message', 'INVALID_MESSAGE');
  if (JSON.stringify(result).length > 65536) throw new ApiError(1400, 'Message too large', 'INVALID_MESSAGE');
  if (result.filter(s => s.type === 'reply').length > 1) throw new ApiError(1400, 'Multiple replies are unsupported', 'INVALID_MESSAGE');
  return result;
}

export function cqString(segments) {
  return segments.map(s => s.type === 'text' ? escape(s.data.text) :
    `[CQ:${s.type}${Object.entries(s.data).map(([k, v]) => `,${k}=${escape(v, true)}`).join('')}]`).join('');
}
