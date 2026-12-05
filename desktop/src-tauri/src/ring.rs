//! The bell for a QR. Whoever shows the QR rings for it: the gateway's own
//! alert (`src/qr-alert.js`) leaves the window and the bell to this shell when
//! it is listening — a gateway in WSL has neither on the Windows desktop — and
//! does both itself otherwise, so one QR is not shown twice nor rung for twice.
//!
//! The sounds are the gateway's: on Windows the first of its wave files that
//! the installation has, else the system's exclamation; elsewhere the system's
//! own player, with the same command the gateway uses.

use std::{thread::{self, JoinHandle}, time::Duration};

/// Between two rings of one alert.
const PAUSE: Duration = Duration::from_millis(300);

/// `windowsSounds` in `src/qr-alert.js`, in its order: the first one present wins.
#[cfg(windows)]
const WAVES: [&str; 3] = [
    r"C:\Windows\Media\Windows Notify Messaging.wav",
    r"C:\Windows\Media\Windows Notify System Generic.wav",
    r"C:\Windows\Media\Windows Exclamation.wav",
];

/// `times` is 1 for a login and 3 for a device confirmation, as the gateway rings.
pub fn ring(times: usize) {
    start(times, beep);
}

/// The sounds are waited for, each of them, so that three do not land on the
/// same moment; the poller that asks for them is not.
fn start(times: usize, sound: impl Fn() -> bool + Send + 'static) -> Option<JoinHandle<()>> {
    thread::Builder::new()
        .name("qr-bell".into())
        .spawn(move || {
            for n in 0..times {
                if n > 0 {
                    thread::sleep(PAUSE);
                }
                if !sound() {
                    log::warn!("the bell for the QR could not be played");
                }
            }
        })
        .ok()
}

#[cfg(windows)]
fn beep() -> bool {
    use windows::{
        Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_FILENAME, SND_NODEFAULT, SND_SYNC},
        core::PCWSTR,
    };
    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(Some(0)).collect()
    }
    // SND_SYNC waits for the sound; SND_NODEFAULT keeps a missing file silent
    // here, so that the system's exclamation is played instead.
    unsafe {
        if let Some(path) = WAVES.iter().find(|path| std::path::Path::new(path).is_file()) {
            let path = wide(path);
            PlaySoundW(PCWSTR::from_raw(path.as_ptr()), None, SND_FILENAME | SND_SYNC | SND_NODEFAULT).as_bool()
        } else {
            let alias = wide("SystemExclamation");
            PlaySoundW(PCWSTR::from_raw(alias.as_ptr()), None, SND_ALIAS | SND_SYNC).as_bool()
        }
    }
}

#[cfg(not(windows))]
fn beep() -> bool {
    use std::process::{Command, Stdio};
    let (player, sound) = if cfg!(target_os = "macos") {
        ("afplay", "/System/Library/Sounds/Glass.aiff")
    } else {
        ("paplay", "/usr/share/sounds/freedesktop/stereo/complete.oga")
    };
    Command::new(player)
        .arg(sound)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};

    #[test]
    fn the_bell_rings_as_often_as_asked_and_does_not_hold_up_the_caller() {
        let rings = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&rings);
        let called = thread::spawn(move || {
            let before = std::time::Instant::now();
            // A sound takes as long as a pause, as a real one does.
            let bell = start(3, move || {
                counted.fetch_add(1, Ordering::SeqCst);
                thread::sleep(PAUSE);
                true
            });
            (before.elapsed(), bell)
        });
        let (waited, bell) = called.join().unwrap();
        // The three sounds together take at least three pauses: a caller that
        // waited for them would still be waiting.
        assert!(waited < PAUSE, "the caller waited {waited:?} for the bell");
        bell.unwrap().join().unwrap();
        assert_eq!(rings.load(Ordering::SeqCst), 3);
        start(0, || -> bool { panic!("no ring was asked for") }).unwrap().join().unwrap();
    }
}
