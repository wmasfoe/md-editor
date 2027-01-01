//! Kernel locks are released when a writer exits, including after a crash.

use std::{
    fs::{File, OpenOptions},
    io,
    path::Path,
};

pub(crate) fn open_lock(path: &Path, exclusive: bool, wait: bool) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    lock(&file, exclusive, wait)?;
    Ok(file)
}

#[cfg(unix)]
pub(crate) fn lock(file: &File, exclusive: bool, wait: bool) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    extern "C" {
        fn flock(fd: i32, operation: i32) -> i32;
    }
    const LOCK_SH: i32 = 1;
    const LOCK_EX: i32 = 2;
    const LOCK_NB: i32 = 4;
    let operation = if exclusive { LOCK_EX } else { LOCK_SH } | if wait { 0 } else { LOCK_NB };
    loop {
        // SAFETY: the descriptor is owned by the caller for the lifetime of the lock.
        if unsafe { flock(file.as_raw_fd(), operation) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[cfg(windows)]
pub(crate) fn lock(file: &File, exclusive: bool, wait: bool) -> io::Result<()> {
    use std::{
        ffi::c_void,
        os::windows::io::{AsRawHandle, RawHandle},
        ptr,
    };
    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        event: *mut c_void,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LockFileEx(
            file: RawHandle,
            flags: u32,
            reserved: u32,
            bytes_low: u32,
            bytes_high: u32,
            overlapped: *mut Overlapped,
        ) -> i32;
    }
    const EXCLUSIVE: u32 = 2;
    const IMMEDIATE: u32 = 1;
    const LOCK_VIOLATION: i32 = 33;
    let flags = if exclusive { EXCLUSIVE } else { 0 } | if wait { 0 } else { IMMEDIATE };
    let mut overlapped = Overlapped {
        internal: 0,
        internal_high: 0,
        offset: 0,
        offset_high: 0,
        event: ptr::null_mut(),
    };
    // SAFETY: the file is opened synchronously and the OVERLAPPED describes byte zero.
    if unsafe { LockFileEx(file.as_raw_handle(), flags, 0, 1, 0, &mut overlapped) } != 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if !wait && error.raw_os_error() == Some(LOCK_VIOLATION) {
        return Err(io::ErrorKind::WouldBlock.into());
    }
    Err(error)
}
