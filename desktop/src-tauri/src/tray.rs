//! The system tray. Adapted from Axolotl Launcher's `apps/app/src/lightweight_mode.rs`
//! (GPL-3.0-only; see the frontend's `src/vendor/axolotl/NOTICE.md`): the tray
//! is built with `TrayIconBuilder::with_id`, its menu is rebuilt through a
//! generation counter and a 50 ms debounce, and a left click shows the window.
//! The Minecraft instances are gone; in their place are the QR window and the
//! three tray preferences.

use std::{sync::Mutex, time::Duration};

use tauri::{
    AppHandle, Manager,
    menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use crate::settings::CloseMode;
use crate::shell;

const TRAY_ID: &str = "main";

struct TrayLabels {
    show: &'static str,
    hide: &'static str,
    qr: &'static str,
    close_ask: &'static str,
    close_tray: &'static str,
    close_quit: &'static str,
    minimize_to_tray: &'static str,
    qr_sound: &'static str,
    quit: &'static str,
}

fn tray_labels(locale: &str) -> TrayLabels {
    if locale == "zh-CN" {
        TrayLabels {
            show: "显示 NeoLuna 控制台",
            hide: "隐藏到托盘",
            qr: "显示二维码",
            close_ask: "关闭窗口时询问",
            close_tray: "关闭窗口时收进托盘",
            close_quit: "关闭窗口时退出",
            minimize_to_tray: "最小化时收进托盘",
            qr_sound: "二维码出现时响铃",
            quit: "退出",
        }
    } else if locale == "zh-TW" {
        TrayLabels {
            show: "顯示 NeoLuna 主控台",
            hide: "隱藏到系統匣",
            qr: "顯示 QR 碼",
            close_ask: "關閉視窗時詢問",
            close_tray: "關閉視窗時收進系統匣",
            close_quit: "關閉視窗時結束",
            minimize_to_tray: "最小化時收進系統匣",
            qr_sound: "QR 碼出現時響鈴",
            quit: "結束",
        }
    } else {
        TrayLabels {
            show: "Show the NeoLuna console",
            hide: "Hide to tray",
            qr: "Show the QR code",
            close_ask: "Ask when closing",
            close_tray: "Close to the tray",
            close_quit: "Quit when closing",
            minimize_to_tray: "Minimize to the tray",
            qr_sound: "Ring when a QR code appears",
            quit: "Quit",
        }
    }
}

/// The three languages the pages have, chosen the same way (`src/i18n.ts`).
fn language() -> String {
    let locale = sys_locale::get_locale()
        .unwrap_or_default()
        .to_lowercase()
        .replace('_', "-");
    if locale.starts_with("zh") {
        if ["zh-tw", "zh-hk", "zh-mo", "zh-hant"]
            .iter()
            .any(|prefix| locale.starts_with(prefix))
        {
            "zh-TW".to_string()
        } else {
            "zh-CN".to_string()
        }
    } else {
        String::new()
    }
}

/// Counts rebuild requests so that a burst of them costs one rebuild.
#[derive(Default)]
pub struct TrayUpdate(Mutex<u64>);

pub fn schedule_tray_menu_update(app: &AppHandle) {
    let generation = {
        let state = app.state::<TrayUpdate>();
        let Ok(mut generation) = state.0.lock() else {
            return;
        };
        *generation = generation.wrapping_add(1);
        *generation
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        {
            let state = app.state::<TrayUpdate>();
            let Ok(current) = state.0.lock() else {
                return;
            };
            if *current != generation {
                return;
            }
        }
        if let Err(error) = rebuild_tray_menu(&app) {
            log::warn!("Failed to update tray menu: {error}");
        }
    });
}

