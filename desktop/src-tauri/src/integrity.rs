//! The program's own integrity level.
//!
//! It decides one thing the shell does: `explorer.exe` runs at Medium, and the
//! notification area does not take an icon from a process below that — it
//! answers `Shell_NotifyIcon` with false and says nothing else. An executable
//! inherits the mandatory label of the folder it was built in, so a console
//! built inside a folder that carries a Low label (`icacls <folder>
//! /setintegritylevel (OI)(CI)Low /T`) starts at Low and its tray icon never
//! appears (`2026-12-06`, this machine: the whole project directory was
//! Low-labelled, and every `cargo build` output with it).
//!
//! Only a line in the log: nothing here changes what the program does.

/// `Untrusted`, `Low`, `Medium`, `High`, `System`, or the number when it is
/// none of them. `None` when the token cannot be read at all.
#[cfg(windows)]
pub fn label() -> Option<String> {
    use std::ffi::c_void;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenProcessToken(process: *mut c_void, access: u32, token: *mut *mut c_void) -> i32;
        fn GetTokenInformation(
            token: *mut c_void,
            class: u32,
            information: *mut c_void,
            length: u32,
            needed: *mut u32,
        ) -> i32;
    }

    /// `TOKEN_QUERY`: read the token, change nothing.
    const TOKEN_QUERY: u32 = 0x0008;
    /// `TokenIntegrityLevel`: a `TOKEN_MANDATORY_LABEL` whose SID ends in the level.
    const TOKEN_INTEGRITY_LEVEL: u32 = 25;

    let mut token: *mut c_void = std::ptr::null_mut();
    // SAFETY: this is the caller's own token, closed before returning. The buffer
    // is 64 bytes, which holds a `TOKEN_MANDATORY_LABEL` and a SID of one
    // sub-authority (an integrity SID has exactly one); nothing outside what
    // Windows wrote is read, and the SID pointer is the one Windows wrote.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        let mut buffer = [0usize; 8];
        let mut needed = 0u32;
        let asked = GetTokenInformation(
            token,
            TOKEN_INTEGRITY_LEVEL,
            buffer.as_mut_ptr().cast(),
            std::mem::size_of_val(&buffer) as u32,
            &mut needed,
        );
        CloseHandle(token);
        if asked == 0 {
            return None;
        }
        let sid = *buffer.as_ptr().cast::<*const u8>();
        if sid.is_null() {
            return None;
        }
        // revision (one byte), sub-authority count (one byte), authority (six
        // bytes), then the sub-authorities, four bytes each.
        let sub_authorities = usize::from(*sid.add(1));
        if sub_authorities == 0 {
            return None;
        }
        let level = std::ptr::read_unaligned(sid.add(8 + 4 * (sub_authorities - 1)).cast::<u32>());
        Some(match level {
            0x0000 => "Untrusted".to_string(),
            0x1000 => "Low".to_string(),
            0x2000 => "Medium".to_string(),
            0x3000 => "High".to_string(),
            0x4000 => "System".to_string(),
            other => format!("0x{other:X}"),
        })
    }
}

#[cfg(not(windows))]
pub fn label() -> Option<String> {
    None
}
