import { spawn } from 'node:child_process';
import { isObject, safeNumber } from './util.js';

// NeoLuna runs hidden with stdout in a log file, so until now a QR — the one step
// only a human can perform — was announced by a single line in that file. For a
// login that only costs a re-run. For a device challenge with a three-minute
// deadline it turns an answerable demand into a kick, which is the exact failure
// the challenge lane exists to remove. This policy says how a QR is brought to
// the operator: on screen, and audible. `console` is the local console server
// (scripts/console.js); when its desktop app is listening, the app shows the QR
// in its own window and this process opens none, so one QR never opens two.
export const qrAlertDefaults = Object.freeze({ open: true, sound: true, remindMs: 30000, console: 'http://127.0.0.1:6712' });

export function qrAlertPolicy(input) {
  if (input === undefined) input = {};
  if (!isObject(input) || Object.keys(input).some(key => !Object.hasOwn(qrAlertDefaults, key)))
    throw new Error('acidify.qrAlert contains an unknown option or is not an object');
  const policy = { ...qrAlertDefaults, ...input };
  for (const key of ['open', 'sound']) if (typeof policy[key] !== 'boolean') throw new Error(`qrAlert.${key} must be boolean`);
  policy.remindMs = safeNumber(policy.remindMs, 'qrAlert.remindMs', 0);
  // 0 switches reminders off. Anything faster than five seconds is an alarm clock,
  // not a reminder, for a window that lasts three minutes.
  if (policy.remindMs > 600000 || (policy.remindMs > 0 && policy.remindMs < 5000))
    throw new Error('qrAlert.remindMs must be 0 or between 5000 and 600000');
  // null disables the handshake. The console server listens on 127.0.0.1 only and
  // refuses any other Host, so nothing but that literal origin is accepted.
  if (policy.console !== null) {
    const match = typeof policy.console === 'string' ? /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(policy.console) : null;
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535)
      throw new Error('qrAlert.console must be null or http://127.0.0.1:<port>');
  }
  return policy;
}

// One loopback request, bounded in time, never thrown: the answer decides whether
// this process opens a QR window or leaves it to the desktop app. A server that
// is down, slow or foreign all mean the same thing — nobody else is showing it.
export async function desktopListening(url, { timeoutMs = 600 } = {}) {
  if (!url) return false;
  try {
    const response = await fetch(`${url}/api/desktop`, { headers: { 'X-NeoLuna-Console': '1' }, signal: AbortSignal.timeout(timeoutMs) });
    return response.ok && (await response.json()).listening === true;
  } catch { return false; }
}

// Fire-and-forget: hidden, without stdio, never awaited, and unref'd so it never
// keeps the gateway alive. It is deliberately not detached: on Windows a
// detached process has no console, and powershell.exe then exits with status 0
// without executing a line of its script (measured on 2026-12-04: the chime
// returned in 105 ms and played nothing). An alert that cannot be shown must
// never reach the session, and a missing opener on a headless host (xdg-open,
// paplay) reports itself only through an asynchronous error event. `done` exists
// for the self-test, which is the only caller that listens.
//
// `windowsHide` is Node's STARTF_USESHOWWINDOW/SW_HIDE. It hides the console a
// child would create, and with it the first window the child shows: measured on
// 2026-12-05, the QR window below came up with WS_EX_TOPMOST set and
// IsWindowVisible false. A command that shows a window of its own therefore
// opts out; it shares the gateway's console instead of creating one.
export function runInBackground(command, args, done = () => {}, { windowsHide = true } = {}) {
  try {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide });
    child.on('error', done);
    child.on('close', code => done(null, code));
    child.unref();
  } catch (error) { done(error); }
}

// A stock wave is played directly so the desktop sound scheme cannot mute it.
// The first one present on the installation wins. PlaySync keeps PowerShell
// alive until the sound has finished; the system sound can only be started, so
// the process waits for it instead.
const windowsSounds = ['Windows Notify Messaging.wav', 'Windows Notify System Generic.wav', 'Windows Exclamation.wav']
  .map(name => `C:\\Windows\\Media\\${name}`);
