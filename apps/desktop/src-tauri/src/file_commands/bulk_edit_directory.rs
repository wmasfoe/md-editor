//! Keep temporary creation, replacement, and cleanup in the verified parent directory.

use std::{ffi::OsStr, fs::File, io, path::Path};

#[cfg(unix)]
pub(super) struct BulkEditDirectory(File);

#[cfg(unix)]
impl BulkEditDirectory {
    pub(super) fn new(directory: File, _path: &Path) -> io::Result<Self> {
        Ok(Self(directory))
    }

    pub(super) fn handle(&self) -> &File {
        &self.0
    }

    pub(super) fn open_file(&self, name: &OsStr) -> io::Result<File> {
        unix::open(&self.0, name, unix::READ_EXISTING)
    }

    pub(super) fn create_temporary(&self, name: &OsStr) -> io::Result<File> {
        unix::open(&self.0, name, unix::CREATE_EXCLUSIVE)
    }

    pub(super) fn replace(&self, temporary: &OsStr, target: &OsStr) -> io::Result<()> {
        unix::replace(&self.0, temporary, target)
    }

    pub(super) fn remove(&self, name: &OsStr) -> io::Result<()> {
        unix::remove(&self.0, name)
    }
}

#[cfg(unix)]
mod unix {
    use std::{
        ffi::{c_char, c_int, CString, OsStr},
        fs::File,
        io,
        os::{
            fd::{AsRawFd, FromRawFd},
            unix::ffi::OsStrExt,
        },
    };

    #[cfg(target_os = "macos")]
    const FLAGS: (c_int, c_int, c_int, c_int, c_int) = (0x100, 0x4, 0x200, 0x800, 0x1000000);
    #[cfg(all(target_os = "linux", not(target_arch = "aarch64")))]
    const FLAGS: (c_int, c_int, c_int, c_int, c_int) = (0o400000, 0o4000, 0o100, 0o200, 0o2000000);
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    const FLAGS: (c_int, c_int, c_int, c_int, c_int) = (0o100000, 0o4000, 0o100, 0o200, 0o2000000);
    const O_NOFOLLOW: c_int = FLAGS.0;
    const O_NONBLOCK: c_int = FLAGS.1;
    const O_CREAT: c_int = FLAGS.2;
    const O_EXCL: c_int = FLAGS.3;
    const O_CLOEXEC: c_int = FLAGS.4;
    pub(super) const READ_EXISTING: c_int = O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC;
    pub(super) const CREATE_EXCLUSIVE: c_int = 2 | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC;

    extern "C" {
        fn openat(directory: c_int, name: *const c_char, flags: c_int, ...) -> c_int;
        fn renameat(from_fd: c_int, from: *const c_char, to_fd: c_int, to: *const c_char) -> c_int;
        fn unlinkat(directory: c_int, name: *const c_char, flags: c_int) -> c_int;
    }

