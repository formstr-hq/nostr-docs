//! Opening and saving the user's own files: documents edited in place (like Word), imports and exports,
//! recovery files, and the copies of cloud pages kept in Documents/Formstr Pages.
//!
//! The page can only read or write a path the user chose: one picked in a native dialog, dropped on the
//! window, or passed when the app was opened with a file (file association, "Open with"). Those paths are
//! approved here, and remembered across restarts so Recent files open again. The one folder the page may use
//! freely is the pages folder (Documents/Formstr Pages), and only for document files directly inside it.
//! Any other path is refused.
//!
//! Writes go to a temporary file next to the target and replace it only once complete, so a crash or a
//! full disk never leaves a half-written document in place of the user's file.

use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

pub const DOCUMENT_EXTENSIONS: &[&str] = &["docx", "md", "markdown", "txt"];

/// The most paths remembered between runs (the oldest are dropped first).
const REMEMBERED_MAX: usize = 500;

struct Writer {
    file: File,
    temp: PathBuf,
    target: PathBuf,
}

#[derive(Default)]
pub struct Files {
    /// Approved paths, oldest first.
    approved: Mutex<Vec<PathBuf>>,
    /// Where approved paths are remembered between runs (unset in tests).
    remembered: Mutex<Option<PathBuf>>,
    /// Documents/Formstr Pages, once the page has asked for it.
    pages_dir: Mutex<Option<PathBuf>>,
    writers: Mutex<HashMap<u32, Writer>>,
    next_handle: AtomicU32,
    /// Files and links that arrived before the page asked for them (launch, second instance, drop, deep link).
    pending: Mutex<Vec<OpenRequest>>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OpenRequest {
    File { path: String, name: String, size: u64, modified: u64 },
    Url { url: String },
}

/// A file's size and last-modified time (ms since 1970), to tell whether it changed since the app last saw it.
#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Stat {
    pub size: u64,
    pub modified: u64,
}

/// One spelling per file: the canonical path, without Windows' `\\?\` prefix where a plain path means the same
/// (so a file saved through a dialog and the same file opened later are recognised as one).
pub fn normalize(path: &Path) -> Option<PathBuf> {
    let canonical = fs::canonicalize(path).ok()?;
    Some(strip_verbatim(canonical))
}

fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        // Only drive paths (C:\...): a verbatim UNC path keeps its prefix.
        if rest.len() >= 2 && rest.as_bytes()[1] == b':' {
            return PathBuf::from(rest.to_string());
        }
    }
    path
}

/// A path that may not exist yet (a save target): its folder normalized, its name kept.
pub fn normalize_target(path: &Path) -> Option<PathBuf> {
    if path.exists() {
        return normalize(path);
    }
    let parent = normalize(path.parent()?)?;
    Some(parent.join(path.file_name()?))
}

fn stat_of(meta: &fs::Metadata) -> Stat {
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|time| time.as_millis() as u64)
        .unwrap_or(0);
    Stat { size: meta.len(), modified }
}

/// Creates the temporary file that will replace `target`, with the target's own permissions: a save doesn't
/// make a private file readable by others. (Windows keeps access rights by folder; nothing to copy there.)
#[cfg(unix)]
fn create_like(temp: &Path, target: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    let Ok(meta) = fs::metadata(target) else { return File::create(temp) };
    let file = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(temp)?;
    file.set_permissions(meta.permissions())?;
    Ok(file)
}

#[cfg(not(unix))]
fn create_like(temp: &Path, _target: &Path) -> std::io::Result<File> {
    File::create(temp)
}

impl Files {
    /// Loads the paths approved in earlier runs, and remembers new ones in the same file.
    pub fn remember_in(&self, file: PathBuf) {
        if let Ok(text) = fs::read_to_string(&file) {
            if let Ok(paths) = serde_json::from_str::<Vec<String>>(&text) {
                let mut approved = self.approved.lock().unwrap();
                for path in paths {
                    let path = PathBuf::from(path);
                    if !approved.contains(&path) {
                        approved.push(path);
                    }
                }
            }
        }
        *self.remembered.lock().unwrap() = Some(file);
    }

