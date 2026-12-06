//! NeoLuna desktop console.
//!
//! The console in a window, drawn by this app's own Vue pages from what the
//! local console server answers; a system tray it retreats to; and the QR
//! window. The tray and the single-instance plugin are taken from Axolotl
//! Launcher (`apps/app`), and so is the rule for what is remembered of the
//! window; the status card is built from its Vue components. Both are
//! GPL-3.0-only, and so is this program; see `src/vendor/axolotl/NOTICE.md`.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod console;
mod integrity;
mod qr;
mod ring;
mod selftest;
mod server;
mod settings;
mod shell;
mod tray;
mod window_state;


use tauri::Manager;
use tauri_plugin_log::{Target, TargetKind};

fn main() {
    let launch = shell::Launch::parse(std::env::args().skip(1)).unwrap_or_else(|error| {
        eprintln!("neoluna-desktop: {error}");
        std::process::exit(2);
    });

    // Everything the shell writes stays with NeoLuna's other data: the WebView2
    // profile, the logs, the exports, the window position and the tray
    // preferences.
    let data = shell::data_dir(&launch);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // A second launch must show the console. The main window may be
            // hidden in the tray, so focusing it is not enough (Axolotl #490).
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = shell::show_main(&app);
            });
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(
            // `targets` replaces the plugin's defaults: one of them writes under
            // the user's profile, which a guarded machine refuses to an unknown
            // program. The shell keeps its log with NeoLuna's data instead.
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                // The console counts in the operator's clock; the log does too.
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                .targets([Target::new(TargetKind::Folder {
                    path: data.join("logs"),
                    file_name: Some("desktop".into()),
                })])
                .build(),
        )
        .setup(move |app| {
            app.manage(shell::Desktop::new(launch, data));
            shell::setup(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            shell::desktop_status,
            shell::desktop_retry,
            shell::desktop_hide,
            shell::desktop_exit,
            shell::desktop_close_choice,
            shell::desktop_set_close_mode,
            shell::qr_current,
            shell::console_overview,
            shell::console_actions,
            shell::console_check,
            shell::console_export_events,
        ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(shell::on_run_event);
}