    fn file_name(name: &OsStr) -> io::Result<CString> {
        CString::new(name.as_bytes())
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))
    }

    pub(super) fn open(directory: &File, name: &OsStr, flags: c_int) -> io::Result<File> {
        let name = file_name(name)?;
        // SAFETY: the descriptor is live, and name is a NUL-terminated leaf name.
        let fd = unsafe { openat(directory.as_raw_fd(), name.as_ptr(), flags, 0o666 as c_int) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: openat returned a newly owned descriptor.
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    pub(super) fn replace(directory: &File, temporary: &OsStr, target: &OsStr) -> io::Result<()> {
        let temporary = file_name(temporary)?;
        let target = file_name(target)?;
        let fd = directory.as_raw_fd();
        // SAFETY: both names and the descriptor stay live for the call.
        if unsafe { renameat(fd, temporary.as_ptr(), fd, target.as_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub(super) fn remove(directory: &File, name: &OsStr) -> io::Result<()> {
        let name = file_name(name)?;
        // SAFETY: name and the directory descriptor stay live for the call.
        if unsafe { unlinkat(directory.as_raw_fd(), name.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        fs::{self, OpenOptions},
        os::windows::fs::{MetadataExt, OpenOptionsExt},
        path::PathBuf,
    };

    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const FILE_SHARE_READ_WRITE: u32 = 3;

    pub(in crate::file_commands) struct BulkEditDirectory {
        path: PathBuf,
        ancestors: Vec<File>,
    }

    impl BulkEditDirectory {
        pub(in crate::file_commands) fn new(directory: File, path: &Path) -> io::Result<Self> {
            // Pin each canonical component from the volume/share root. Allow READ|WRITE
            // so same-directory atomic renames succeed while still denying delete/rename
            // of any canonical ancestor directory.
            let ancestors = path
                .ancestors()
                .filter(|path| path.has_root())
                .collect::<Vec<_>>();
            let mut pinned = Vec::with_capacity(ancestors.len());
            for ancestor in ancestors.into_iter().rev() {
                let handle = OpenOptions::new()
                    .access_mode(FILE_READ_ATTRIBUTES)
                    .share_mode(FILE_SHARE_READ_WRITE)
                    .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                    .open(ancestor)?;
                let metadata = handle.metadata()?;
                if !metadata.is_dir()
                    || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "parent moved",
                    ));
                }
                pinned.push(handle);
            }
            let pinned = Self {
                path: path.to_path_buf(),
                ancestors: pinned,
            };
            if super::file_id(pinned.handle())? != super::file_id(&directory)? {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "parent changed",
                ));
            }
            Ok(pinned)
        }

        pub(in crate::file_commands) fn handle(&self) -> &File {
            self.ancestors.last().expect("absolute parent has a root")
        }

        pub(in crate::file_commands) fn open_file(&self, name: &OsStr) -> io::Result<File> {
            let file = OpenOptions::new()
                .read(true)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(self.path.join(name))?;
            if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "target redirected",
                ));
            }
            Ok(file)
        }

        pub(in crate::file_commands) fn create_temporary(&self, name: &OsStr) -> io::Result<File> {
            OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .open(self.path.join(name))
        }

        pub(in crate::file_commands) fn replace(
            &self,
            temporary: &OsStr,
            target: &OsStr,
        ) -> io::Result<()> {
            fs::rename(self.path.join(temporary), self.path.join(target))
        }

        pub(in crate::file_commands) fn remove(&self, name: &OsStr) -> io::Result<()> {
            fs::remove_file(self.path.join(name))
        }
    }
}

#[cfg(windows)]
pub(super) use windows::BulkEditDirectory;

#[cfg(unix)]
pub(super) fn file_id(file: &File) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    if metadata.ino() == 0 {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "File ID unavailable",
        ));
    }
    Ok(format!(
        "{}:{}:{:?}",
        metadata.dev(),
        metadata.ino(),
        metadata.created().ok()
    ))
}

#[cfg(windows)]
pub(super) fn file_id(file: &File) -> io::Result<String> {
    use std::{
        ffi::c_void,
        os::windows::io::{AsRawHandle, RawHandle},
    };
    #[repr(C)]
    struct FileIdInfo {
        volume: u64,
        id: [u8; 16],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandleEx(
            file: RawHandle,
            class: i32,
            info: *mut c_void,
            size: u32,
        ) -> i32;
    }
    const FILE_ID_INFO: i32 = 18;
    let mut info = FileIdInfo {
        volume: 0,
        id: [0; 16],
    };
    // SAFETY: the handle is live and info is a writable FILE_ID_INFO buffer.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FILE_ID_INFO,
            (&mut info as *mut FileIdInfo).cast(),
            std::mem::size_of::<FileIdInfo>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    if info.id == [0; 16] {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "File ID unavailable",
        ));
    }
    Ok(format!(
        "{}:{:02x?}:{:?}",
        info.volume,
        info.id,
        file.metadata()?.created().ok()
    ))
}
