import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, symlinkSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as core from '@acidify/core';
import { temporary } from './helpers.js';
import { MediaFiles } from '../src/media.js';
import { AcidifyAdapter, normalizeIncoming } from '../src/backends/acidify-adapter.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA0cAAAAASUVORK5CYII=', 'base64');
test('uploads resolve inside the dedicated root and bound input size before reading', async t => {
  const root = temporary(t), uploads = join(root, 'uploads'); mkdirSync(uploads); writeFileSync(join(uploads, 'image.png'), png);
  writeFileSync(join(root, 'outside.txt'), 'private');
  const media = new MediaFiles(uploads, core, 1024);
  const image = await media.image('image.png'); assert.equal(image.width, 1); assert.equal(image.height, 1); assert.equal(image.format, core.ImageFormat.PNG);
  assert.deepEqual(Buffer.from(await media.read(`base64://${png.toString('base64')}`)), png);
  for (const source of ['../outside.txt', join(root, 'outside.txt'), 'https://example.org/a', 'file:///x', 'base64://%%%=', 'base64://AB==', 'missing'])
    await assert.rejects(media.read(source), { code: 'INVALID_MEDIA' });
  writeFileSync(join(uploads, 'large.bin'), Buffer.alloc(1025));
  await assert.rejects(media.read('large.bin'), { code: 'INVALID_MEDIA' });
  symlinkSync(root, join(uploads, 'escape'), 'junction');
  await assert.rejects(media.read('escape/outside.txt'), { code: 'INVALID_MEDIA' });
});

test('image, SILK, MP4, reply and JSON builders are prepared before the first send', async t => {
  const root = temporary(t); writeFileSync(join(root, 'image.png'), png); writeFileSync(join(root, 'audio.silk'), Buffer.from('\x02#!SILK_V3sample'));
  writeFileSync(join(root, 'video.mp4'), Buffer.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]));
  const calls = [], buildCalls = [];
  const adapter = new AcidifyAdapter({ async sendGroupMessage(peer, build) {
    calls.push(peer); build(new Proxy({}, { get: (_, method) => (...args) => buildCalls.push([method, args]) })); return { sequence: 1n, sendTime: 1n };
  } }, '1', { uploadRoot: root });
  const message = [
    { type: 'reply', data: { id: '1' } }, { type: 'image', data: { file: 'image.png' } },
    { type: 'record', data: { file: 'audio.silk', duration: 2 } },
    { type: 'video', data: { file: 'video.mp4', thumb: 'image.png', duration: 3, width: 16, height: 9 } },
    { type: 'json', data: { data: '{"app":"example"}' } }
  ];
  await adapter.send('group', '20', message, { 1: { scene: 'group', peer: '20', sequence: '9007199254740993' } });
  assert.deepEqual(calls, [20n]); assert.deepEqual(buildCalls.map(x => x[0]), ['reply', 'image', 'record', 'video', 'lightApp']);
  assert.equal(buildCalls[0][1][0], 9007199254740993n); assert.equal(buildCalls[2][1][1], 2n);
  await assert.rejects(adapter.send('group', '20', [{ type: 'text', data: { text: 'do not partially send' } }, { type: 'image', data: { file: 'missing' } }]), { code: 'INVALID_MEDIA' });
  assert.equal(calls.length, 1);
});

test('recall maps private and group sequences and preserves unknown effects', async () => {
  const calls = [], adapter = new AcidifyAdapter({
    async recallFriendMessage(...args) { calls.push(args); }, async recallGroupMessage(...args) { calls.push(args); throw new Error('lost'); }
  }, '1');
  await adapter.recall({ scene: 'private', peer: '2', sequence: '9007199254740993' });
  await assert.rejects(adapter.recall({ scene: 'group', peer: '20', sequence: '1' }), { code: 'OUTCOME_UNKNOWN' });
  assert.deepEqual(calls, [[2n, 9007199254740993n], [20n, 1n]]);
});

test('image downloads use bounded official HTTPS links and return a real local file', async t => {
  const root = temporary(t), media = new MediaFiles(join(root, 'uploads'), core, 1024);
  let calls = 0;
  const fetcher = async (url, options) => { calls++; assert.equal(options.redirect, 'error'); return new Response(png); };
  const result = await media.downloadImage('https://multimedia.nt.qq.com/image', fetcher);
  assert.deepEqual(readFileSync(result.file), png); assert.equal(result.size, png.length);
  for (const url of ['https://example.org/image', 'http://127.0.0.1/image', 'https://qq.com.evil.example/a', 'https://user:secret@qq.com/a'])
    await assert.rejects(media.downloadImage(url, fetcher), { code: 'MEDIA_DOWNLOAD_FAILED' });
  assert.equal(calls, 1);
  await assert.rejects(media.downloadImage('https://qpic.cn/image', async () => new Response(Buffer.alloc(1025))), { code: 'MEDIA_DOWNLOAD_FAILED' });
});

test('incoming media preserve opaque download handles and replies retain unmapped protocol identity', () => {
  const make = (type, values) => Object.create(core.BotIncomingSegment[type].prototype, Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])));
  const segments = [make('Image', { fileId: 'resource', width: 1, height: 2 }), make('Reply', { sequence: 9n, senderUin: 2n, timestamp: 1n })];
  const value = normalizeIncoming(core, { scene: { name: 'GROUP' }, peerUin: 20n, senderUin: 2n, sequence: 10n, timestamp: 2n,
    clientSequence: 10n, random: 1, messageUid: 11n, segments: { asJsReadonlyArrayView: () => segments } });
  assert.equal(value.message[0].data.file, 'resource'); assert.equal(value.message[1].data.sequence, '9');
});
