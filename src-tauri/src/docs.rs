//! Device copies of pages (drafts and unsaved edits), one file per page in `docs/`.
//! The web build keeps these in localStorage, where its ~5 MB quota skips big pages; here there is no quota.

use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::PathBuf;

pub struct DocStore {
    dir: PathBuf,
}

impl DocStore {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    /// File names come from a hash of the page's coordinate, so no coordinate can name a path.
    fn path(&self, coordinate: &str) -> PathBuf {
        self.dir.join(format!("{}.json", hex::encode(Sha256::digest(coordinate.as_bytes()))))
    }

    pub fn read(&self, coordinate: &str) -> io::Result<Option<String>> {
        match fs::read_to_string(self.path(coordinate)) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn write(&self, coordinate: &str, json: &str) -> io::Result<()> {
        crate::store::write_atomic(&self.path(coordinate), json.as_bytes())
    }

    pub fn remove(&self, coordinate: &str) -> io::Result<()> {
        match fs::remove_file(self.path(coordinate)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_read_remove() {
        let dir = tempfile::tempdir().unwrap();
        let docs = DocStore::new(dir.path().join("docs"));
        let coordinate = "33460:abc:../../etc/passwd";
        assert_eq!(docs.read(coordinate).unwrap(), None);
        docs.write(coordinate, r#"{"doc":1}"#).unwrap();
        assert_eq!(docs.read(coordinate).unwrap().as_deref(), Some(r#"{"doc":1}"#));
        // Stays inside docs/ whatever the coordinate says.
        assert_eq!(fs::read_dir(dir.path().join("docs")).unwrap().count(), 1);
        docs.remove(coordinate).unwrap();
        docs.remove(coordinate).unwrap();
        assert_eq!(docs.read(coordinate).unwrap(), None);
    }
}
