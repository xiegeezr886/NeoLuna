import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, cqString } from '../src/message.js';

test('CQ escapes are decoded once and round trip without turning text into segments', () => {
  const text = '[CQ:at,qq=123] & &#91; ,';
  assert.deepEqual(parseMessage(cqString([{ type: 'text', data: { text } }])), [{ type: 'text', data: { text } }]);
  assert.deepEqual(parseMessage('[CQ:at,qq=all] hello&#91;x&#93;&amp;'), [
    { type: 'at', data: { qq: 'all' } }, { type: 'text', data: { text: ' hello[x]&' } }]);
});
test('strings, single objects, arrays, and auto_escape have distinct correct behavior', () => {
  const segment = { type: 'text', data: { text: 'hello' } };
  assert.deepEqual(parseMessage('hello'), [segment]);
  assert.deepEqual(parseMessage(segment), [segment]);
  assert.deepEqual(parseMessage([segment]), [segment]);
  assert.deepEqual(parseMessage('[CQ:image,file=x]', true), [{ type: 'text', data: { text: '[CQ:image,file=x]' } }]);
});
test('malformed, lossy, unknown and empty messages fail instead of partial sending', () => {
  for (const input of ['', null, [], '[CQ:at,qq=1', '[CQ:at,qq=1,qq=2]', '[CQ:unknown,file=x]', '[CQ:record,file=x]',
    { type: 'at', data: { qq: 9007199254740992 } }, { type: 'text', data: { text: 'hi', unsupported: 'x' } }])
    assert.throws(() => parseMessage(input));
});
