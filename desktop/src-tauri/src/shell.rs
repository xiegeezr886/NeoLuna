//! The shell's state, its windows, and the loop that watches the console server.
//!
//! The console server (`scripts/console.js`, 127.0.0.1 only) is asked once a
//! second whether a QR is waiting. That poll is also how the gateway learns
//! that this shell is listening (`/api/desktop`). It therefore goes on while
//! the window is in the tray, and a QR that cannot be shown in a window is
//! shown some other way: having said "here", the shell has to deliver — and
//! ring for it, since a gateway that knows this shell is listening rings itself.

use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::Engine as _;
use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_opener::OpenerExt;

use crate::{
    console::{Endpoint, HttpError},
    qr::{self, Action},
    ring,
    server::{self, Missing, Step, Target},
    settings::{CloseMode, Store},
    tray,
    window_state,
};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const QR_WINDOW_LABEL: &str = "qr";
/// How often the console server is asked about a QR.
const TICK: Duration = Duration::from_secs(1);
/// One unanswered poll proves nothing; two say the server is down.
const DOWN_AFTER: u32 = 2;
/// Axolotl's fallback: a window whose page has not reported itself by then is
/// shown anyway, so a page that cannot load never leaves an invisible window.
const SHOW_FALLBACK: Duration = Duration::from_secs(4);
const QR_EVENT: &str = "qr://state";
/// How long a device confirmation may wait before it is rung for again, as
/// often as the gateway rings for its own window (`acidify.qrAlert.remindMs`).
const REMIND_MS: u64 = 30_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Phase {
    Connecting,
    Starting,
    Up,
    Failed,
    NoHome,
    NoNode,
}

/// What `desktop_status` returns; the status page is written from it.
#[derive(Clone, Debug, Serialize)]
pub struct Status {
    pub phase: Phase,
    /// The console server's own last output, when it refused to start.
    pub detail: Option<String>,
    pub port: u16,
    pub console_url: Option<String>,
    /// What the close button does, and whether it asks first.
    pub close_mode: crate::settings::CloseMode,
    /// Kept for pages written before `close_mode`: true only in `Tray` mode.
    pub close_to_tray: bool,
    pub minimize_to_tray: bool,
    pub qr_sound: bool,
    /// The app's version, as the Tauri configuration states it.
    pub version: String,
}

#[derive(Clone, Debug)]
pub struct Launch {
    pub port: u16,
    pub home: Option<PathBuf>,
    pub config: Option<PathBuf>,
    /// The console's front-end build, from `config.desktop.local.json` only.
    pub ui_dir: Option<PathBuf>,
    pub node: Option<PathBuf>,
    pub selftest: bool,
    /// Where `--selftest` writes its QR fixture: the data directory the fixture observes.
    pub qr_dir: Option<PathBuf>,
}

impl Launch {
    pub const DEFAULT_PORT: u16 = 6712;