const windowsSound = count => {
  const plays = action => Array.from({ length: count }, () => action).join('; ');
  return `$f = ${windowsSounds.map(path => `'${path}'`).join(',')} | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1; `
    + `if ($f) { $p = New-Object System.Media.SoundPlayer $f; ${plays('$p.PlaySync()')} } `
    + `else { ${plays('[System.Media.SystemSounds]::Exclamation.Play(); Start-Sleep -Milliseconds 800')} }`;
};
// Windows shows the QR in a window of its own, always on top. A background
// process cannot take the foreground, so a viewer opened from the hidden gateway
// lands *behind* what is on screen: on 2026-12-04 the login QR opened in Photos
// at 22:49:50 and was not seen before it expired at 22:51:52. A topmost window
// does not need focus to be seen. It closes itself once the QR file is gone —
// the worker removes it on every way out of the QR state — or at the challenge
// deadline. The image is drawn at a whole-number scale with nearest-neighbour
// sampling so the modules stay crisp for a phone camera, and the file is read
// once into memory so the worker can still delete it. -EncodedCommand carries
// the script as UTF-16: a path with spaces or a Chinese caption needs no quoting.
const psLiteral = value => `'${String(value).replace(/'/g, "''")}'`;
const windowsViewerScript = (path, title, deadline) => `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$path = ${psLiteral(path)}
$title = ${psLiteral(title)}
$deadline = ${Number.isFinite(deadline) && deadline > 0 ? Math.trunc(deadline) : 0}
$image = [Drawing.Image]::FromStream((New-Object IO.MemoryStream(,[IO.File]::ReadAllBytes($path))))
$hardLimit = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 960000
$form = New-Object Windows.Forms.Form
$form.Text = $title
$form.FormBorderStyle = 'FixedDialog'
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.ShowInTaskbar = $true
$form.BackColor = 'White'
$form.ClientSize = New-Object Drawing.Size(440, 516)
$box = New-Object Windows.Forms.PictureBox
$box.SetBounds(20, 16, 400, 400)
$box.Add_Paint({
  param($sender, $event)
  $fit = [Math]::Min(400 / $image.Width, 400 / $image.Height)
  $graphics = $event.Graphics
  if ($fit -ge 1) {
    $scale = [Math]::Floor($fit)
    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::Half
  } else {
    $scale = $fit
    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  }
  $width = [int]($image.Width * $scale)
  $height = [int]($image.Height * $scale)
  $graphics.Clear([Drawing.Color]::White)
  $graphics.DrawImage($image, [int]((400 - $width) / 2), [int]((400 - $height) / 2), $width, $height)
})
$label = New-Object Windows.Forms.Label
$label.SetBounds(12, 428, 416, 76)
$label.TextAlign = 'MiddleCenter'
try { $label.Font = New-Object Drawing.Font('Microsoft YaHei UI', 13, [Drawing.FontStyle]::Bold) } catch { }
$form.Controls.Add($box)
$form.Controls.Add($label)
$script:shownLeft = -1
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 250
$timer.Add_Tick({
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if (!([IO.File]::Exists($path)) -or $now -ge $hardLimit -or ($deadline -gt 0 -and $now -ge $deadline)) { $timer.Stop(); $form.Close(); return }
  if ($deadline -gt 0) {
    $left = [int][Math]::Ceiling(($deadline - $now) / 1000)
    if ($left -ne $script:shownLeft) {
      $script:shownLeft = $left
      $label.Text = $title
      if ($left -gt 0) { $label.Text = $title + [char]10 + '剩余 ' + [string]$left + ' 秒' }
    }
  } else { $label.Text = $title }
})
$timer.Start()
[void][Windows.Forms.Application]::Run($form)
$image.Dispose()
`;
export const qrAlertTitles = Object.freeze({ login: 'QQ 登录：请用手机 QQ 扫码', challenge: '设备确认：请立即用手机 QQ 扫码' });
export const qrAlertCommands = {
  win32: {
    open: (path, { title = qrAlertTitles.login, deadline = null } = {}) => ['powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(windowsViewerScript(path, title, deadline), 'utf16le').toString('base64')],
      // The window has to be seen; see runInBackground for why this one is not hidden.
      { windowsHide: false }],
    sound: count => ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsSound(count)]]
  },
  darwin: { open: path => ['open', [path]], sound: () => ['afplay', ['/System/Library/Sounds/Glass.aiff']] },
  linux: { open: path => ['xdg-open', [path]], sound: () => ['paplay', ['/usr/share/sounds/freedesktop/stereo/complete.oga']] }
};

