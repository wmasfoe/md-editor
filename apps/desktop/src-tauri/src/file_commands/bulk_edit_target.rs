//! Identity of the directory entry and the opened file used for a bulk edit.

use std::{
    ffi::OsStr,
    fs::File,
    io,
    path::{Path, PathBuf},
};

use super::{
    bulk_edit_directory::{file_id, BulkEditDirectory},
    path_utils::{
        ensure_path_inside_root, is_markdown_path, normalize_path_without_fs, strip_verbatim_prefix,
    },
    workspace_access::WorkspaceAccess,
};

pub(super) fn check_edit_scope(
    workspace: &WorkspaceAccess,
    root: &Path,
    path: &Path,
) -> Result<(), String> {
    let path = normalize_path_without_fs(path);
    ensure_path_inside_root(workspace.root(), &path)
        .or_else(|_| ensure_path_inside_root(&normalize_path_without_fs(root), &path))
}

pub(super) struct BulkEditTarget {
    pub(super) path: PathBuf,
    pub(super) directory: BulkEditDirectory,
    root_id: String,
    parent_id: String,
}

impl BulkEditTarget {
    pub(super) fn open(workspace: &WorkspaceAccess, source: &Path) -> io::Result<(Self, File)> {
        let (file, path) = workspace.open_target(source)?;
        if !is_markdown_path(&path) || !file.metadata()?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Not a Markdown file",
            ));
        }
        let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let (directory, opened_parent) = workspace.open_target(parent)?;
        require(opened_parent == parent && directory.metadata()?.is_dir())?;
        let target = Self {
            root_id: file_id(workspace.directory())?,
            parent_id: file_id(&directory)?,
            directory: BulkEditDirectory::new(directory, parent)?,
            path,
        };
        let opened = target.open_file(workspace)?;
        require(file_id(&opened)? == file_id(&file)?)?;
        Ok((target, opened))
    }

    pub(super) fn canonical_path(&self) -> PathBuf {
        strip_verbatim_prefix(&self.path)
    }

    pub(super) fn name(&self) -> &OsStr {
        self.path
            .file_name()
            .expect("opened Markdown file has a name")
    }

    pub(super) fn identity(&self, file: &File) -> io::Result<String> {
        Ok(format!(
            "{}/{}/{}",
            self.root_id,
            self.parent_id,
            file_id(file)?
        ))
    }

    pub(super) fn validate_live(
        &self,
        workspace: &WorkspaceAccess,
        root_path: &Path,
        source: &Path,
        file: &File,
    ) -> io::Result<()> {
        let current_root = WorkspaceAccess::open(root_path)?;
        require(
            current_root.root() == workspace.root()
                && file_id(current_root.directory())? == self.root_id,
        )?;
        require(
            workspace.checked_path(self.directory.handle())?
                == self.path.parent().ok_or(io::ErrorKind::InvalidInput)?,
        )?;
        let (actual, path) = workspace.open_target(source)?;
        let current = self.open_file(workspace)?;
        let expected = file_id(file)?;
        require(
            path == self.path && file_id(&actual)? == expected && file_id(&current)? == expected,
        )
    }

    pub(super) fn open_file(&self, workspace: &WorkspaceAccess) -> io::Result<File> {
        let file = self.directory.open_file(self.name())?;
        require(file.metadata()?.is_file() && workspace.checked_path(&file)? == self.path)?;
        Ok(file)
    }
}

fn require(matches: bool) -> io::Result<()> {
    if matches {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Workspace target changed",
        ))
    }
}
