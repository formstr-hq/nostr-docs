//! Key-value stores kept as files in the app's data folder: what the web build keeps in localStorage.
//!
//! Two stores: `kv.json` (preferences, caches) in plain JSON, and `secrets.bin` (accounts, page keys,
//! writer keys, invitations) encrypted with XChaCha20-Poly1305 under a key from the OS keychain
//! (see `keyvault.rs`). The web page decides which key goes where (src/lib/storage/kv.ts).
//!
//! Every change rewrites the whole file through a temporary file and a rename, so a crash leaves
//! either the old or the new file, never half of one.

use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAGIC: &[u8; 4] = b"FPG1";

pub struct JsonStore {
    path: PathBuf,
    cipher: Option<XChaCha20Poly1305>,
    map: Mutex<BTreeMap<String, String>>,
}

impl JsonStore {
    /// Opens a store; `key` makes it encrypted. A file that can't be read is set aside (never deleted)
    /// and the store starts empty, so one bad file can't stop the app from opening.
    pub fn open(path: PathBuf, key: Option<[u8; 32]>) -> Self {
        let cipher = key.map(|k| XChaCha20Poly1305::new(Key::from_slice(&k)));
        let map = match fs::read(&path) {
            Ok(bytes) => match decode(&bytes, cipher.as_ref()) {
                Some(map) => map,
                None => {
                    set_aside(&path);
                    BTreeMap::new()
                }
            },
            Err(_) => BTreeMap::new(),
        };
        Self { path, cipher, map: Mutex::new(map) }
    }

    pub fn snapshot(&self) -> BTreeMap<String, String> {
        self.map.lock().unwrap().clone()
    }

    #[cfg(test)]
    pub fn get(&self, key: &str) -> Option<String> {
        self.map.lock().unwrap().get(key).cloned()
    }

    /// Applies a batch of sets and removals and writes the file once.
    pub fn apply(&self, set: BTreeMap<String, String>, remove: Vec<String>) -> io::Result<()> {
        let mut map = self.map.lock().unwrap();
        for key in remove {
            map.remove(&key);
        }
        map.extend(set);
        let json = serde_json::to_vec(&*map).map_err(io::Error::other)?;
        let bytes = match &self.cipher {
            Some(cipher) => encrypt(cipher, &json)?,
            None => json,
        };
        write_atomic(&self.path, &bytes)
    }
}

fn decode(bytes: &[u8], cipher: Option<&XChaCha20Poly1305>) -> Option<BTreeMap<String, String>> {
    let json = match cipher {
        Some(cipher) => {
            if bytes.len() < 4 + 24 || &bytes[..4] != MAGIC {
                return None;
            }
            let nonce = XNonce::from_slice(&bytes[4..28]);
            cipher.decrypt(nonce, &bytes[28..]).ok()?
        }
        None => bytes.to_vec(),
    };
    serde_json::from_slice(&json).ok()
}

fn encrypt(cipher: &XChaCha20Poly1305, plain: &[u8]) -> io::Result<Vec<u8>> {
    let mut nonce = [0u8; 24];
    getrandom::getrandom(&mut nonce).map_err(|e| io::Error::other(e.to_string()))?;
    let sealed = cipher
        .encrypt(XNonce::from_slice(&nonce), plain)
        .map_err(|_| io::Error::other("encryption failed"))?;
    let mut out = Vec::with_capacity(4 + 24 + sealed.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    Ok(out)
}

pub fn set_aside(path: &Path) {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut aside = path.as_os_str().to_owned();
    aside.push(format!(".unreadable-{stamp}"));
    log::error!("{} could not be read; kept as {:?}", path.display(), aside);
    let _ = fs::rename(path, PathBuf::from(aside));
}

/// Writes through a temporary file in the same folder, then renames it over the target.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn plain_store_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kv.json");
        let store = JsonStore::open(path.clone(), None);
        store.apply(set(&[("a", "1"), ("b", "2")]), vec![]).unwrap();
        store.apply(BTreeMap::new(), vec!["a".into()]).unwrap();
        let again = JsonStore::open(path, None);
        assert_eq!(again.get("a"), None);
        assert_eq!(again.get("b").as_deref(), Some("2"));
    }

    #[test]
    fn encrypted_store_hides_values_and_needs_the_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.bin");
        let key = [7u8; 32];
        JsonStore::open(path.clone(), Some(key)).apply(set(&[("nsec", "very-secret")]), vec![]).unwrap();
        let raw = fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("very-secret"));
        assert_eq!(JsonStore::open(path.clone(), Some(key)).get("nsec").as_deref(), Some("very-secret"));

        // The wrong key: the file is set aside, not deleted, and the store starts empty.
        let wrong = JsonStore::open(path.clone(), Some([8u8; 32]));
        assert_eq!(wrong.get("nsec"), None);
        assert!(!path.exists());
        let kept = fs::read_dir(dir.path()).unwrap().filter_map(|e| e.ok()).any(|e| {
            e.file_name().to_string_lossy().starts_with("secrets.bin.unreadable-")
        });
        assert!(kept);
    }
}
