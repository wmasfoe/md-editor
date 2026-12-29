//! Read-only access for background operations scoped to an opened workspace.

use std::{
    fmt,
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
};

#[derive(Debug)]
pub(super) struct WorkspaceBoundary(PathBuf);

impl fmt::Display for WorkspaceBoundary {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{} is outside the workspace", self.0.display())
    }
}

impl std::error::Error for WorkspaceBoundary {}

pub(super) struct WorkspaceAccess {
    directory: File,
    root: PathBuf,
}

impl WorkspaceAccess {
    pub(super) fn open(root: &Path) -> io::Result<Self> {
        let directory = open_for_inspection(root)?;
        if !directory.metadata()?.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Workspace root must be a directory",
            ));
        }
        let root = opened_path(&directory)?;
        Ok(Self { directory, root })
    }

    pub(super) fn open_target(&self, path: &Path) -> io::Result<(File, PathBuf)> {
        // Reject ordinary out-of-scope paths before opening anything. Recheck the actual
        // handle below because a directory or symlink can change while the path is resolved.
        let candidate = fs::canonicalize(path)?;
        self.check_path(&candidate)?;
        let file = open_for_inspection(&candidate)?;
        let opened = self.checked_path(&file)?;
        Ok((file, opened))
    }

    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    pub(super) fn verify_root_unchanged(&self) -> io::Result<()> {
        if opened_path(&self.directory)? != self.root {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Workspace root moved while inspecting a file",
            ));
        }
        Ok(())
    }

    pub(super) fn checked_path(&self, file: &File) -> io::Result<PathBuf> {
        let opened = opened_path(file)?;
        self.verify_root_unchanged()?;
        self.check_path(&opened)?;
        Ok(opened)
    }

    pub(super) fn directory(&self) -> &File {
        &self.directory
    }

    fn check_path(&self, path: &Path) -> io::Result<()> {
        if path_is_in_workspace(path, &self.root) {
            return Ok(());
        }
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            WorkspaceBoundary(path.to_path_buf()),
        ))
    }
}

/// Compare canonical components exactly, including the share in a Windows UNC prefix.
pub(super) fn path_is_in_workspace(path: &Path, root: &Path) -> bool {
    path.starts_with(root)
}

pub(super) fn open_for_inspection(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        // Windows requires this flag to open a directory handle, including a UNC root.
        options.custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        #[cfg(target_os = "linux")]
        const O_NONBLOCK: i32 = 0o4000;
        #[cfg(target_os = "macos")]
        const O_NONBLOCK: i32 = 0x0004;
        // A path may change to a FIFO before open. Opening it must not block a worker.
        options.custom_flags(O_NONBLOCK);
    }
    options.open(path)
}

#[cfg(target_os = "linux")]
pub(super) fn opened_path(file: &File) -> io::Result<PathBuf> {
    use std::os::fd::AsRawFd;
    fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
}

#[cfg(target_os = "macos")]
pub(super) fn opened_path(file: &File) -> io::Result<PathBuf> {
    use std::{ffi::CStr, os::fd::AsRawFd, os::unix::ffi::OsStrExt};
    extern "C" {
        fn fcntl(fd: std::ffi::c_int, command: std::ffi::c_int, ...) -> std::ffi::c_int;
    }
    // F_GETPATH requires a buffer of MAXPATHLEN bytes.
    const F_GETPATH: std::ffi::c_int = 50;
    let mut buffer = [0u8; 1024];
    // SAFETY: the descriptor belongs to a live File and the buffer is writable for MAXPATHLEN bytes.
    if unsafe { fcntl(file.as_raw_fd(), F_GETPATH, buffer.as_mut_ptr()) } == -1 {
        return Err(io::Error::last_os_error());
    }
    let path = CStr::from_bytes_until_nul(&buffer)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    Ok(PathBuf::from(std::ffi::OsStr::from_bytes(path.to_bytes())))
}

#[cfg(target_os = "windows")]
pub(super) fn opened_path(file: &File) -> io::Result<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt, os::windows::io::AsRawHandle};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFinalPathNameByHandleW(
            file: std::os::windows::io::RawHandle,
            path: *mut u16,
            capacity: u32,
            flags: u32,
        ) -> u32;
    }
    const FILE_NAME_NORMALIZED_AND_VOLUME_NAME_DOS: u32 = 0;
    let mut buffer = vec![0u16; 512];
    loop {
        // SAFETY: the handle belongs to a live File and the capacity matches the buffer length.
        let length = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                FILE_NAME_NORMALIZED_AND_VOLUME_NAME_DOS,
            )
        } as usize;
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        if length < buffer.len() {
            return Ok(PathBuf::from(OsString::from_wide(&buffer[..length])));
        }
        // The required length includes the trailing null when the buffer is too small.
        buffer.resize(length + 1, 0);
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub(super) fn opened_path(_file: &File) -> io::Result<PathBuf> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "This platform cannot verify the path of an opened file",
    ))
}