    fn add(&self, path: PathBuf) {
        let snapshot = {
            let mut approved = self.approved.lock().unwrap();
            approved.retain(|known| known != &path);
            approved.push(path);
            let excess = approved.len().saturating_sub(REMEMBERED_MAX);
            approved.drain(..excess);
            approved.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>()
        };
        let Some(file) = self.remembered.lock().unwrap().clone() else { return };
        if let Ok(json) = serde_json::to_vec(&snapshot) {
            let temp = file.with_extension("json.tmp");
            if fs::write(&temp, json).is_ok() {
                let _ = fs::rename(&temp, &file);
            }
        }
    }

    pub fn approve(&self, path: &Path) -> Option<OpenRequest> {
        let path = normalize(path)?;
        let meta = fs::metadata(&path).ok()?;
        if !meta.is_file() {
            return None;
        }
        let name = path.file_name()?.to_string_lossy().into_owned();
        self.add(path.clone());
        let Stat { size, modified } = stat_of(&meta);
        Some(OpenRequest::File { path: path.to_string_lossy().into_owned(), name, size, modified })
    }

    /// Records a path picked in a save dialog (it may not exist yet), and returns it as the app spells it.
    pub fn approve_save_target(&self, path: &Path) -> PathBuf {
        let path = normalize_target(path).unwrap_or_else(|| path.to_path_buf());
        self.add(path.clone());
        path
    }

    /// Sets (and creates) the pages folder; documents directly inside it may be read and written.
    pub fn set_pages_dir(&self, dir: &Path) -> Result<PathBuf, String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let dir = normalize(dir).ok_or("The pages folder can't be opened.")?;
        *self.pages_dir.lock().unwrap() = Some(dir.clone());
        Ok(dir)
    }

    fn in_pages_dir(&self, path: &Path) -> bool {
        let Some(dir) = self.pages_dir.lock().unwrap().clone() else { return false };
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return false };
        if name.starts_with('.') || !is_document(path) {
            return false;
        }
        // A link placed in the folder could point anywhere: only real files (or names not yet used) count.
        if fs::symlink_metadata(path).map(|meta| meta.file_type().is_symlink()).unwrap_or(false) {
            return false;
        }
        path.parent().and_then(normalize).as_deref() == Some(dir.as_path())
    }

    fn check(&self, path: &str) -> Result<PathBuf, String> {
        let wanted = PathBuf::from(path);
        if self.in_pages_dir(&wanted) {
            return Ok(wanted);
        }
        let approved = self.approved.lock().unwrap();
        if approved.contains(&wanted) {
            return Ok(wanted);
        }
        if let Some(normal) = normalize_target(&wanted) {
            if approved.contains(&normal) {
                return Ok(normal);
            }
        }
        Err("This file was not chosen by you.".into())
    }

    pub fn queue(&self, request: OpenRequest) {
        self.pending.lock().unwrap().push(request);
    }

    pub fn take_pending(&self) -> Vec<OpenRequest> {
        std::mem::take(&mut *self.pending.lock().unwrap())
    }

    pub fn begin_write(&self, path: &str) -> Result<u32, String> {
        let target = self.check(path)?;
        let name = target.file_name().ok_or("Not a file path.")?.to_string_lossy().into_owned();
        let handle = self.next_handle.fetch_add(1, Ordering::Relaxed) + 1;
        // Its own temporary file per write: two saves to one file never write into each other.
        let temp = target.with_file_name(format!(".{name}.{}.{handle}.formstr-saving", std::process::id()));
        let file = create_like(&temp, &target).map_err(|e| e.to_string())?;
        self.writers.lock().unwrap().insert(handle, Writer { file, temp, target });
        Ok(handle)
    }

    pub fn write_chunk(&self, handle: u32, bytes: &[u8]) -> Result<(), String> {
        let mut writers = self.writers.lock().unwrap();
        let writer = writers.get_mut(&handle).ok_or("Unknown file handle.")?;
        writer.file.write_all(bytes).map_err(|e| e.to_string())
    }

    /// Finishes a write: with `commit` the new file replaces the target, otherwise it is thrown away.
    pub fn end_write(&self, handle: u32, commit: bool) -> Result<Stat, String> {
        let Writer { file, temp, target } = self.writers.lock().unwrap().remove(&handle).ok_or("Unknown file handle.")?;
        let synced = file.sync_all();
        drop(file);
        if !commit {
            let _ = fs::remove_file(&temp);
            return Err("The save was cancelled.".into());
        }
        if let Err(error) = synced.and_then(|_| fs::rename(&temp, &target)) {
            let _ = fs::remove_file(&temp);
            return Err(if error.kind() == std::io::ErrorKind::PermissionDenied {
                format!(
                    "Couldn't save {}: it may be open in another program (such as Word), or read-only.",
                    target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
                )
            } else {
                error.to_string()
            });
        }
        fs::metadata(&target).map(|meta| stat_of(&meta)).map_err(|e| e.to_string())
    }

    pub fn read_chunk(&self, path: &str, offset: u64, length: u32) -> Result<Vec<u8>, String> {
        let path = self.check(path)?;
        let mut file = File::open(path).map_err(|e| e.to_string())?;
        file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        let length = length.min(64 * 1024 * 1024);
        let mut buffer = Vec::with_capacity(length as usize);
        file.take(length as u64).read_to_end(&mut buffer).map_err(|e| e.to_string())?;
        Ok(buffer)
    }

    /// Size and modified time of an allowed file; None when it no longer exists.
    pub fn stat(&self, path: &str) -> Result<Option<Stat>, String> {
        let path = self.check(path)?;
        Ok(fs::metadata(path).ok().filter(|meta| meta.is_file()).map(|meta| stat_of(&meta)))
    }

    /// Deletes a document in the pages folder (a cloud page's copy, when the page is renamed or deleted).
    pub fn remove_in_pages_dir(&self, path: &str) -> Result<(), String> {
        let path = PathBuf::from(path);
        if !self.in_pages_dir(&path) {
            return Err("Only files in the pages folder can be removed.".into());
        }
        match fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        }
    }
}