    /// Command line, then environment (`NEOLUNA_HOME`, `NEOLUNA_NODE`), then
    /// `config.desktop.local.json` in the project directory, then what can be
    /// found from where the shell was started.
    pub fn parse(args: impl IntoIterator<Item = String>) -> Result<Launch, String> {
        let args: Vec<String> = args.into_iter().collect();
        fn value<'a>(args: &'a [String], index: &mut usize, flag: &str) -> Result<&'a str, String> {
            *index += 1;
            args.get(*index)
                .map(String::as_str)
                .ok_or_else(|| format!("{flag} needs a value"))
        }
        let (mut port, mut home, mut config, mut node, mut selftest, mut qr_dir) =
            (None, None, None, None, false, None);
        let mut index = 0;
        while let Some(arg) = args.get(index) {
            match arg.as_str() {
                "--port" => {
                    let text = value(&args, &mut index, "--port")?;
                    let number = text
                        .parse::<u16>()
                        .ok()
                        .filter(|number| *number > 0)
                        .ok_or_else(|| format!("--port must be a number from 1 to 65535, not {text}"))?;
                    port = Some(number);
                }
                "--home" => home = Some(PathBuf::from(value(&args, &mut index, "--home")?)),
                "--config" => config = Some(PathBuf::from(value(&args, &mut index, "--config")?)),
                "--node" => node = Some(PathBuf::from(value(&args, &mut index, "--node")?)),
                "--selftest" => selftest = true,
                "--qr-dir" => qr_dir = Some(PathBuf::from(value(&args, &mut index, "--qr-dir")?)),
                other => return Err(format!("unknown option {other}")),
            }
            index += 1;
        }
        let home = home
            .or_else(|| std::env::var_os("NEOLUNA_HOME").map(PathBuf::from))
            .or_else(|| {
                let starts = [std::env::current_dir().ok(), exe_dir()]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>();
                server::discover_home(&starts)
            });
        let mut ui_dir = None;
        if let Some(home) = &home {
            let file = server::settings(home);
            port = port.or(file.port);
            config = config.or(file.config);
            ui_dir = file.ui_dir;
        }
        let node = node.or_else(|| std::env::var_os("NEOLUNA_NODE").map(PathBuf::from));
        Ok(Launch {
            port: port.unwrap_or(Self::DEFAULT_PORT),
            home,
            config,
            ui_dir,
            node,
            selftest,
            qr_dir,
        })
    }

    /// What starting the console server takes, or why it cannot be started.
    /// A directory that was named explicitly is not swapped for a discovered
    /// one when it turns out not to hold the project: it is reported instead.
    pub fn target(&self) -> Result<Target, Missing> {
        self.target_with(std::env::var_os("PATH").as_deref())
    }

    /// `target` with the search path given, so that it can be asked without one.
    pub fn target_with(&self, path: Option<&std::ffi::OsStr>) -> Result<Target, Missing> {
        let home = self
            .home
            .clone()
            .filter(|home| server::is_home(home))
            .ok_or(Missing::NoHome)?;
        let node = server::find_node(self.node.as_deref(), &home, path).ok_or(Missing::NoNode)?;
        Ok(Target {
            home,
            node,
            config: self.config.clone(),
            ui_dir: self.ui_dir.clone(),
            port: self.port,
        })
    }
}

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
}

/// Where the shell keeps what it writes: the WebView2 profile, the logs, the
/// window position and the tray preferences. With NeoLuna's other data when
/// the project directory is known, so that everything about an installation
/// is in one place and nothing depends on what a machine lets an unknown
/// program write under its profile. Otherwise next to the executable.
pub fn data_dir(launch: &Launch) -> PathBuf {
    if let Some(dir) = std::env::var_os("NEOLUNA_DESKTOP_DATA") {
        return PathBuf::from(dir);
    }
    launch
        .home
        .clone()
        .map(|home| home.join("data").join("desktop"))
        .or_else(|| exe_dir().map(|dir| dir.join("neoluna-desktop-data")))
        .unwrap_or_else(std::env::temp_dir)
}

