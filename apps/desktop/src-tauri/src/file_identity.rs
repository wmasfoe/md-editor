use std::{fs::File, io};

#[derive(Clone, Copy, Debug, serde::Deserialize, Eq, PartialEq, serde::Serialize)]
pub(crate) struct FileId(pub(crate) u64, pub(crate) u64);

#[cfg(unix)]
pub(crate) fn file_id(file: &File) -> io::Result<FileId> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    if metadata.ino() == 0 {
        return Err(io::ErrorKind::Unsupported.into());
    }
    Ok(FileId(metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
fn windows_file_info(file: &File) -> io::Result<(FileId, u32)> {
    use std::{
        mem::MaybeUninit,
        os::windows::io::{AsRawHandle, RawHandle},
    };
    #[repr(C)]
    struct FileInformation {
        attributes: u32,
        times: [u32; 6],
        volume: u32,
        size: [u32; 2],
        link_count: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(file: RawHandle, info: *mut FileInformation) -> i32;
    }
    let mut info = MaybeUninit::uninit();
    // SAFETY: the handle is live and info points to storage for BY_HANDLE_FILE_INFORMATION.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the API initialized the complete structure on success.
    let info = unsafe { info.assume_init() };
    let index = (u64::from(info.index_high) << 32) | u64::from(info.index_low);
    if index == 0 {
        return Err(io::ErrorKind::Unsupported.into());
    }
    Ok((FileId(u64::from(info.volume), index), info.link_count))
}

#[cfg(windows)]
pub(crate) fn file_id(file: &File) -> io::Result<FileId> {
    windows_file_info(file).map(|(id, _)| id)
}

pub(crate) fn has_multiple_links(file: &File) -> io::Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(file.metadata()?.nlink() > 1)
    }
    #[cfg(windows)]
    {
        windows_file_info(file).map(|(_, links)| links > 1)
    }
}
