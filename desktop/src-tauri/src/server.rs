//! Keeping the console server (`scripts/console.js`) running under the shell.
//! The shell starts it when nothing answers on the port and stops only the
//! process it started; a server that was already there is left alone, as is
//! the gateway, which is never this program's to touch.

use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
};

use serde::Deserialize;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The name under which `config.desktop.local.json` in the NeoLuna directory
/// keeps what the shell needs to start the console server.
pub const SETTINGS_FILE: &str = "config.desktop.local.json";

/// What a started console server needs to know.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    pub home: PathBuf,
    pub node: PathBuf,
    /// The gateway configuration whose data the console shows. `None` lets the
    /// server choose, which only works when there is exactly one.
    pub config: Option<PathBuf>,
    /// The console's front-end build, when it is not where the server looks.
    pub ui_dir: Option<PathBuf>,
    pub port: u16,
}

/// What the shell could not find, and so cannot start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Missing {
    NoHome,
    NoNode,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Step {
    /// A process is running that has not answered yet, or that is answering.
    Starting,
    /// It was started and kept exiting; the text is the server's own last output.
    Failed(String),
    Missing(Missing),
}

#[derive(Deserialize, Default)]
struct FileSettings {
    port: Option<u16>,
    config: Option<PathBuf>,
    #[serde(rename = "uiDir")]
    ui_dir: Option<PathBuf>,
}

/// `config.desktop.local.json` of a NeoLuna directory, with its relative paths
/// resolved against that directory. Every field is optional, and an unreadable
/// file is the same as none: the shell also works with a console server started
/// by hand.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DesktopSettings {
    pub port: Option<u16>,
    /// The gateway configuration whose data the console shows.
    pub config: Option<PathBuf>,
    /// The console's front-end build, when it is not where the server looks.
    pub ui_dir: Option<PathBuf>,
}