fn locked<T>(value: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    value.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub struct Desktop {
    pub launch: Launch,
    pub endpoint: Endpoint,
    pub server: server::Server,
    pub settings: Store,
    /// See `data_dir`.
    pub data: PathBuf,
    phase: Mutex<Phase>,
    detail: Mutex<Option<String>>,
    qr: Mutex<qr::Machine>,
    /// Set once the main window has been shown the first time.
    shown: Arc<AtomicBool>,
    /// Whether the tray menu last listed the QR entry.
    qr_listed: AtomicBool,
    /// Distinguishes the shell closing the QR window from the user doing it.
    closing_qr: AtomicBool,
    /// Counts window-geometry saves so that a drag costs one write.
    window_saves: AtomicU64,
    /// When the QR on screen was last rung for; a QR that is not on screen has none.
    last_ring: Mutex<Option<u64>>,
    exiting: AtomicBool,
}

impl Desktop {
    /// The selftest neither reads nor changes the operator's preferences.
    pub fn new(launch: Launch, data: PathBuf) -> Self {
        for dir in ["logs", "webview"] {
            let _ = std::fs::create_dir_all(data.join(dir));
        }
        let settings_path = (!launch.selftest).then(|| data.join("settings.json"));
        Desktop {
            endpoint: Endpoint::new(launch.port),
            launch,
            server: server::Server::default(),
            settings: Store::new(settings_path),
            data,
            phase: Mutex::new(Phase::Connecting),
            detail: Mutex::new(None),
            qr: Mutex::new(qr::Machine::default()),
            shown: Arc::new(AtomicBool::new(false)),
            qr_listed: AtomicBool::new(false),
            closing_qr: AtomicBool::new(false),
            window_saves: AtomicU64::new(0),
            last_ring: Mutex::new(None),
            exiting: AtomicBool::new(false),
        }
    }

    pub fn phase(&self) -> Phase {
        *locked(&self.phase)
    }

    fn set_phase(&self, phase: Phase, detail: Option<String>) {
        let was = self.phase();
        // While the server is away the poll repeats this every second; a
        // change is what is worth a line.
        let changed = was != phase || *locked(&self.detail) != detail;
        *locked(&self.phase) = phase;
        *locked(&self.detail) = detail;
        if changed {
            match &*locked(&self.detail) {
                Some(detail) => log::info!("{was:?} -> {phase:?}: {detail}"),
                None => log::info!("{was:?} -> {phase:?}"),
            }
        }
    }

    fn qr_machine(&self) -> std::sync::MutexGuard<'_, qr::Machine> {
        locked(&self.qr)
    }

    pub fn exiting(&self) -> bool {
        self.exiting.load(Ordering::SeqCst)
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// What the pages may ask of the shell. The main window is the shell's own page
// (the console is written in Vue inside it); the console server is only read,
// and only from here.
#[tauri::command]
pub fn desktop_status(app: AppHandle) -> Status {
    let desktop = app.state::<Desktop>();
    let phase = desktop.phase();
    Status {
        phase,
        detail: locked(&desktop.detail).clone(),
        port: desktop.launch.port,
        console_url: (phase == Phase::Up).then(|| desktop.endpoint.url()),
        close_mode: desktop.settings.get().close_mode(),
        close_to_tray: desktop.settings.get().close_mode() == CloseMode::Tray,
        minimize_to_tray: desktop.settings.get().minimize_to_tray,
        qr_sound: desktop.settings.get().qr_sound,
        version: app.package_info().version.to_string(),
    }
}

/// The answer from the close dialog. `remember` writes it down and the tray menu
/// follows; without it the answer applies to this exit alone.
#[tauri::command]
pub fn desktop_close_choice(app: AppHandle, mode: CloseMode, remember: bool) {
    if remember {
        let desktop = app.state::<Desktop>();
        desktop.settings.set(desktop.settings.get().with_close_mode(mode));
        tray::schedule_tray_menu_update(&app);
    }
    match mode {
        CloseMode::Tray => hide_main(&app),
        CloseMode::Quit => exit(&app),
        // "Ask" is a setting, not an answer; the dialog has already been shown.
        CloseMode::Ask => {}
    }
}

/// What the close button should do from now on, from the settings page or the
/// tray menu. `Ask` brings the dialog back.
#[tauri::command]
pub fn desktop_set_close_mode(app: AppHandle, mode: CloseMode) {
    let desktop = app.state::<Desktop>();
    desktop.settings.set(desktop.settings.get().with_close_mode(mode));
    tray::schedule_tray_menu_update(&app);
}

#[tauri::command]
pub fn desktop_retry(app: AppHandle) {
    app.state::<Desktop>().server.retry();
}

#[tauri::command]
pub fn desktop_hide(app: AppHandle) {
    hide_main(&app);
}

#[tauri::command]
pub fn desktop_exit(app: AppHandle) {
    exit(&app);
}

/// The QR window loads after it is shown, so it asks for the current state
/// instead of relying on having heard the announcement.
#[tauri::command]
pub fn qr_current(app: AppHandle) -> Option<qr::State> {
    app.state::<Desktop>().qr_machine().state()
}

// The console server's three read-only interfaces, passed on as they answered.
// The pages never talk to the server themselves: it refuses callers that are
// not its own page, and what the shell accepts from a page is listed above.
// Each waits for an answer, so none of them runs on the main thread.

#[tauri::command(async)]
pub fn console_overview(app: AppHandle) -> Result<serde_json::Value, String> {
    app.state::<Desktop>().endpoint.json("/api/overview")
}

#[tauri::command(async)]
pub fn console_actions(app: AppHandle) -> Result<serde_json::Value, String> {
    app.state::<Desktop>().endpoint.json("/api/actions")
}

#[tauri::command(async)]
pub fn console_check(app: AppHandle) -> Result<serde_json::Value, String> {
    Endpoint::patient(app.state::<Desktop>().launch.port).json("/api/check")
}

/// "导出摘要": the filtered events as a file next to the shell's other data,
/// shown in its folder. A browser download would open WebView2's own prompt
/// somewhere on the screen; this is a file with a place.
#[tauri::command(async)]
pub fn console_export_events(app: AppHandle, name: String, json: String) -> Result<String, String> {
    const PREFIX: &str = "neoluna-events-";
    const SUFFIX: &str = ".json";
    let plain = name.strip_prefix(PREFIX).and_then(|rest| rest.strip_suffix(SUFFIX));
    let Some(stamp) = plain.filter(|stamp| {
        !stamp.is_empty() && stamp.len() <= 32 && stamp.chars().all(|c| c.is_ascii_digit() || c == '-')
    }) else {
        return Err("not an export file name".to_string());
    };
    let desktop = app.state::<Desktop>();
    let dir = desktop.data.join("exports");
    std::fs::create_dir_all(&dir).map_err(|error| format!("cannot make the exports directory: {error}"))?;
    let path = dir.join(format!("{PREFIX}{stamp}{SUFFIX}"));
    std::fs::write(&path, json).map_err(|error| format!("cannot write the export: {error}"))?;
    let _ = app.opener().reveal_item_in_dir(&path);
    log::info!("events exported to {}", path.display());
    Ok(path.to_string_lossy().into_owned())
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    tray::init(&handle);

    let desktop = handle.state::<Desktop>();
    let home = desktop
        .launch
        .home
        .as_deref()
        .map_or_else(|| "not found".to_string(), |home| home.display().to_string());
    log::info!(
        "NeoLuna desktop {} ({}), port {}, home {}, files in {}",
        handle.package_info().version,
        if desktop.launch.selftest { "selftest" } else { "started" },
        desktop.launch.port,
        home,
        desktop.data.display()
    );

    let console_log = handle.state::<Desktop>().data.join("logs").join("console-server.log");
    create_main(&handle)?;

    let fallback = handle.clone();
    thread::spawn(move || {
        thread::sleep(SHOW_FALLBACK);
        show_once(&fallback);
    });
    thread::Builder::new()
        .name("console-supervisor".into())
        .spawn(move || supervise(handle, console_log))?;
    if app.state::<Desktop>().launch.selftest {
        let qr_dir = app
            .state::<Desktop>()
            .launch
            .qr_dir
            .clone()
            .unwrap_or_else(std::env::temp_dir);
        let handle = app.handle().clone();
        thread::Builder::new()
            .name("selftest".into())
            .spawn(move || crate::selftest::run(handle, qr_dir))?;
    }
    Ok(())
}

pub fn on_run_event(app: &AppHandle, event: RunEvent) {
    match event {
        // The last window closing is not the end: the tray keeps the shell
        // there for the next QR. Either way the window is remembered where it is.
        RunEvent::ExitRequested { code: None, api, .. } => {
            save_window(app);
            api.prevent_exit()
        }
        RunEvent::ExitRequested { code: Some(_), .. } => {
            app.state::<Desktop>().exiting.store(true, Ordering::SeqCst);
            save_window(app);
        }
            RunEvent::Exit => {
                log::info!("exiting");
                app.state::<Desktop>().server.stop()
            }
        _ => {}
    }
}

fn save_window(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        window_state::save(&window, &desktop.data.join("window.json"));
    }
}

/// A window being dragged or resized reports every step of the way; one write
/// follows the last of them.
fn schedule_window_save(app: &AppHandle) {
    let generation = app
        .state::<Desktop>()
        .window_saves
        .fetch_add(1, Ordering::SeqCst)
        .wrapping_add(1);
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(600));
        if app.state::<Desktop>().window_saves.load(Ordering::SeqCst) == generation {
            save_window(&app);
        }
    });
}

