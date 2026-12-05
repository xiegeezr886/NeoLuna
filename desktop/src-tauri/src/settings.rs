//! The three tray preferences, kept in the app's data directory.

use std::{fs, io, path::{Path, PathBuf}, sync::Mutex};

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// The close button puts the window in the tray instead of closing it.
    #[serde(default = "on")]
    pub close_to_tray: bool,
    /// The minimize button puts the window in the tray instead of the taskbar.
    #[serde(default = "on")]
    pub minimize_to_tray: bool,
    /// A QR this shell shows rings for it, as the gateway rings for one it shows itself.
    #[serde(default = "on")]
    pub qr_sound: bool,
}

fn on() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Settings { close_to_tray: true, minimize_to_tray: true, qr_sound: true }
    }
}

/// An unreadable file is the same as an absent one: the preferences are a
/// convenience, and a damaged one must not keep the shell from starting.
pub fn load(path: Option<&Path>) -> Settings {
    path.and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn save(path: Option<&Path>, settings: Settings) -> io::Result<()> {
    let Some(path) = path else { return Ok(()) };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, serde_json::to_vec_pretty(&settings)?)
}

pub struct Store {
    path: Option<PathBuf>,
    value: Mutex<Settings>,
}

impl Store {
    pub fn new(path: Option<PathBuf>) -> Self {
        let value = load(path.as_deref());
        Store { path, value: Mutex::new(value) }
    }

    pub fn get(&self) -> Settings {
        *self.value.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Changing a preference saves it; a file that cannot be written is logged
    /// and otherwise ignored, since the choice still applies to this run.
    pub fn set(&self, settings: Settings) {
        *self.value.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = settings;
        if let Err(error) = save(self.path.as_deref(), settings) {
            log::warn!("cannot save the tray preferences: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_preferences_are_on_unless_the_file_says_otherwise_and_a_damaged_file_is_ignored() {
        assert_eq!(load(None), Settings::default());
        assert_eq!(Settings::default(), Settings { close_to_tray: true, minimize_to_tray: true, qr_sound: true });
        let t = tempfile::tempdir().unwrap();
        let path = t.path().join("nested").join("settings.json");
        let store = Store::new(Some(path.clone()));
        assert_eq!(store.get(), Settings::default());
        let mute = Settings { close_to_tray: false, minimize_to_tray: true, qr_sound: false };
        store.set(mute);
        assert_eq!(load(Some(&path)), mute, "saved through the missing directory");
        // A file written before the third preference existed still reads.
        fs::write(&path, "{\"close_to_tray\": false}").unwrap();
        assert_eq!(load(Some(&path)), Settings { close_to_tray: false, minimize_to_tray: true, qr_sound: true }, "an absent field is on");
        fs::write(&path, "broken").unwrap();
        assert_eq!(load(Some(&path)), Settings::default());
    }
}
