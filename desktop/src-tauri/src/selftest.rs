//! `--selftest`: proves, on the machine it runs on, what the shell promises.
//!
//! `scripts/desktop-selftest.mjs` builds the fixture (a temporary "NeoLuna
//! directory", a stub front-end, a stub configuration), starts a console server
//! the shell must leave alone, runs this sequence, and takes that server away
//! when the line `selftest: drop the server` appears. The report is the last
//! JSON object printed. A window opens and a tray icon appears for half a
//! minute; no account, gateway or real configuration is touched.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::settings::CloseMode;
use crate::shell::{self, Desktop, Phase, MAIN_WINDOW_LABEL, QR_WINDOW_LABEL};

/// Run inside the main page. `desktop_hide` needs no argument, and cannot fail
/// for a reason other than "this page is not allowed": whether it ran is plain
/// to see.
const PROBE: &str = "(function attempt() { \
    if (!window.__TAURI_INTERNALS__) { setTimeout(attempt, 100); return; } \
    window.__TAURI_INTERNALS__.invoke('desktop_hide').catch(function () {}); })()";

/// Run inside the main page. It answers through the window title, which the
/// shell can read: "yes" when the page shows the fixture account, which it can
/// only know by having asked the shell for the console server's data.
const ASK: &str = "document.title = 'selftest:' + (document.body.innerText.includes('\u{2022}\u{2022}\u{2022}\u{2022} 0001') ? 'yes' : 'no')";

/// A 1×1 white PNG. Neither the console server nor the shell looks inside it.
const PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
    0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240, 31, 0, 5, 0,
    1, 255, 137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

#[derive(Serialize)]
struct Report {
    ok: bool,
    checks: BTreeMap<String, bool>,
    ms: BTreeMap<String, u128>,
    failed: Vec<String>,
}

fn record(report: &mut Report, name: &str, passed: bool, started: Instant) {
    report.checks.insert(name.to_string(), passed);
    report.ms.insert(name.to_string(), started.elapsed().as_millis());
    if !passed {
        report.failed.push(name.to_string());
    }
}

fn wait(mut condition: impl FnMut() -> bool, limit: Duration) -> bool {
    let started = Instant::now();
    while started.elapsed() < limit {
        if condition() {
            return true;
        }
        thread::sleep(Duration::from_millis(100));
    }
    condition()
}

fn window(app: &AppHandle, label: &str) -> Option<WebviewWindow> {
    app.get_webview_window(label)
}

/// The shell's own pages, on every platform, are served from this host.
fn on_own_page(app: &AppHandle) -> bool {
    window(app, MAIN_WINDOW_LABEL)
        .and_then(|window| window.url().ok())
        .is_some_and(|url| url.host_str() == Some("tauri.localhost"))
}

/// Asks the main page whether it shows the console server's data, and waits
/// for that answer. The page asks the shell, the shell asks the server.
fn page_shows_data(app: &AppHandle, limit: Duration) -> bool {
    let Some(main) = window(app, MAIN_WINDOW_LABEL) else { return false };
    let _ = main.eval(ASK);
    let shown = wait(
        || matches!(main.title().as_deref(), Ok("selftest:yes")),
        limit,
    );
    let _ = main.set_title("NeoLuna");
    shown
}

fn qr_on_top(app: &AppHandle) -> bool {
    window(app, QR_WINDOW_LABEL)
        .is_some_and(|window| window.is_visible().unwrap_or(false) && window.is_always_on_top().unwrap_or(false))
}

/// Waits for the QR window to close and collects the outcomes it showed.
fn wait_closed(app: &AppHandle) -> (bool, BTreeSet<String>) {
    let mut seen = BTreeSet::new();
    let closed = wait(
        || {
            if let Some(state) = shell::qr_current(app.clone()) {
                seen.insert(format!("{:?}", state.phase));
            }
            window(app, QR_WINDOW_LABEL).is_none()
        },
        Duration::from_secs(14),
    );
    (closed, seen)
}

