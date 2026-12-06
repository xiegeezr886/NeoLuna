//! The tray preferences, kept in the app's data directory.

use std::{fs, io, path::{Path, PathBuf}, sync::Mutex};

use serde::{Deserialize, Serialize};

/// What the window's close button does. `Ask` shows the two ways to leave and
/// lets the choice be remembered; the other two are that remembered answer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloseMode {
    #[default]
    Ask,
    Tray,
    Quit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// The close button: ask, put the window in the tray, or quit. A file written
    /// before this preference existed has `close_to_tray` instead, which the
    /// migration below reads so an operator's old choice is not thrown away.
    #[serde(default)]
    pub close_mode: CloseMode,
    /// The minimize button puts the window in the tray instead of the taskbar.
    #[serde(default = "on")]
    pub minimize_to_tray: bool,
    /// A QR this shell shows rings for it, as the gateway rings for one it shows itself.
    #[serde(default = "on")]
    pub qr_sound: bool,
    /// Only read: the pre-0.15 spelling of `close_mode`.
    #[serde(default, skip_serializing)]
    close_to_tray: Option<bool>,
}

fn on() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Settings { close_mode: CloseMode::Ask, minimize_to_tray: true, qr_sound: true, close_to_tray: None }
    }
}

impl Settings {
    /// The mode to act on, after folding in a file that still says `close_to_tray`.
    pub fn close_mode(&self) -> CloseMode {
        match (self.close_to_tray, self.close_mode) {
            (Some(false), CloseMode::Ask) => CloseMode::Quit,
            (_, mode) => mode,
        }
    }

    /// A copy with a new close mode; the legacy field is cleared so the two
    /// spellings can never disagree.
    pub fn with_close_mode(self, mode: CloseMode) -> Settings {
        Settings { close_mode: mode, close_to_tray: None, ..self }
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
    fn preferences_default_to_asking_and_a_damaged_file_is_ignored() {
        assert_eq!(load(None), Settings::default());
        assert_eq!(Settings::default().close_mode(), CloseMode::Ask);
        let t = tempfile::tempdir().unwrap();
        let path = t.path().join("nested").join("settings.json");
        let store = Store::new(Some(path.clone()));
        assert_eq!(store.get(), Settings::default());
        let quiet = Settings { close_mode: CloseMode::Quit, minimize_to_tray: false, qr_sound: false, ..Settings::default() };
        store.set(quiet);
        assert_eq!(load(Some(&path)), quiet, "saved through the missing directory");
        // A file written before `close_mode` existed keeps the answer it had.
        fs::write(&path, "{\"close_to_tray\": false}").unwrap();
        let old = load(Some(&path));
        assert_eq!(old.close_mode(), CloseMode::Quit, "the old toggle reads as the new mode");
        assert!(old.minimize_to_tray && old.qr_sound, "an absent field is on");
        fs::write(&path, "broken").unwrap();
        assert_eq!(load(Some(&path)).close_mode(), CloseMode::Ask);
    }
}