pub fn exit(app: &AppHandle) {
    exit_with(app, 0);
}

pub fn exit_with(app: &AppHandle, code: i32) {
    app.state::<Desktop>().exiting.store(true, Ordering::SeqCst);
    app.exit(code);
}

// The main window.

pub fn create_main(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let desktop = app.state::<Desktop>();
    let shown = desktop.shown.clone();
    let window = WebviewWindowBuilder::new(
        app,
        MAIN_WINDOW_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .title("NeoLuna")
    .inner_size(1180.0, 760.0)
    .min_inner_size(860.0, 560.0)
    .resizable(true)
    // No native frame, as Axolotl's window: the page draws the title bar, with
    // the window controls at its right end (WindowControls.vue).
    .decorations(false)
    .zoom_hotkeys_enabled(false)
    // Hidden until a page has loaded, so the window never appears empty.
    .visible(false)
    .data_directory(desktop.data.join("webview"))
    .on_page_load(move |webview, payload| {
        if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
            show_first_time(webview.app_handle(), &shown);
        }
    })
    .build()?;
    window.on_window_event({
        let handle = app.clone();
        move |event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                // Three answers. Asking goes to the page, which shows the dialog;
                // leaving for the tray keeps the window alive for the next QR;
                // quitting ends the program (the tray's "Quit" does the same).
                let desktop = handle.state::<Desktop>();
                if !desktop.exiting() {
                    match desktop.settings.get().close_mode() {
                        CloseMode::Ask => {
                            api.prevent_close();
                            let _ = handle.emit("desktop://close-asked", ());
                        }
                        CloseMode::Tray => {
                            api.prevent_close();
                            hide_main(&handle);
                        }
                        CloseMode::Quit => exit(&handle),
                    }
                }
                save_window(&handle);
            }
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => schedule_window_save(&handle),
            _ => {}
        }
    });
    // Back where it was left, when that was written down.
    if let Some(geometry) = window_state::load(&desktop.data.join("window.json")) {
        window_state::restore(&window, geometry);
    }
    Ok(window)
}