pub fn settings(home: &Path) -> DesktopSettings {
    let file: FileSettings = fs::read(home.join(SETTINGS_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let within = |path: PathBuf| if path.is_absolute() { path } else { home.join(path) };
    DesktopSettings { port: file.port, config: file.config.map(within), ui_dir: file.ui_dir.map(within) }
}

/// A directory that holds the project.
pub fn is_home(dir: &Path) -> bool {
    dir.join("scripts").join("console.js").is_file() && dir.join("package.json").is_file()
}

/// The first project directory found upwards from any of `starts`: launched
/// from a checkout, or from a directory that holds a portable package, the
/// executable is never far from one.
pub fn discover_home(starts: &[PathBuf]) -> Option<PathBuf> {
    starts.iter().find_map(|start| start.ancestors().find(|dir| is_home(dir)).map(Path::to_path_buf))
}

fn node_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

/// `explicit` when given, then Node on `PATH`, then the runtime a portable
/// package carries in `runtime/`.
pub fn find_node(explicit: Option<&Path>, home: &Path, path: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    if let Some(explicit) = explicit {
        return Some(explicit.to_path_buf());
    }
    let name = node_name();
    path.and_then(|value| std::env::split_paths(value).find(|dir| dir.join(name).is_file()))
        .map(|dir| dir.join(name))
        .or_else(|| home.join("runtime").join(name).is_file().then(|| home.join("runtime").join(name)))
}

/// Five starts in a row that come to nothing end the trying; "Retry" on the
/// status page, or a server that finally answers, starts the count over.
pub const MAX_FAILURES: u32 = 5;

#[derive(Default)]
struct Running {
    child: Option<Child>,
    failures: u32,
    /// Where the server's log ended when the last process was started.
    log_offset: u64,
    detail: Option<String>,
}

#[derive(Default)]
pub struct Server(Mutex<Running>);

impl Server {
    /// Called on every poll that nothing answered. Brings a server up when
    /// there is none, and says why it cannot when it cannot.
    pub fn ensure(&self, target: Result<&Target, Missing>, log: &Path) -> Step {
        match target {
            Ok(target) => self.start(target, log),
            Err(missing) => Step::Missing(missing),
        }
    }

    fn start(&self, target: &Target, log: &Path) -> Step {
        let mut running = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(child) = &mut running.child {
            match child.try_wait() {
                Ok(None) => return Step::Starting,
                Ok(_) => running.child = None,
                Err(_) => running.child = None,
            }
            running.failures += 1;
            running.detail = Some(tail(log, running.log_offset));
            log::warn!(
                "the console server this shell started has exited ({} of {}): {}",
                running.failures,
                MAX_FAILURES,
                running.detail.as_deref().unwrap_or("it wrote nothing")
            );
        }
        if running.failures >= MAX_FAILURES {
            return Step::Failed(running.detail.clone().unwrap_or_default());
        }
        let file = OpenOptions::new().create(true).append(true).open(log);
        let Ok(file) = file else {
            return Step::Failed(format!("cannot write the console log at {}", log.display()));
        };
        running.log_offset = file.metadata().map(|meta| meta.len()).unwrap_or(0);
        let stdout = match file.try_clone() {
            Ok(stdout) => stdout,
            Err(error) => {
                running.failures = MAX_FAILURES;
                return Step::Failed(format!("cannot write the console log: {error}"));
            }
        };
        let mut command = Command::new(&target.node);
        command
            .arg(target.home.join("scripts").join("console.js"))
            .arg("--port")
            .arg(target.port.to_string());
        if let Some(config) = &target.config {
            command.arg("--config").arg(config);
        }
        if let Some(ui_dir) = &target.ui_dir {
            command.arg("--ui-dir").arg(ui_dir);
        } else {
            // The shell draws the console itself and needs only the interfaces.
            // A front-end build is served when the server finds one, and is not
            // required: an installation may have none.
            command.arg("--ui-optional");
        }
        command
            .current_dir(&target.home)
            .stdin(Stdio::null())
            .stdout(stdout)
            .stderr(file);
        // The shell has no console; the server must not open one either.
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        log::info!("starting the console server: {command:?}");
        match command.spawn() {
            Ok(child) => {
                running.child = Some(child);
                Step::Starting
            }
            Err(error) => {
                running.failures = MAX_FAILURES;
                Step::Failed(format!("cannot start the console service: {error}"))
            }
        }
    }

    /// A poll was answered: whatever was wrong is over.
    pub fn answered(&self) {
        let mut running = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        running.failures = 0;
        running.detail = None;
    }

    /// "Retry" on the status page.
    pub fn retry(&self) {
        self.answered();
    }

    /// Stops the server this shell started, and nothing else. Called on exit.
    pub fn stop(&self) {
        let mut running = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(mut child) = running.child.take() {
            log::info!("stopping the console server this shell started (pid {})", child.id());
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// The end of what the server wrote since it was started, for the status page.
fn tail(log: &Path, offset: u64) -> String {
    let Ok(mut file) = File::open(log) else { return String::new() };
    if file.seek(SeekFrom::Start(offset)).is_err() {
        return String::new();
    }
    let mut written = Vec::new();
    if file.read_to_end(&mut written).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&written).trim().to_string();
    text.chars().rev().take(600).collect::<Vec<_>>().into_iter().rev().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn home(t: &Path, name: &str) -> PathBuf {
        let dir = t.join(name);
        fs::create_dir_all(dir.join("scripts")).unwrap();
        fs::write(dir.join("scripts/console.js"), "").unwrap();
        fs::write(dir.join("package.json"), "{}").unwrap();
        dir
    }

    #[test]
    fn the_project_directory_is_found_upwards_from_the_executable_and_the_working_directory() {
        let t = tempfile::tempdir().unwrap();
        let root = home(t.path(), "NeoLuna");
        let other = t.path().join("elsewhere");
        fs::create_dir_all(&other).unwrap();
        let from_exe = root.join("desktop/src-tauri/target/release");
        fs::create_dir_all(&from_exe).unwrap();
        assert_eq!(discover_home(&[from_exe.clone(), other.clone()]), Some(root.clone()));
        // A place with nothing of the project above it, wherever the test itself runs.
        let unrelated = t.path().ancestors().last().unwrap().join("neoluna-desktop-selftest-unrelated");
        assert_eq!(discover_home(&[unrelated]), None);
        fs::remove_file(root.join("scripts/console.js")).unwrap();
        assert!(!is_home(&root), "a directory without the server is not the project");
    }

    #[test]
    fn node_comes_from_the_explicit_path_then_path_then_the_bundled_runtime() {
        let t = tempfile::tempdir().unwrap();
        let root = home(t.path(), "NeoLuna");
        let explicit = t.path().join("explicit-node");
        assert_eq!(find_node(Some(&explicit), &root, None), Some(explicit.clone()));
        assert_eq!(find_node(None, &root, None), None);
        let on_path = t.path().join("bin");
        fs::create_dir_all(&on_path).unwrap();
        fs::write(on_path.join(node_name()), "").unwrap();
        let path = std::env::join_paths([&on_path, t.path()]).unwrap();
        assert_eq!(find_node(None, &root, Some(&path)), Some(on_path.join(node_name())));
        fs::create_dir_all(root.join("runtime")).unwrap();
        fs::write(root.join("runtime").join(node_name()), "").unwrap();
        assert_eq!(find_node(None, &root, None), Some(root.join("runtime").join(node_name())));
        assert_eq!(find_node(None, &root, Some(&path)), Some(on_path.join(node_name())), "PATH wins over the bundle");
    }

    #[test]
    fn the_settings_file_is_optional_and_its_relative_paths_belong_to_the_project() {
        let t = tempfile::tempdir().unwrap();
        let root = home(t.path(), "NeoLuna");
        let none = DesktopSettings::default();
        assert_eq!(settings(&root), none);
        fs::write(root.join(SETTINGS_FILE), "{ not json").unwrap();
        assert_eq!(settings(&root), none, "a broken file disables nothing");
        fs::write(root.join(SETTINGS_FILE), r#"{"config":"config.astrbot.local.json","uiDir":"ui/dist"}"#).unwrap();
        assert_eq!(
            settings(&root),
            DesktopSettings {
                port: None,
                config: Some(root.join("config.astrbot.local.json")),
                ui_dir: Some(root.join("ui/dist")),
            }
        );
        let absolute = if cfg!(windows) { "C:\\NeoLuna\\config.local.json" } else { "/etc/neoluna/config.json" };
        fs::write(root.join(SETTINGS_FILE), format!(r#"{{"port":6713,"config":{}}}"#, serde_json::to_string(absolute).unwrap())).unwrap();
        assert_eq!(
            settings(&root),
            DesktopSettings { port: Some(6713), config: Some(PathBuf::from(absolute)), ui_dir: None }
        );
    }

    #[test]
    fn a_server_that_keeps_exiting_is_given_up_with_its_own_words_and_a_retry_starts_over() {
        let t = tempfile::tempdir().unwrap();
        let root = home(t.path(), "NeoLuna");
        let log = t.path().join("console.log");
        // A stand-in for Node that prints what the real server prints when it
        // refuses to start, with what it was asked, and exits at once.
        let node = if cfg!(windows) {
            let path = t.path().join("node.cmd");
            fs::write(&path, "@echo Cannot start console. %*\r\n@exit /b 1\r\n").unwrap();
            path
        } else {
            let path = t.path().join("node");
            fs::write(&path, "#!/bin/sh\necho \"Cannot start console. $*\" >&2\nexit 1\n").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            }
            path
        };
        let target = Target {
            home: root,
            node,
            config: Some(t.path().join("conf.json")),
            ui_dir: Some(t.path().join("ui")),
            port: 6712,
        };
        let server = Server::default();
        assert_eq!(server.ensure(Err(Missing::NoNode), &log), Step::Missing(Missing::NoNode));
        assert_eq!(server.ensure(Err(Missing::NoHome), &log), Step::Missing(Missing::NoHome));
        let mut starts = 0;
        loop {
            match server.ensure(Ok(&target), &log) {
                Step::Starting => {
                    starts += 1;
                    assert!(starts <= MAX_FAILURES, "never gave up");
                    // Give the process time to exit before the next poll.
                    std::thread::sleep(Duration::from_millis(400));
                }
                Step::Failed(detail) => {
                    assert_eq!(starts, MAX_FAILURES, "every start was tried before giving up");
                    assert!(detail.contains("Cannot start console."), "{detail}");
                    // What the shell asked the server to do.
                    assert!(detail.contains("--port 6712 --config ") && detail.contains(" --ui-dir "), "{detail}");
                    break;
                }
                other => panic!("{other:?}"),
            }
        }
        server.retry();
        assert_eq!(server.ensure(Ok(&target), &log), Step::Starting);
        server.stop();
    }

    #[test]
    fn a_node_that_does_not_exist_is_a_failure_with_the_reason() {
        let t = tempfile::tempdir().unwrap();
        let target = Target { home: home(t.path(), "NeoLuna"), node: t.path().join("nowhere/node"), config: None, ui_dir: None, port: 6712 };
        let server = Server::default();
        let log = t.path().join("console.log");
        match server.ensure(Ok(&target), &log) {
            Step::Failed(detail) => assert!(detail.starts_with("cannot start the console service:"), "{detail}"),
            other => panic!("{other:?}"),
        }
    }
}
