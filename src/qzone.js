import { ApiError, BROWSER_UA, isObject, safeNumber } from './util.js';
import { uncertainEffect } from './operations.js';

const unwrap = text => {
  const body = text.trim(), wrapped = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\(\s*([\s\S]*)\s*\);?$/.exec(body);
  return JSON.parse(wrapped ? wrapped[1] : body);
};
export function parseQzoneBody(text) {
  const value = unwrap(text);
  if (!isObject(value)) throw new Error('Invalid Qzone object');
  const codes = ['code', 'subcode'].filter(k => Object.hasOwn(value, k));
  if (!codes.length || codes.some(k => value[k] !== 0)) throw new Error('Qzone response was not an explicit success');
  return value;
}
// A read failure names its stage and bounded numbers only; response text never leaves this module.
export class QzoneFailure extends Error {
  constructor(stage, numbers = []) {
    super(stage); this.stage = stage;
    this.numbers = numbers.map(n => Number.isSafeInteger(n) && Math.abs(n) <= 2147483647 ? n : null);
  }
}
export const qzoneReason = (...errors) => {
  const parts = errors.filter(e => e instanceof QzoneFailure).map(e => [e.stage, ...e.numbers].filter(x => x !== null).join(' '));
  return parts.length ? ` (${parts.join('; ')})` : '';
};
const routed = (route, error) => error instanceof QzoneFailure ? new QzoneFailure(`${route} ${error.stage}`, error.numbers) : error;
export function gtk(key) { let hash = 5381; for (const c of key) hash = (hash * 33 + c.charCodeAt(0)) | 0; return hash & 0x7fffffff; }
export class Qzone {
  constructor(bot, account, { fetcher = fetch, timeoutMs = 10000, maxBytes = 2 * 1024 * 1024 } = {}) {
    this.bot = bot; this.account = account; this.fetcher = fetcher; this.timeoutMs = timeoutMs; this.maxBytes = maxBytes;
  }
  async auth() {
    try {
      const pskey = await this.bot.getPSKey('qzone.qq.com'), skey = await this.bot.getSKey();
      if (![pskey, skey].every(x => typeof x === 'string' && /^[\x21-\x3a\x3c-\x7e]+$/.test(x))) throw new Error();
      return { token: String(gtk(pskey)), cookie: `p_uin=o${this.account}; uin=${this.account}; p_skey=${pskey}; skey=${skey}` };
    } catch { throw new ApiError(1503, 'Independent Qzone session keys are unavailable', 'QZONE_AUTH_UNAVAILABLE'); }
  }
  // A browser posts to Qzone from user.qzone.qq.com with its own cookies and a
  // same-origin fetch. Sending the same headers is what makes this request look
  // like the desktop flow people actually use; the H5 gateway (h5.qzone.qq.com,
  // mobile WebView shape) becomes the fallback instead of the default.
  async request(path, method, params, auth, origin = 'https://user.qzone.qq.com') {
    const url = new URL(`${origin}/proxy/domain/${path}`);
    url.searchParams.set('g_tk', auth.token);
    const form = new URLSearchParams(params);
    if (method === 'GET') for (const [k, v] of form) url.searchParams.set(k, v);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers = {
      'User-Agent': BROWSER_UA,
      Accept: '*/*', 'Accept-Language': 'zh-CN,zh;q=0.9',
      'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty',
      Origin: origin, Cookie: auth.cookie, Referer: `https://user.qzone.qq.com/${this.account}`,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {})
    };
    let reader;
    try {
      const response = await this.fetcher(url, { method, redirect: 'error', signal: controller.signal, headers,
        ...(method === 'POST' ? { body: form.toString() } : {}) });
      if (!response.ok || !response.body) throw new QzoneFailure('http', [response.status]);
      reader = response.body.getReader(); let length = 0; const chunks = [];
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        length += value.length; if (length > this.maxBytes) throw new QzoneFailure('size', [length]); chunks.push(Buffer.from(value));
      }
      const text = Buffer.concat(chunks).toString('utf8');
      try { return parseQzoneBody(text); }
      catch {
        let coded;
        try { coded = unwrap(text); } catch { /* Not JSON at all. */ }
        throw isObject(coded) && ('code' in coded || 'subcode' in coded) ? new QzoneFailure('code', [coded.code, coded.subcode]) : new QzoneFailure('body');
      }
    } finally { clearTimeout(timer); await reader?.cancel().catch(() => {}); }
  }
  async invoke(action, p) {
    const auth = await this.auth(), self = this.account, target = p.target_uin ?? self;
    const base = 'taotao.qzone.qq.com/cgi-bin/';
    const referrer = `https://user.qzone.qq.com/${self}`;
    if (action === 'get_qzone_msg_list') {
      const query = { uin: target, ftype: '0', sort: '0', pos: String(p.pos), num: String(p.num), replynum: '0', code_version: '1', format: 'json' };
      try {
        let r;
        try { r = await this.request(`${base}emotion_cgi_msglist_v6`, 'GET', query, auth); }
        catch (legacy) {
          // user.qzone.qq.com fronts taotao.qzone.qq.com; if that route answers
          // -10000 ("too many users"), fall back once to the h5 gateway, which
          // fronts taotao.qq.com.
          if (!(legacy instanceof QzoneFailure && legacy.stage === 'code' && legacy.numbers[0] === -10000)) throw legacy;
          try { r = await this.request('taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6', 'GET', query, auth, 'https://h5.qzone.qq.com'); }
          catch (fallback) { throw Object.assign(new Error('both routes failed'), { routes: [routed('user', legacy), routed('h5', fallback)] }); }
        }
        if (!Array.isArray(r.msglist)) throw new QzoneFailure('shape');
        return { total: safeNumber(r.total), msglist: r.msglist.map(x => {
          if (typeof x.tid !== 'string' || !x.tid || typeof x.content !== 'string') throw new QzoneFailure('shape item');
          return { tid: x.tid, content: x.content, time: safeNumber(x.created_time), comment_num: safeNumber(x.cmtnum ?? 0),
            is_private: Number(x.secret ?? 0) !== 0, images: (x.pic ?? []).map(p => p.url3 || p.url2 || p.url1 || p.smallurl).filter(x => typeof x === 'string') };
        }) };
      } catch (error) { throw new ApiError(1500, `Qzone list request or response validation failed${qzoneReason(error, ...(error.routes ?? []))}`, 'QZONE_READ_FAILED'); }
    }
    return uncertainEffect(async () => {
      if (action === 'send_qzone_msg') {
        const r = await this.request(`${base}emotion_cgi_publish_v6`, 'POST', { syn_tweet_verson: '1', paramstr: '1', pic_template: '', richtype: '', richval: '',
          special_url: '', subrichtype: '', con: p.content, feedversion: '1', ver: '1', ugc_right: String(p.ugc_right), to_sign: '0', who: '1',
          hostuin: self, code_version: '1', format: 'json', qzreferrer: referrer }, auth);
        const tid = r.t1_tid ?? r.tid;
        if (typeof tid !== 'string' || !tid) throw new Error();
        return { tid, ...(r.t1_time !== undefined || r.now !== undefined ? { time: safeNumber(r.t1_time ?? r.now) } : {}) };
      }
      if (action === 'delete_qzone_msg') {
        await this.request(`${base}emotion_cgi_delete_v6`, 'POST', { hostuin: self, tid: p.tid, t1_source: '1', code_version: '1', format: 'fs', qzreferrer: referrer }, auth);
        return null;
      }
      if (action === 'comment_qzone') {
        const r = await this.request(`${base}emotion_cgi_re_feeds`, 'POST', { qzreferrer: referrer, inCharset: 'utf-8', outCharset: 'utf-8', hostUin: target,
          format: 'json', ref: 'feeds', topicId: `${target}_${p.tid}__1`, feedsType: '100', private: '0', paramstr: '1', richtype: '', richval: '',
          isSignIn: '', uin: self, content: p.content, plat: 'qzone', source: 'ic', platformid: '52' }, auth);
        const id = r.commentid ?? r.commentId;
        if (!['string', 'number'].includes(typeof id) || !String(id)) throw new Error();
        if (typeof id === 'number') safeNumber(id);
        return { comment_id: String(id) };
      }
      if (action === 'like_qzone') {
        const key = `http://user.qzone.qq.com/${target}/mood/${p.tid}`;
        await this.request('w.qzone.qq.com/cgi-bin/likes/internal_dolike_app', 'POST', { qzreferrer: referrer, opuin: self, unikey: key, curkey: key,
          appid: '311', typeid: '0', abstime: String(p.abstime), fid: p.tid, from: '1', active: '0', fupdate: '1', format: 'json' }, auth);
        return null;
      }
      throw new Error('Unknown Qzone operation');
    });
  }
}
