//! Where the main window was, and how big. Kept in the data directory with
//! everything else the shell writes.
//!
//! Axolotl uses `tauri-plugin-window-state` for this and saves *only* position,
//! size and maximized state, "because saving VISIBLE causes the `visible: false`
//! to not take effect". The rule is kept; the plugin is not, because it writes
//! under the user's profile, which a guarded machine may refuse to an unknown
//! program (measured on 2026-12-05: every write under AppData denied, the
//! project directory allowed).

use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Geometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// The smallest window that is still a window: a damaged file cannot make it disappear.
pub const MIN_WIDTH: u32 = 400;
pub const MIN_HEIGHT: u32 = 300;

pub fn load(path: &Path) -> Option<Geometry> {
    let geometry: Geometry = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    (geometry.width >= MIN_WIDTH && geometry.height >= MIN_HEIGHT).then_some(geometry)
}

/// The place and size are those of the normal state: a maximized window
/// reports the whole screen, and restoring to that would leave nothing to
/// un-maximize to. Whether it was maximized is remembered beside them.
///
/// As in the window-state plugin: the position of the frame, the size of the
/// page. `set_size` sizes the page, so a frame size stored here would be added
/// to the frame again on every start (measured: 1792×1196 came back 1814×1252).
pub fn save(window: &WebviewWindow, path: &Path) {
    let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) else {
        return;
    };
    let maximized = window.is_maximized().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    let mut geometry = load(path).unwrap_or(Geometry {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized,
    });
    if !maximized && !minimized {
        geometry = Geometry { x: position.x, y: position.y, width: size.width, height: size.height, maximized };
    }
    geometry.maximized = maximized;
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(path, serde_json::to_vec_pretty(&geometry).unwrap_or_default());
}

/// Puts the window back: position, size and maximized state, and nothing else.
pub fn restore(window: &WebviewWindow, geometry: Geometry) {
    // Only onto a screen that exists. A monitor that was unplugged must not put
    // the window out of reach.
    if let Ok(monitors) = window.available_monitors() {
        let on_screen = monitors.iter().any(|monitor| {
            let origin = monitor.position();
            let size = monitor.size();
            geometry.x >= origin.x
                && geometry.x < origin.x + size.width as i32
                && geometry.y >= origin.y
                && geometry.y < origin.y + size.height as i32
        });
        if on_screen {
            let _ = window.set_position(PhysicalPosition::new(geometry.x, geometry.y));
        }
    }
    let _ = window.set_size(PhysicalSize::new(geometry.width, geometry.height));
    if geometry.maximized {
        let _ = window.maximize();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_geometry_is_kept_and_a_damaged_one_is_ignored() {
        let t = tempfile::tempdir().unwrap();
        let path = t.path().join("nested").join("window.json");
        assert_eq!(load(&path), None);
        let geometry = Geometry { x: -1920, y: 40, width: 1180, height: 760, maximized: true };
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, serde_json::to_vec(&geometry).unwrap()).unwrap();
        assert_eq!(load(&path), Some(geometry), "a window on a second monitor to the left is a place");
        for (text, why) in [
            ("{ not json", "unreadable"),
            (r#"{"x":0,"y":0,"width":10,"height":760,"maximized":false}"#, "too narrow"),
            (r#"{"x":0,"y":0,"width":1180,"height":0,"maximized":false}"#, "too flat"),
        ] {
            std::fs::write(&path, text).unwrap();
            assert_eq!(load(&path), None, "{why}");
        }
    }
}
