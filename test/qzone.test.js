import test from 'node:test';
import assert from 'node:assert/strict';
import { Qzone, parseQzoneBody, gtk } from '../src/qzone.js';
import { prepareOperation } from '../src/operations.js';

function fixture(reply, options = {}) {
  const calls = [], keys = [];
  const qzone = new Qzone({ async getPSKey(domain) { keys.push(domain); return 'private-pskey'; }, async getSKey() { return 'private-skey'; } }, '10001', {
    async fetcher(url, init) { calls.push({ url: new URL(url), ...init }); return typeof reply === 'function' ? reply(url, init) : new Response(reply, { status: 200 }); }, ...options
  });
  return { qzone, calls, keys };
}
test('Qzone only accepts data JSON or anchored JSONP with explicit success', () => {
  assert.deepEqual(parseQzoneBody('_Callback({"code":0});'), { code: 0 });
  assert.deepEqual(parseQzoneBody('frameElement.callback({"subcode":0});'), { subcode: 0 });
  for (const source of ['{}', '{"code":1}', '{"code":"0"}', '_Callback({"code":0}); evil()', '({code:0})', 'x({"code":0,"subcode":1})'])
    assert.throws(() => parseQzoneBody(source));
});
test('Qzone read uses independently supplied keys, fixed HTTPS origin and validated list shape', async () => {
  const f = fixture('{"code":0,"total":1,"msglist":[{"tid":"t","content":"hello","created_time":1}]}');
  const r = await f.qzone.invoke('get_qzone_msg_list', prepareOperation('get_qzone_msg_list', {}));
  assert.equal(r.msglist[0].content, 'hello'); assert.deepEqual(f.keys, ['qzone.qq.com']);
  assert.equal(f.calls[0].url.origin, 'https://user.qzone.qq.com'); assert.equal(f.calls[0].redirect, 'error');
  assert.match(f.calls[0].headers['User-Agent'], /Mozilla\/5\.0 .*Chrome\//);
  assert.equal(f.calls[0].headers['Sec-Fetch-Site'], 'same-origin');
  assert.equal(f.calls[0].headers.Origin, 'https://user.qzone.qq.com');
  assert.equal(f.calls[0].url.searchParams.get('g_tk'), String(gtk('private-pskey')));
  assert.ok(!JSON.stringify(r).includes('private-'));
  await assert.rejects(fixture('{"code":0}').qzone.invoke('get_qzone_msg_list', { pos: 0, num: 20 }), { code: 'QZONE_READ_FAILED' });
});
test('Qzone read failures name a stage and bounded numbers only', async () => {
  const read = (reply, options) => fixture(reply, options).qzone.invoke('get_qzone_msg_list', { pos: 0, num: 20 });
  const prefix = 'Qzone list request or response validation failed';
  const cases = [
    ['{"code":-3001,"subcode":0,"message":"private-text"}', `${prefix} (code -3001 0)`],
    ['<html>private-text</html>', `${prefix} (body)`],
    ['{"total":0}', `${prefix} (body)`],
    ['{"code":0}', `${prefix} (shape)`],
    ['{"code":0,"total":0,"msglist":[{"tid":1}]}', `${prefix} (shape item)`]
  ];
  for (const [reply, message] of cases) {
    const error = await read(reply).catch(e => e);
    assert.equal(error.code, 'QZONE_READ_FAILED', reply); assert.equal(error.message, message);
    assert.equal(error.message.includes('private'), false);
  }
  const http = await read(() => new Response('private-text', { status: 403 })).catch(e => e);
  assert.equal(http.message, `${prefix} (http 403)`);
  const large = await read('{"code":0,"padding":"1234567890"}', { maxBytes: 8 }).catch(e => e);
  assert.equal(large.message, `${prefix} (size 33)`);
});
test('Qzone read falls back once to the h5 gateway on -10000 and reports both routes when that fails too', async () => {
  const byOrigin = replies => url => new Response(replies[new URL(url).origin]);
  const list = '{"code":0,"total":0,"msglist":[]}';
  const retried = fixture(byOrigin({ 'https://user.qzone.qq.com': '{"code":-10000,"subcode":-2,"message":"private-text"}', 'https://h5.qzone.qq.com': list }));
  assert.deepEqual(await retried.qzone.invoke('get_qzone_msg_list', { pos: 0, num: 20 }), { total: 0, msglist: [] });
  assert.equal(retried.calls.length, 2);
  assert.equal(retried.calls[1].url.origin, 'https://h5.qzone.qq.com');
  assert.equal(retried.calls[1].url.pathname, '/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6');
  assert.equal(retried.calls[1].headers.Referer, 'https://user.qzone.qq.com/10001');
  assert.deepEqual([...retried.calls[1].url.searchParams.keys()].sort(), [...retried.calls[0].url.searchParams.keys()].sort());
  const both = fixture(byOrigin({ 'https://user.qzone.qq.com': '{"code":-10000,"subcode":-2}', 'https://h5.qzone.qq.com': '{"code":-3001,"subcode":0,"message":"private-text"}' }));
  const error = await both.qzone.invoke('get_qzone_msg_list', { pos: 0, num: 20 }).catch(e => e);
  assert.equal(error.code, 'QZONE_READ_FAILED');
  assert.equal(error.message, 'Qzone list request or response validation failed (user code -10000 -2; h5 code -3001 0)');
  const other = fixture(byOrigin({ 'https://user.qzone.qq.com': '{"code":-5,"subcode":0}' }));
  assert.equal((await other.qzone.invoke('get_qzone_msg_list', { pos: 0, num: 20 }).catch(e => e)).message, 'Qzone list request or response validation failed (code -5 0)');
  assert.equal(other.calls.length, 1);
});
test('Qzone publish requires a real receipt and preserves explicitly selected privacy', async () => {
  const f = fixture('{"code":0,"tid":"new-id","t1_time":"100"}');
  const p = prepareOperation('send_qzone_msg', { content: 'hello' });
  assert.equal(p.ugc_right, 64);
  assert.deepEqual(await f.qzone.invoke('send_qzone_msg', p), { tid: 'new-id', time: 100 });
  assert.equal(new URLSearchParams(f.calls[0].body).get('ugc_right'), '64');
  for (const response of ['{"code":0}', '{"code":5,"message":"private-key"}', '<html>expired</html>']) {
    const bad = fixture(response);
    await assert.rejects(bad.qzone.invoke('send_qzone_msg', p), error => error.code === 'OUTCOME_UNKNOWN' && !error.message.includes('private'));
    assert.equal(bad.calls.length, 1);
  }
});
test('Qzone delete, comment and like preserve ownership and never return an empty comment receipt', async () => {
  const f = fixture('{"code":0,"commentid":"c"}');
  await f.qzone.invoke('delete_qzone_msg', { tid: 't' });
  assert.equal(new URLSearchParams(f.calls[0].body).get('hostuin'), '10001');
  assert.deepEqual(await f.qzone.invoke('comment_qzone', { tid: 't', target_uin: '10002', content: 'hi' }), { comment_id: 'c' });
  assert.equal(new URLSearchParams(f.calls[1].body).get('topicId'), '10002_t__1');
  await f.qzone.invoke('like_qzone', { tid: 't', target_uin: '10002', abstime: 10 });
  assert.equal(new URLSearchParams(f.calls[2].body).get('unikey'), 'http://user.qzone.qq.com/10002/mood/t');
  await assert.rejects(fixture('{"code":0}').qzone.invoke('comment_qzone', { tid: 't', content: 'hi' }), { code: 'OUTCOME_UNKNOWN' });
});
test('Qzone transport size limits, deadlines and key failures have bounded redacted results', async () => {
  const tooLarge = fixture('{"code":0,"padding":"1234567890"}', { maxBytes: 8 });
  await assert.rejects(tooLarge.qzone.invoke('delete_qzone_msg', { tid: 't' }), { code: 'OUTCOME_UNKNOWN' });
  const timeout = fixture((_url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('private')), { once: true })), { timeoutMs: 20 });
  await assert.rejects(timeout.qzone.invoke('delete_qzone_msg', { tid: 't' }), { code: 'OUTCOME_UNKNOWN' });
  const missing = new Qzone({ async getPSKey() { throw new Error('private'); } }, '1', { fetcher() { throw new Error('must not request'); } });
  await assert.rejects(missing.invoke('send_qzone_msg', { content: 'x', ugc_right: 64 }), { code: 'QZONE_AUTH_UNAVAILABLE' });
});