fn show_first_time(app: &AppHandle, shown: &AtomicBool) {
    if shown.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn show_once(app: &AppHandle) {
    show_first_time(app, &app.state::<Desktop>().shown);
}

/// Shows the window: a hidden one is brought back, a closed one is made again.
pub fn show_main(app: &AppHandle) -> Result<(), String> {
    let made = app.get_webview_window(MAIN_WINDOW_LABEL).is_none();
    if made {
        create_main(app).map_err(|error| error.to_string())?;
    }
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return Ok(());
    };
    // A window put in the tray by the minimize button is still minimized under it.
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    if made {
        show_first_time(app, &app.state::<Desktop>().shown);
    }
    Ok(())
}

pub fn hide_main(app: &AppHandle) {
    // Without a tray icon there is no way back, so the window stays: Windows 11
    // hides new tray icons in its overflow area, and not every operator finds
    // them there before asking the program to vanish.
    if !tray::present(app) {
        log::warn!("no tray icon to come back from; keeping the window open");
        return;
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.hide();
    }
}

// The QR window.
pub fn main_visible(app: &AppHandle) -> bool {
    app.get_webview_window(MAIN_WINDOW_LABEL)
        .is_some_and(|window| window.is_visible().unwrap_or(false))
}

pub fn qr_present(app: &AppHandle) -> bool {
    app.state::<Desktop>()
        .qr_machine()
        .state()
        .is_some_and(|state| state.present)
}

