//! The key that encrypts `secrets.bin`. It lives in the OS keychain (Windows Credential Manager,
//! macOS Keychain, the Secret Service on Linux). Where no keychain is available (a Linux desktop
//! without a keyring daemon) it falls back to `storage.key` next to the data, readable only by the
//! user, and keeps using that file from then on so the secrets stay readable.
//!
//! A fallback key is only ever made before any secrets exist. Once `secrets.bin` exists, a keychain
//! that fails (locked, prompt dismissed, D-Bus not up yet) is an error: a new key would make the
//! existing secrets unreadable and the user would find themselves signed out of every account.

use std::fs;
use std::path::Path;
use std::time::Duration;

const SERVICE: &str = "com.formstr.pages";
const ACCOUNT: &str = "storage-key";
const FALLBACK_FILE: &str = "storage.key";
const ATTEMPTS: u32 = 3;

pub fn storage_key(data_dir: &Path, secrets_file: &Path) -> Result<[u8; 32], String> {
    let fallback = data_dir.join(FALLBACK_FILE);
    if let Some(key) = fs::read_to_string(&fallback).ok().and_then(|hex| parse(&hex)) {
        return Ok(key);
    }
    let mut secrets_exist = secrets_file.exists();
    let mut last_error = String::new();
    for attempt in 0..ATTEMPTS {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(400 * attempt as u64));
        }
        match from_keychain(!secrets_exist) {
            Ok(key) => return Ok(key),
            // The keychain answered and has no key (deleted, reset, or the data folder came from another
            // computer or user): those secrets can never be read again. Keep the file aside and start over,
            // instead of refusing to open forever.
            Err(keyring::Error::NoEntry) if secrets_exist => {
                log::error!("The storage key is gone from the keychain; {} can't be decrypted", secrets_file.display());
                crate::store::set_aside(secrets_file);
                secrets_exist = false;
                // The keychain works: keep the new key there.
                match from_keychain(true) {
                    Ok(key) => return Ok(key),
                    Err(error) => last_error = error.to_string(),
                }
            }
            Err(error) => {
                last_error = error.to_string();
                log::warn!("OS keychain attempt {} failed: {last_error}", attempt + 1);
            }
        }
    }
    if secrets_exist {
        return Err(format!(
            "Formstr Pages couldn't read its key from the system keychain ({last_error}). Your accounts are \
             stored encrypted under that key, so the app won't start without it. Unlock the keychain and open \
             the app again."
        ));
    }
    log::warn!("OS keychain unavailable ({last_error}); keeping the storage key in {}", fallback.display());
    let key = random_key();
    crate::store::write_atomic(&fallback, hex::encode(key).as_bytes()).map_err(|e| e.to_string())?;
    restrict(&fallback);
    Ok(key)
}

/// Reads the key; makes and stores one only when `may_create` (no secrets were ever stored).
fn from_keychain(may_create: bool) -> Result<[u8; 32], keyring::Error> {
    let entry = keyring::Entry::new(SERVICE, ACCOUNT)?;
    match entry.get_password() {
        Ok(hex) => parse(&hex).ok_or(keyring::Error::Invalid("storage-key".into(), "not 32 hex bytes".into())),
        Err(keyring::Error::NoEntry) if may_create => {
            let key = random_key();
            entry.set_password(&hex::encode(key))?;
            // Read it back: some backends accept a write they can't keep.
            match entry.get_password().ok().and_then(|hex| parse(&hex)) {
                Some(stored) if stored == key => Ok(key),
                _ => Err(keyring::Error::NoStorageAccess("keychain did not keep the key".into())),
            }
        }
        Err(error) => Err(error),
    }
}

fn parse(hex_text: &str) -> Option<[u8; 32]> {
    hex::decode(hex_text.trim()).ok()?.try_into().ok()
}

fn random_key() -> [u8; 32] {
    let mut key = [0u8; 32];
    getrandom::getrandom(&mut key).expect("the OS random source is available");
    key
}

#[cfg(unix)]
fn restrict(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict(_path: &Path) {}