/// Document files among command-line arguments (file association, "Open with", a second launch).
pub fn document_args(args: &[String], cwd: Option<&str>) -> Vec<PathBuf> {
    args.iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-') && !arg.contains("://"))
        .map(|arg| {
            let path = PathBuf::from(arg);
            match (path.is_relative(), cwd) {
                (true, Some(cwd)) => Path::new(cwd).join(path),
                _ => path,
            }
        })
        .filter(|path| is_document(path))
        .collect()
}

pub fn is_document(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| DOCUMENT_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Links this app opens: formstr-pages://doc/<naddr>#nkeys=… and https://pages.formstr.app/… .
pub fn link_args(args: &[String]) -> Vec<String> {
    args.iter().skip(1).filter(|arg| is_app_link(arg)).cloned().collect()
}

pub fn is_app_link(url: &str) -> bool {
    url.starts_with("formstr-pages://") || url.starts_with("https://pages.formstr.app/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_approved_paths_are_readable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("book.docx");
        fs::write(&path, b"0123456789").unwrap();
        let other = dir.path().join("secret.txt");
        fs::write(&other, b"no").unwrap();

        let files = Files::default();
        assert!(files.read_chunk(path.to_str().unwrap(), 0, 4).is_err());
        let Some(OpenRequest::File { path: approved, name, size, .. }) = files.approve(&path) else { panic!() };
        assert_eq!((name.as_str(), size), ("book.docx", 10));
        assert_eq!(files.read_chunk(&approved, 2, 4).unwrap(), b"2345");
        assert_eq!(files.read_chunk(&approved, 8, 100).unwrap(), b"89");
        assert!(files.read_chunk(other.to_str().unwrap(), 0, 2).is_err());
    }

    #[test]
    fn writes_only_to_a_chosen_target() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("out.md");
        let files = Files::default();
        assert!(files.begin_write(target.to_str().unwrap()).is_err());
        files.approve_save_target(&target);
        let handle = files.begin_write(target.to_str().unwrap()).unwrap();
        files.write_chunk(handle, b"a,b\n").unwrap();
        files.write_chunk(handle, b"1,2\n").unwrap();
        assert!(!target.exists(), "nothing replaces the target before the write is complete");
        let stat = files.end_write(handle, true).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"a,b\n1,2\n");
        assert_eq!(stat.size, 8);
        assert!(files.write_chunk(handle, b"x").is_err());

        // A cancelled write leaves the file as it was, and no temporary file behind.
        let handle = files.begin_write(target.to_str().unwrap()).unwrap();
        files.write_chunk(handle, b"partial").unwrap();
        assert!(files.end_write(handle, false).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"a,b\n1,2\n");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_save_keeps_the_files_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("private.md");
        fs::write(&target, b"old").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        let files = Files::default();
        files.approve_save_target(&target);
        for mode in [0o600, 0o640, 0o755] {
            fs::set_permissions(&target, fs::Permissions::from_mode(mode)).unwrap();
            let handle = files.begin_write(target.to_str().unwrap()).unwrap();
            files.write_chunk(handle, b"new").unwrap();
            files.end_write(handle, true).unwrap();
            assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o777, mode);
        }
        assert_eq!(fs::read(&target).unwrap(), b"new");
    }

    #[test]
    fn a_saved_file_and_the_same_file_opened_later_have_one_path() {
        let dir = tempfile::tempdir().unwrap();
        let files = Files::default();
        fs::create_dir(dir.path().join("sub")).unwrap();
        // A roundabout spelling from a dialog is stored the way the file opens later.
        let saved = files.approve_save_target(&dir.path().join("sub").join("..").join("Book.docx"));
        assert!(!saved.to_string_lossy().contains(".."));
        let handle = files.begin_write(saved.to_str().unwrap()).unwrap();
        files.write_chunk(handle, b"pk").unwrap();
        files.end_write(handle, true).unwrap();
        let Some(OpenRequest::File { path: opened, .. }) = files.approve(&saved) else { panic!() };
        assert_eq!(opened, saved.to_string_lossy());
        assert!(!opened.starts_with(r"\\?\"));
    }

    #[test]
    fn remembers_approved_paths_across_runs() {
        let dir = tempfile::tempdir().unwrap();
        let book = dir.path().join("book.docx");
        fs::write(&book, b"x").unwrap();
        let memory = dir.path().join("approved.json");
        let first = Files::default();
        first.remember_in(memory.clone());
        first.approve(&book).unwrap();

        let second = Files::default();
        assert!(second.stat(book.to_str().unwrap()).is_err());
        second.remember_in(memory);
        let normal = normalize(&book).unwrap();
        assert_eq!(second.stat(normal.to_str().unwrap()).unwrap().unwrap().size, 1);
    }

    #[test]
    fn the_pages_folder_allows_only_documents_directly_inside() {
        let dir = tempfile::tempdir().unwrap();
        let files = Files::default();
        let pages = files.set_pages_dir(&dir.path().join("Formstr Pages")).unwrap();
        let inside = pages.join("Budget.docx");
        let handle = files.begin_write(inside.to_str().unwrap()).unwrap();
        files.write_chunk(handle, b"pk").unwrap();
        files.end_write(handle, true).unwrap();
        assert_eq!(files.stat(inside.to_str().unwrap()).unwrap().unwrap().size, 2);
        assert!(files.begin_write(pages.join("notes.pdf").to_str().unwrap()).is_err());
        assert!(files.begin_write(dir.path().join("outside.docx").to_str().unwrap()).is_err());
        assert!(files.begin_write(pages.join("..").join("up.docx").to_str().unwrap()).is_err());
        files.remove_in_pages_dir(inside.to_str().unwrap()).unwrap();
        assert!(!inside.exists());
        assert!(files.remove_in_pages_dir(dir.path().join("outside.docx").to_str().unwrap()).is_err());
    }

    #[test]
    fn picks_documents_and_links_from_args() {
        let args: Vec<String> = ["app", "--flag", "a.DOCX", "notes.pdf", "formstr-pages://doc/x#nkeys=y", "b.md"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let found = document_args(&args, Some("/home/me"));
        assert_eq!(found, vec![Path::new("/home/me").join("a.DOCX"), Path::new("/home/me").join("b.md")]);
        assert_eq!(link_args(&args), vec!["formstr-pages://doc/x#nkeys=y".to_string()]);
    }
}