/// Brings the QR window up: made the first time, shown again after.
fn ensure_qr_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(QR_WINDOW_LABEL) {
        let _ = window.unminimize();
        window.show()?;
        window.set_always_on_top(true)?;
        window.set_focus()?;
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(
        app,
        QR_WINDOW_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .title("NeoLuna")
    .inner_size(440.0, 560.0)
    .resizable(false)
    // Its own titlebar: the brand and one close button.
    .decorations(false)
    .shadow(true)
    // A background process cannot take the foreground. Topmost is what makes
    // the QR visible without focus, as in the gateway's own viewer.
    .always_on_top(true)
    .center()
    .focused(true)
    .data_directory(app.state::<Desktop>().data.join("webview"))
    .build()?;
    window.on_window_event({
        let handle = app.clone();
        move |event| {
            if let WindowEvent::Destroyed = event {
                let desktop = handle.state::<Desktop>();
                if !desktop.closing_qr.swap(false, Ordering::SeqCst) {
                    // The user closed it: the QR stays away until a new one comes.
                    desktop.qr_machine().dismiss();
                }
            }
        }
    });
    Ok(())
}

fn close_qr_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(QR_WINDOW_LABEL) else {
        return;
    };
    let desktop = app.state::<Desktop>();
    desktop.closing_qr.store(true, Ordering::SeqCst);
    if let Err(error) = window.destroy() {
        desktop.closing_qr.store(false, Ordering::SeqCst);
        log::warn!("cannot close the QR window: {error}");
    }
}

/// The tray's "Show the QR code": a QR the user closed is brought back.
pub fn show_qr(app: &AppHandle) {
    let restored = app.state::<Desktop>().qr_machine().restore();
    if restored || qr_present(app) {
        if let Err(error) = ensure_qr_window(app) {
            log::warn!("cannot show the QR window: {error}");
        }
    }
}

fn announce(app: &AppHandle, state: &qr::State) {
    if let Err(error) = app.emit_to(QR_WINDOW_LABEL, QR_EVENT, state) {
        // Expected while the window is being made: it asks for the state itself.
        log::debug!("the QR window did not take the announcement: {error}");
    }
}

/// The QR window could not be made. The QR must still reach the operator: the
/// image is written next to the log and opened with whatever opens pictures,
/// which is how the gateway showed it before it had a window of its own.
fn qr_fallback(app: &AppHandle, error: &str, image: Option<String>) {
    log::error!("cannot open the QR window: {error}");
    let Some(bytes) = image
        .and_then(|image| image.strip_prefix("data:image/png;base64,").map(str::to_string))
        .and_then(|data| base64::engine::general_purpose::STANDARD.decode(data).ok())
    else {
        return;
    };
    let path = app.state::<Desktop>().data.join("logs").join("login-qr.png");
    if std::fs::write(&path, bytes).is_ok() {
        let _ = app.opener().open_path(path.to_string_lossy().into_owned(), None::<&str>);
    }
}