pub fn run(app: AppHandle, qr_dir: PathBuf) {
    let desktop = app.state::<Desktop>();
    let mut report = Report { ok: false, checks: BTreeMap::new(), ms: BTreeMap::new(), failed: Vec::new() };
    let began = Instant::now();

    // 1. A console server is already on the port: the page shows its data.
    let step = Instant::now();
    let up = wait(|| desktop.phase() == Phase::Up && shell::main_visible(&app), Duration::from_secs(15));
    let shown = up && page_shows_data(&app, Duration::from_secs(10));
    record(&mut report, "console_page_shows_server_data", shown, step);

    // 2. The page is the shell's own, so it can call the shell: the probe hides
    //    the window.
    thread::sleep(Duration::from_millis(500));
    let own = on_own_page(&app);
    if let Some(window) = window(&app, MAIN_WINDOW_LABEL) {
        let _ = window.eval(PROBE);
    }
    let hidden = wait(|| !shell::main_visible(&app), Duration::from_secs(5));
    record(&mut report, "own_page_can_call_the_shell", own && hidden, step);
    let _ = shell::show_main(&app);

    // 3. A QR appears: the window comes, on top of everything.
    let step = Instant::now();
    let file = qr_dir.join("login-qr.png");
    fs::write(&file, PNG).expect("write the QR fixture");
    let opened = wait(|| qr_on_top(&app), Duration::from_secs(10));
    record(&mut report, "qr_window_opens_on_top", opened, step);

    // 4. It goes away unanswered: the outcome is shown, then the window closes.
    let step = Instant::now();
    fs::remove_file(&file).expect("remove the QR fixture");
    let (closed, seen) = wait_closed(&app);
    record(&mut report, "unanswered_qr_is_reported_expired_and_the_window_closes", closed && seen.contains("Expired"), step);

    // 5. A new QR opens the window again, and this time the gateway goes
    //    online right after the QR is gone: confirmed.
    let step = Instant::now();
    fs::write(&file, PNG).expect("write the QR fixture");
    let reopened = wait(|| qr_on_top(&app), Duration::from_secs(10));
    fs::remove_file(&file).expect("remove the QR fixture");
    // What the worker writes the moment a login succeeds.
    fs::write(qr_dir.join("traffic.json"), "{}").expect("write the traffic fixture");
    let (closed, seen) = wait_closed(&app);
    record(
        &mut report,
        "new_qr_reopens_and_a_login_is_reported_confirmed",
        reopened && closed && seen.contains("Confirmed"),
        step,
    );

    // 6. The close button means the tray, not the exit; the tray brings it back.
    let step = Instant::now();
    // The answer the dialog asks for, written down for this run only: the step is
    // about the tray, not about the dialog, which needs a click to answer.
    {
        let desktop = app.state::<Desktop>();
        desktop
            .settings
            .set(desktop.settings.get().with_close_mode(CloseMode::Tray));
    }
    // The shell is asked about the icon in the first second of the run, and a
    // close before it has answered keeps the window open by design.
    let carried = wait(|| crate::tray::present(&app), Duration::from_secs(4));
    if let Some(window) = window(&app, MAIN_WINDOW_LABEL) {
        let _ = window.close();
    }
    let in_tray = wait(|| !shell::main_visible(&app), Duration::from_secs(4));
    let kept = carried && in_tray && window(&app, MAIN_WINDOW_LABEL).is_some();
    record(&mut report, "close_puts_the_window_in_the_tray", kept, step);
    let _ = shell::show_main(&app);
    let back = wait(|| shell::main_visible(&app), Duration::from_secs(4));
    record(&mut report, "window_returns_from_the_tray", back, step);

    // 7. The server the shell did not start goes away. It must bring one up
    //    itself, and the page must show data again.
    let step = Instant::now();
    println!("selftest: drop the server");
    let _ = std::io::stdout().flush();
    let down = wait(|| desktop.phase() != Phase::Up, Duration::from_secs(15));
    let own_up = wait(|| desktop.phase() == Phase::Up, Duration::from_secs(30));
    let again = own_up && page_shows_data(&app, Duration::from_secs(15));
    record(&mut report, "starts_a_console_server_of_its_own", down && again, step);

    // Exit stops the server the shell started; the script checks the port after.
    report.ok = report.failed.is_empty();
    report.ms.insert("total".to_string(), began.elapsed().as_millis());
    println!("{}", serde_json::to_string_pretty(&report).expect("a report of bools and numbers"));
    let _ = std::io::stdout().flush();
    shell::exit_with(&app, i32::from(!report.ok));
}