fn rebuild_tray_menu(app: &AppHandle) -> Result<(), String> {
    let labels = tray_labels(&language());
    let settings = app.state::<shell::Desktop>().settings.get();
    let qr_present = shell::qr_present(app);
    let show =
        MenuItem::with_id(app, "show", labels.show, true, None::<&str>).map_err(|error| error.to_string())?;
    let hide = MenuItem::with_id(app, "hide", labels.hide, shell::main_visible(app), None::<&str>)
        .map_err(|error| error.to_string())?;
    // The close button's three answers, one ticked: the page shows the same
    // choice, and the dialog's "remember" writes the same field.
    let mode = settings.close_mode();
    let close_ask = CheckMenuItem::with_id(app, "close-ask", labels.close_ask, true, mode == CloseMode::Ask, None::<&str>)
        .map_err(|error| error.to_string())?;
    let close_tray =
        CheckMenuItem::with_id(app, "close-tray", labels.close_tray, true, mode == CloseMode::Tray, None::<&str>)
            .map_err(|error| error.to_string())?;
    let close_quit =
        CheckMenuItem::with_id(app, "close-quit", labels.close_quit, true, mode == CloseMode::Quit, None::<&str>)
            .map_err(|error| error.to_string())?;
    let minimize_to_tray = CheckMenuItem::with_id(
        app,
        "minimize-to-tray",
        labels.minimize_to_tray,
        true,
        settings.minimize_to_tray,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let qr_sound = CheckMenuItem::with_id(app, "qr-sound", labels.qr_sound, true, settings.qr_sound, None::<&str>)
        .map_err(|error| error.to_string())?;
    let quit =
        MenuItem::with_id(app, "quit", labels.quit, true, None::<&str>).map_err(|error| error.to_string())?;
    let qr = MenuItem::with_id(app, "qr", labels.qr, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let first_separator =
        PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;
    let second_separator =
        PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;
    let mut items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![&show, &hide];
    if qr_present {
        // Only while there is one to show.
        items.push(&qr);
    }
    items.extend_from_slice(&[
        &first_separator,
        &close_ask,
        &close_tray,
        &close_quit,
        &minimize_to_tray,
        &qr_sound,
        &second_separator,
        &quit,
    ]);
    let menu = Menu::with_items(app, &items).map_err(|error| error.to_string())?;
    with_tray(app, |tray| tray.set_menu(Some(menu)).map_err(|error| error.to_string()))
        .ok_or_else(|| "Tray icon is unavailable".to_string())?
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "show" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = shell::show_main(&app);
            });
        }
        "hide" => shell::hide_main(app),
        "qr" => shell::show_qr(app),
        "close-ask" | "close-tray" | "close-quit" => {
            let mode = match id {
                "close-tray" => CloseMode::Tray,
                "close-quit" => CloseMode::Quit,
                _ => CloseMode::Ask,
            };
            let desktop = app.state::<shell::Desktop>();
            desktop.settings.set(desktop.settings.get().with_close_mode(mode));
            schedule_tray_menu_update(app);
        }
        "minimize-to-tray" => {
            let desktop = app.state::<shell::Desktop>();
            let mut settings = desktop.settings.get();
            settings.minimize_to_tray = !settings.minimize_to_tray;
            desktop.settings.set(settings);
            schedule_tray_menu_update(app);
        }
        "qr-sound" => {
            let desktop = app.state::<shell::Desktop>();
            let mut settings = desktop.settings.get();
            settings.qr_sound = !settings.qr_sound;
            desktop.settings.set(settings);
            schedule_tray_menu_update(app);
        }
        "quit" => shell::exit(app),
        _ => {}
    }
}

/// The icon itself. Building it with an id makes the crate register a GUID, and
/// Windows 11 records such an icon nowhere: no `NotifyIconSettings` entry, no
/// place in the tray. Keeping the handle and letting the crate register by path
/// is what makes it show up.
pub struct TrayHandle(Mutex<Option<tauri::tray::TrayIcon>>);

fn with_tray<R>(app: &AppHandle, f: impl FnOnce(&tauri::tray::TrayIcon) -> R) -> Option<R> {
    let state = app.try_state::<TrayHandle>()?;
    let guard = state.0.lock().ok()?;
    guard.as_ref().map(f)
}

pub fn init(app: &AppHandle) {
    app.manage(TrayUpdate::default());
    let tray = TrayIconBuilder::new()
        .icon(
            app.default_window_icon()
                .expect("missing default app icon")
                .clone(),
        )
        .tooltip("NeoLuna")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| handle_menu_event(app, event.id.as_ref()))
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                let app = tray.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = shell::show_main(&app);
                });
            }
        })
        .build(app)
        .expect("failed to create system tray");
    app.manage(TrayHandle(Mutex::new(Some(tray))));
    log::info!("tray icon created (Windows 11 may keep it in the overflow area)");
    // A first NIM_ADD right after logon is sometimes swallowed by the shell: the
    // tray window exists, `tray_by_id` answers, and nothing is ever recorded in
    // NotifyIconSettings. Hiding and showing it again makes the shell take it.
    let retry = app.clone();
    std::thread::spawn(move || {
        for attempt in 1..=3 {
            std::thread::sleep(std::time::Duration::from_millis(1200 * attempt as u64));
            let shown = with_tray(&retry, |tray| (tray.set_visible(false), tray.set_visible(true)));
            match shown {
                Some((Ok(()), Ok(()))) => log::info!("tray icon shown again (attempt {attempt})"),
                Some((hide, show)) => log::warn!("tray visibility refused on attempt {attempt}: hide={hide:?} show={show:?}"),
                None => log::warn!("the tray handle is gone on attempt {attempt}"),
            }
        }
    });
    schedule_tray_menu_update(app);
}

/// Whether the shell actually holds a tray icon. Windows 11 puts new icons in
/// the overflow area, and an operator who has not found it there would hide the
/// window into a tray they cannot open; hiding checks this first.
pub fn present(app: &AppHandle) -> bool {
    with_tray(app, |_| ()).is_some()
}