fn apply_qr_actions(app: &AppHandle, actions: Vec<Action>) {
    let desktop = app.state::<Desktop>();
    for action in actions {
        match action {
            Action::Announce => {
                let state = desktop.qr_machine().state();
                // Each of these comes once per QR.
                match state.as_ref().map(|state| state.phase) {
                    Some(qr::Phase::Checking) => log::info!("the QR is gone: checking whether the gateway came online"),
                    Some(qr::Phase::Confirmed) => log::info!("the gateway came online: the QR was confirmed"),
                    Some(qr::Phase::Expired) => log::info!("the QR expired without a login"),
                    _ => {}
                }
                if let Some(state) = state {
                    announce(app, &state);
                }
            }
            Action::Open => {
                let state = desktop.qr_machine().state();
                let challenge = state.as_ref().is_some_and(|state| state.challenge);
                log::info!(
                    "a QR is waiting ({}): showing the QR window",
                    if challenge { "device check" } else { "login" }
                );
                // Rung for before the window is tried, so that a window that
                // cannot be made still has a bell; the fallback opens the image.
                *locked(&desktop.last_ring) = Some(now_ms());
                ring_for(app, if challenge { 3 } else { 1 });
                if let Err(error) = ensure_qr_window(app) {
                    qr_fallback(app, &error.to_string(), state.and_then(|state| state.image));
                }
            }
            // The outcome was logged when it was decided; this only takes the window away.
            Action::Close => {
                *locked(&desktop.last_ring) = None;
                close_qr_window(app)
            }
        }
    }
    // The tray lists the QR only while there is one to show.
    let present = qr_present(app);
    if desktop.qr_listed.swap(present, Ordering::SeqCst) != present {
        tray::schedule_tray_menu_update(app);
    }
}

fn ring_for(app: &AppHandle, times: usize) {
    if app.state::<Desktop>().settings.get().qr_sound {
        ring::ring(times);
    }
}

/// A device confirmation is a demand with a deadline, so while it waits it is
/// rung for again every half minute, as the gateway rings for its own window.
/// Only while that window is there to look at: one the operator closed ends it.
fn remind(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    let waiting = desktop
        .qr_machine()
        .state()
        .is_some_and(|state| state.present && state.challenge);
    if !waiting || app.get_webview_window(QR_WINDOW_LABEL).is_none() {
        return;
    }
    let now = now_ms();
    let due = {
        let mut last = locked(&desktop.last_ring);
        let due = last.is_none_or(|at| now.saturating_sub(at) >= REMIND_MS);
        if due {
            *last = Some(now);
        }
        due
    };
    if due {
        log::info!("the device confirmation is still waiting: ringing again");
        ring_for(app, 1);
    }
}

fn minimize_to_tray(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    if !desktop.settings.get().minimize_to_tray {
        return;
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL)
        && window.is_visible().unwrap_or(false)
        && window.is_minimized().unwrap_or(false)
    {
        hide_main(app);
    }
}

enum Answer {
    Qr(qr::Poll),
    /// Nothing answered on the port.
    Silent,
    /// Something did, but it was not the console server this shell expects.
    Foreign(String),
}