export class QrAlert {
  constructor(policy, backend, { platform = process.platform, run = runInBackground, log = console.log,
    setInterval: interval = globalThis.setInterval, clearInterval: cancel = globalThis.clearInterval, now = Date.now,
    desktop = desktopListening } = {}) {
    this.policy = qrAlertPolicy(policy); this.backend = backend; this.platform = platform;
    this.run = run; this.log = log; this.setInterval = interval; this.clearInterval = cancel; this.now = now;
    this.desktop = desktop; this.timer = undefined; this.path = null;
    // Set when the desktop app has taken the QR on show(): the reminder must not ring for it then.
    this.handed = false;
  }
  start() {
    this.backend.on('qr', path => this.show(path));
    // The window closes on confirmation, cancellation, expiry or the end of the
    // session, and each of those is a state change away from awaiting_user.
    this.backend.on('state', state => { if (state !== 'awaiting_user') this.stopReminding(); });
    return this;
  }
  stopReminding() {
    if (this.timer !== undefined) { this.clearInterval(this.timer); this.timer = undefined; }
  }
  show(path) {
    if (typeof path !== 'string' || !path) return;
    this.path = path;
    // The lane publishes `blocking` before the core generates the challenge QR,
    // so a QR that arrives under it is a demand; any other QR is a login.
    const challenge = this.backend.verification?.blocking === true;
    const deadline = this.backend.verification?.deadline_at;
    const commands = qrAlertCommands[this.platform];
    this.handed = false;
    if (commands) {
      const open = this.policy.open
        ? () => {
          const [command, args, options] = commands.open(path, {
            title: challenge ? qrAlertTitles.challenge : qrAlertTitles.login,
            deadline: challenge && Number.isFinite(deadline) ? deadline : null });
          this.run(command, args, undefined, options);
        }
        : null;
      // Whoever shows the QR rings for it. The desktop app shows the QR in its
      // own window and rings when it is listening, so one QR is never shown
      // twice or rung for twice — and a gateway in WSL, which has neither a
      // window nor a sound to give on the Windows desktop, has both that way.
      // Only a "no" does both here. The answer arrives after this call has
      // returned, and the reminder below must not depend on it.
      if (this.desktop && this.policy.console) {
        let answer;
        try { answer = this.desktop(this.policy.console); } catch { answer = false; }
        Promise.resolve(answer).then(listening => {
          if (listening) this.handed = true;
          else this.alertHere(open);
        }, () => this.alertHere(open));
      } else this.alertHere(open);
    }
    // The entry point already prints where a login QR is. A demand is the one
    // case where a person has to act now, so it gets its own countdown.
    if (!challenge) return;
    this.stopReminding();
    this.announce(false);
    if (this.policy.remindMs > 0) {
      this.timer = this.setInterval(() => this.announce(true), this.policy.remindMs);
      // The reminder must not be what keeps a stopping gateway alive.
      this.timer?.unref?.();
    }
  }
  // This process is the one showing the QR: the window, then the bell for it.
  alertHere(open) {
    if (open) open();
    if (this.policy.sound) this.run(...qrAlertCommands[this.platform].sound(this.backend.verification?.blocking === true ? 3 : 1));
  }
  announce(reminder) {
    const deadline = this.backend.verification?.deadline_at;
    const left = Number.isFinite(deadline) ? Math.max(0, Math.ceil((deadline - this.now()) / 1000)) : null;
    // The countdown in the log goes on whichever side shows the QR; the bell of a reminder is the app's too once handed over.
    if (reminder && this.policy.sound && !this.handed) {
      const commands = qrAlertCommands[this.platform];
      if (commands) this.run(...commands.sound(1));
    }
    this.log(`${reminder ? 'Still waiting for the device confirmation' : 'DEVICE CONFIRMATION REQUIRED'} — `
      + `${left === null ? 'a short time' : `${left}s`} left: scan ${this.path} with QQ on the phone. Requests stay blocked until then.`);
  }
}
