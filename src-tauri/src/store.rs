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

const NSEC: &str = "formstr:nsec";

/// The first desktop versions kept the secret key unencrypted, in `secure-store.json`. Moves it to the
/// encrypted file, where the page finds it, and deletes the old file only once the key is safely there.
pub fn take_old_secret(dir: &Path, kv: &JsonStore, secrets: &JsonStore) -> io::Result<()> {
    let old = dir.join("secure-store.json");
    let Ok(bytes) = fs::read(&old) else { return Ok(()) };
    let Ok(map) = serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&bytes) else { return Ok(()) };
    if let Some(nsec) = map.get(NSEC).and_then(|value| value.as_str()).filter(|nsec| !nsec.is_empty()) {
        let stored = secrets.map.lock().unwrap().get(NSEC).cloned();
        match stored {
            Some(stored) if stored == nsec => {}
            // Another key is there already: neither may be lost.
            Some(_) => return Ok(()),
            None => secrets.apply(BTreeMap::from([(NSEC.to_string(), nsec.to_string())]), vec![])?,
        }
        // What tells the page there is a key to take over.
        kv.apply(BTreeMap::from([("formstr:nsec-stored".to_string(), "1".to_string())]), vec![])?;
    }
    fs::remove_file(old)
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
    fn the_key_of_the_first_versions_moves_to_the_encrypted_file() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("secure-store.json");
        let open = || {
            let kv = JsonStore::open(dir.path().join("kv.json"), None);
            (kv, JsonStore::open(dir.path().join("secrets.bin"), Some([7u8; 32])))
        };
        fs::write(&old, br#"{"formstr:nsec":"nsec1old"}"#).unwrap();
        let (kv, secrets) = open();
        take_old_secret(dir.path(), &kv, &secrets).unwrap();
        assert!(!old.exists());
        let (kv, secrets) = open();
        assert_eq!(secrets.get(NSEC).as_deref(), Some("nsec1old"));
        assert_eq!(kv.get("formstr:nsec-stored").as_deref(), Some("1"));

        // A different key already there: the old file stays, and so does the key.
        fs::write(&old, br#"{"formstr:nsec":"nsec1other"}"#).unwrap();
        take_old_secret(dir.path(), &kv, &secrets).unwrap();
        assert!(old.exists());
        assert_eq!(secrets.get(NSEC).as_deref(), Some("nsec1old"));

        // Nothing in it: just an empty file to clear away.
        fs::write(&old, b"{}").unwrap();
        take_old_secret(dir.path(), &kv, &secrets).unwrap();
        assert!(!old.exists());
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