/// The poller. One thread, one question a second, for as long as the shell runs.
fn supervise(app: AppHandle, console_log: PathBuf) {
    let desktop = app.state::<Desktop>();
    let endpoint = desktop.endpoint.clone();
    let target = desktop.launch.target();
    let mut unanswered = 0;
    while !desktop.exiting() {
        let answer = match endpoint.get("/api/qr") {
            Ok(body) => serde_json::from_slice::<qr::Poll>(&body).map(Answer::Qr).unwrap_or_else(|error| {
                Answer::Foreign(format!("the console server answered /api/qr unreadably: {error}"))
            }),
            Err(HttpError::Unreachable(_)) => Answer::Silent,
            Err(HttpError::Status(code)) => Answer::Foreign(format!(
                "{} answered HTTP {code} on /api/qr: an older console server, or another program, is on this port",
                endpoint.url()
            )),
            Err(HttpError::Malformed(message)) => {
                Answer::Foreign(format!("the console server answered /api/qr unreadably: {message}"))
            }
        };
        match answer {
            Answer::Qr(poll) => {
                unanswered = 0;
                desktop.server.answered();
                // The page reads the phase and shows the console from there.
                if desktop.phase() != Phase::Up {
                    desktop.set_phase(Phase::Up, None);
                }
                let actions = desktop
                    .qr_machine()
                    .observe(Some(poll), now_ms(), || endpoint.logged_in());
                apply_qr_actions(&app, actions);
            }
            answer => {
                unanswered += 1;
                if unanswered < DOWN_AFTER {
                    thread::sleep(TICK);
                    continue;
                }
                let (phase, detail) = match answer {
                    Answer::Foreign(text) => (Phase::Failed, Some(text)),
                    Answer::Qr(_) => unreachable!("a QR is not an unanswered poll"),
                    Answer::Silent => {
                        let step = match &target {
                            Ok(target) => desktop.server.ensure(Ok(target), &console_log),
                            Err(missing) => Step::Missing(*missing),
                        };
                        match step {
                            Step::Starting => (Phase::Starting, None),
                            Step::Failed(detail) => (Phase::Failed, Some(detail)),
                            Step::Missing(Missing::NoHome) => (
                                Phase::NoHome,
                                desktop.launch.home.as_ref().map(|home| {
                                    format!("{} holds no scripts/console.js", home.display())
                                }),
                            ),
                            Step::Missing(Missing::NoNode) => (
                                Phase::NoNode,
                                desktop.launch.home.as_ref().map(|home| {
                                    format!(
                                        "no node on PATH and none at {}",
                                        home.join("runtime").display()
                                    )
                                }),
                            ),
                        }
                    }
                };
                desktop.set_phase(phase, detail);
                // Nothing is known about the QR now; the window keeps what it shows.
                apply_qr_actions(&app, Vec::new());
            }
        }
        remind(&app);
        minimize_to_tray(&app);
        thread::sleep(TICK);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path};

    fn parse(args: &[&str]) -> Launch {
        Launch::parse(args.iter().map(|arg| arg.to_string())).unwrap()
    }

    #[test]
    fn the_command_line_names_what_to_use_and_a_malformed_one_says_what_is_wrong() {
        let launch = parse(&["--port", "6713", "--home", "C:/NeoLuna", "--config", "a.json", "--node", "n.exe"]);
        assert_eq!(launch.port, 6713);
        assert_eq!(launch.home.as_deref(), Some(Path::new("C:/NeoLuna")));
        assert_eq!(launch.config.as_deref(), Some(Path::new("a.json")));
        assert_eq!(launch.node.as_deref(), Some(Path::new("n.exe")));
        assert!(!launch.selftest);
        assert_eq!(Launch::parse(["--selftest"].map(String::from)).unwrap().selftest, true);
        for (args, message) in [
            (vec!["--port"], "needs a value"),
            (vec!["--port", "0"], "from 1 to 65535"),
            (vec!["--port", "70000"], "from 1 to 65535"),
            (vec!["--port", "abc"], "from 1 to 65535"),
            (vec!["--wat"], "unknown option"),
        ] {
            let error = Launch::parse(args.into_iter().map(|arg| arg.to_string())).unwrap_err();
            assert!(error.contains(message), "{error}");
        }
    }

    #[test]
    fn the_console_url_is_the_literal_loopback_origin_the_server_accepts() {
        assert_eq!(Endpoint::new(6712).url(), "http://127.0.0.1:6712/");
        assert_eq!(
            tauri::Url::parse(&Endpoint::new(6712).url()).unwrap().host_str(),
            Some("127.0.0.1")
        );
    }

    #[test]
    fn a_home_that_is_not_the_project_is_reported_not_replaced() {
        let t = tempfile::tempdir().unwrap();
        let launch = parse(&["--home", t.path().to_str().unwrap()]);
        assert_eq!(launch.target_with(None), Err(Missing::NoHome));
        fs::create_dir_all(t.path().join("scripts")).unwrap();
        fs::write(t.path().join("scripts/console.js"), "").unwrap();
        fs::write(t.path().join("package.json"), "{}").unwrap();
        assert_eq!(launch.target_with(None), Err(Missing::NoNode), "the project is there now; Node is not");
        let bin = t.path().join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join(if cfg!(windows) { "node.exe" } else { "node" }), "").unwrap();
        let path = std::env::join_paths([&bin]).unwrap();
        let target = launch.target_with(Some(&path)).expect("Node is on the path given");
        assert_eq!(target.node, bin.join(if cfg!(windows) { "node.exe" } else { "node" }));
        assert_eq!(target.port, Launch::DEFAULT_PORT);
    }

}
