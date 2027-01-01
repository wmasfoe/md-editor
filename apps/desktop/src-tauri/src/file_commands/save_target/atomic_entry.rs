//! Publish a same-directory temporary file without following a late parent redirect.

use std::{fs::File, io, path::Path};

#[cfg(unix)]
mod platform {
    use super::*;
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
        os::unix::ffi::OsStrExt,
    };

    #[cfg(target_os = "macos")]
    const CLOSE_ON_EXEC: i32 = 0x0100_0000;
    #[cfg(not(target_os = "macos"))]
    const CLOSE_ON_EXEC: i32 = 0o2000000;

    extern "C" {
        fn openat(dir: i32, name: *const std::ffi::c_char, flags: i32, ...) -> i32;
        fn unlinkat(dir: i32, name: *const std::ffi::c_char, flags: i32) -> i32;
        fn renameat(
            from_dir: i32,
            from: *const std::ffi::c_char,
            to_dir: i32,
            to: *const std::ffi::c_char,
        ) -> i32;
        #[cfg(target_os = "linux")]
        fn renameat2(
            from_dir: i32,
            from: *const std::ffi::c_char,
            to_dir: i32,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
        #[cfg(target_os = "macos")]
        fn renameatx_np(
            from_dir: i32,
            from: *const std::ffi::c_char,
            to_dir: i32,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
        #[cfg(not(target_os = "macos"))]
        fn linkat(
            from_dir: i32,
            from: *const std::ffi::c_char,
            to_dir: i32,
            to: *const std::ffi::c_char,
            flags: i32,
        ) -> i32;
    }

    fn leaf(path: &Path) -> io::Result<CString> {
        let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        CString::new(name.as_bytes()).map_err(io::Error::other)
    }

    pub(super) fn create(parent: &File, path: &Path) -> io::Result<File> {
        let name = leaf(path)?;
        const O_WRONLY: i32 = 1;
        #[cfg(target_os = "macos")]
        const CREATE_EXCLUSIVE: i32 = 0x0200 | 0x0800;
        #[cfg(not(target_os = "macos"))]
        const CREATE_EXCLUSIVE: i32 = 0o100 | 0o200;
        // SAFETY: the directory is held open, name is a NUL-terminated single component,
        // and O_CREAT requires the final mode argument.
        let fd = unsafe {
            openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                O_WRONLY | CREATE_EXCLUSIVE | CLOSE_ON_EXEC,
                0o666i32,
            )
        };
        if fd == -1 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: openat returned a new, owned descriptor.
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    pub(super) fn inspect(parent: &File, path: &Path) -> io::Result<File> {
        let name = leaf(path)?;
        #[cfg(target_os = "macos")]
        const NOFOLLOW_NONBLOCK: i32 = 0x0100 | 0x0004;
        #[cfg(all(
            not(target_os = "macos"),
            any(target_arch = "arm", target_arch = "aarch64")
        ))]
        const NOFOLLOW_NONBLOCK: i32 = 0x8000 | 0o4000;
        #[cfg(all(
            not(target_os = "macos"),
            not(any(target_arch = "arm", target_arch = "aarch64"))
        ))]
        const NOFOLLOW_NONBLOCK: i32 = 0x20000 | 0o4000;
        // SAFETY: the descriptor and NUL-terminated name are valid. There is no create flag.
        let fd = unsafe {
            openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                NOFOLLOW_NONBLOCK | CLOSE_ON_EXEC,
            )
        };
        if fd == -1 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: openat returned a new, owned descriptor.
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    pub(super) fn remove(parent: &File, path: &Path) {
        if let Ok(name) = leaf(path) {
            // SAFETY: the directory and NUL-terminated name outlive unlinkat.
            unsafe { unlinkat(parent.as_raw_fd(), name.as_ptr(), 0) };
        }
    }

    pub(super) fn rename_no_replace(
        from_parent: &File,
        from: &Path,
        to_parent: &File,
        to: &Path,
    ) -> io::Result<()> {
        let from = leaf(from)?;
        let to = leaf(to)?;
        // SAFETY: both directory handles and both NUL-terminated leaf names are live.
        let result = unsafe {
            #[cfg(target_os = "macos")]
            {
                const RENAME_EXCL: u32 = 4;
                renameatx_np(
                    from_parent.as_raw_fd(),
                    from.as_ptr(),
                    to_parent.as_raw_fd(),
                    to.as_ptr(),
                    RENAME_EXCL,
                )
            }
            #[cfg(target_os = "linux")]
            {
                const RENAME_NOREPLACE: u32 = 1;
                renameat2(
                    from_parent.as_raw_fd(),
                    from.as_ptr(),
                    to_parent.as_raw_fd(),
                    to.as_ptr(),
                    RENAME_NOREPLACE,
                )
            }
        };
        if result == -1 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub(super) fn unlink_file(parent: &File, path: &Path) -> io::Result<()> {
        let name = leaf(path)?;
        // SAFETY: parent is owned by the caller and name is a NUL-terminated leaf.
        if unsafe { unlinkat(parent.as_raw_fd(), name.as_ptr(), 0) } == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub(super) fn publish(
        parent: &File,
        temporary: &Path,
        target: &Path,
        replace: bool,
    ) -> io::Result<bool> {
        let from = leaf(temporary)?;
        let to = leaf(target)?;
        let dir = parent.as_raw_fd();
        // SAFETY: both names are NUL-terminated single components and dir is held open.
        let result = unsafe {
            if replace {
                renameat(dir, from.as_ptr(), dir, to.as_ptr())
            } else {
                #[cfg(target_os = "macos")]
                {
                    const RENAME_EXCL: u32 = 0x0000_0004;
                    renameatx_np(dir, from.as_ptr(), dir, to.as_ptr(), RENAME_EXCL)
                }
                #[cfg(not(target_os = "macos"))]
                {
                    // Linking publishes a fully synced inode and fails if the name was taken.
                    // The caller removes the temporary name after either result.
                    linkat(dir, from.as_ptr(), dir, to.as_ptr(), 0)
                }
            }
        };
        if result == -1 {
            Err(io::Error::last_os_error())
        } else {
            Ok(replace || cfg!(target_os = "macos"))
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        fs,
        os::windows::{ffi::OsStrExt, fs::OpenOptionsExt},
    };

    pub(super) fn create(_: &File, path: &Path) -> io::Result<File> {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
    }

    pub(super) fn inspect(_: &File, path: &Path) -> io::Result<File> {
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        fs::OpenOptions::new()
            .access_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
    }

    pub(super) fn remove(_: &File, path: &Path) {
        let _ = fs::remove_file(path);
    }

    pub(super) fn rename_no_replace(_: &File, from: &Path, _: &File, to: &Path) -> io::Result<()> {
        #[link(name = "kernel32")]
        extern "system" {
            fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
        }
        let from: Vec<_> = from.as_os_str().encode_wide().chain([0]).collect();
        let to: Vec<_> = to.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: both paths are NUL-terminated. The flags omit replacement.
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub(super) fn unlink_file(_: &File, path: &Path) -> io::Result<()> {
        fs::remove_file(path)
    }

    pub(super) fn publish(
        parent: &File,
        temporary: &Path,
        target: &Path,
        replace: bool,
    ) -> io::Result<bool> {
        if replace {
            return fs::rename(temporary, target).map(|()| true);
        }
        rename_no_replace(parent, temporary, parent, target)?;
        Ok(true)
    }

    pub(super) fn pin_ancestors(path: &Path) -> io::Result<Vec<File>> {
        const FILE_SHARE_READ_WRITE: u32 = 3;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        let mut directories: Vec<_> = path.ancestors().filter(|p| p.has_root()).collect();
        directories.reverse();
        // Deny deletion/rename of every canonical ancestor while using Win32 path APIs.
        directories
            .into_iter()
            .map(|path| {
                fs::OpenOptions::new()
                    .access_mode(0)
                    .share_mode(FILE_SHARE_READ_WRITE)
                    .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                    .open(path)
            })
            .collect()
    }
}

pub(super) struct AtomicEntry<'a> {
    parent: &'a File,
    pub(super) file: File,
    path: &'a Path,
    removed: bool,
}

impl<'a> AtomicEntry<'a> {
    pub(super) fn create(parent: &'a File, path: &'a Path) -> io::Result<Self> {
        Ok(Self {
            parent,
            file: platform::create(parent, path)?,
            path,
            removed: false,
        })
    }

    pub(super) fn is_current(&self) -> bool {
        super::file_id(&self.file).is_ok_and(|expected| {
            platform::inspect(self.parent, self.path)
                .and_then(|file| super::file_id(&file))
                .is_ok_and(|actual| actual == expected)
        })
    }

    pub(super) fn publish(&mut self, target: &Path, replace: bool) -> io::Result<()> {
        self.removed = platform::publish(self.parent, self.path, target, replace)?;
        Ok(())
    }
}

impl Drop for AtomicEntry<'_> {
    fn drop(&mut self) {
        if !self.removed && self.is_current() {
            platform::remove(self.parent, self.path);
        }
    }
}

pub(in crate::file_commands) fn rename_no_replace(
    from_parent: &File,
    from: &Path,
    to_parent: &File,
    to: &Path,
) -> io::Result<()> {
    platform::rename_no_replace(from_parent, from, to_parent, to)
}

pub(in crate::file_commands) fn unlink_file(parent: &File, path: &Path) -> io::Result<()> {
    platform::unlink_file(parent, path)
}

#[cfg(windows)]
pub(in crate::file_commands) fn pin_ancestors(path: &Path) -> io::Result<Vec<File>> {
    platform::pin_ancestors(path)
}
