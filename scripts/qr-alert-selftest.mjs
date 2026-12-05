import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { qrAlertCommands, runInBackground } from '../src/qr-alert.js';

// Puts one alert on screen and plays one chime through the same call the gateway
// makes, so the operator learns before a challenge arrives whether this desktop
// can be reached at all. Nothing here touches QQ, the signer, the gateway or an
// account directory.

function solidPng(width, height, [r, g, b]) {
  const row = Buffer.alloc(width * 3 + 1);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const name = Buffer.from(type, 'ascii'), sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([length, name, data, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const fire = ([command, args, options]) => new Promise(resolve => {
  const started = Date.now();
  // The gateway never waits for an alert, so its child is unref'd. This timer is
  // what keeps the script alive long enough to hear the outcome.
  const timer = setTimeout(() => resolve({ outcome: 'no outcome within 20s', ms: 20000 }), 20000);
  runInBackground(command, args, (error, code) => {
    clearTimeout(timer);
    resolve({ outcome: error ? `failed to start (${error.code ?? error.message})` : `exit code ${code}`, ms: Date.now() - started });
  }, options);
});

const commands = qrAlertCommands[process.platform];
if (!commands) {
  console.error(`No desktop opener is defined for ${process.platform}; a QR stays in the log only.`);
  process.exitCode = 1;
} else {
  const path = join(tmpdir(), 'neoluna-alert-selftest.png');
  writeFileSync(path, solidPng(96, 96, [8, 125, 191]));
  // The window closes itself at the deadline, six seconds from now.
  const opened = await fire(commands.open(path, { title: 'NeoLuna 扫码提醒自检：能看到这个蓝色方块，说明这台电脑能被提醒', deadline: Date.now() + 6000 }));
  const sounded = await fire(commands.sound(1));
  // The exit code proves nothing: powershell.exe answers 0 without running its
  // script when it cannot run it. A chime that came back faster than any
  // startup plus playback did not play, and on Windows a viewer that returned
  // long before its deadline never showed a window.
  const failed = outcome => outcome.startsWith('failed') || outcome.startsWith('no outcome');
  const silent = process.platform === 'win32' && !failed(sounded.outcome) && sounded.ms < 1000;
  const noWindow = process.platform === 'win32' && !failed(opened.outcome) && opened.ms < 5500;
  console.log(`Host platform       ${process.platform}`);
  console.log(`Show the QR window  ${opened.outcome}, ${opened.ms} ms after the call${noWindow ? ' - too quick to have shown a window' : ''}`);
  console.log(`Play the chime      ${sounded.outcome}, ${sounded.ms} ms after the call${silent ? ' - too quick to have played' : ''}`);
  if (failed(opened.outcome) || failed(sounded.outcome) || silent || noWindow) {
    console.error('The desktop cannot be reached this way. Keep the log tail open during challenges, '
      + 'or tell the operator where the QR is written.');
    process.exitCode = 1;
  } else console.log('A blue square should be on screen for a few seconds and one chime should have played. If the square was missing, '
    + 'this desktop cannot be reached this way: keep the log tail open during challenges.');
}
