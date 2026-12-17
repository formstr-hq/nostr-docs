//! The local relay's cache (Nostr events and the outbox of unsent publishes) in SQLite, in place of the
//! web build's IndexedDB. Mirrors `StorageAdapter` from @formstr/local-relay: the page sends and receives
//! events as JSON and this file never interprets them beyond their id.

use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::Path;
use std::sync::Mutex;

pub struct RelayStore {
    db: Mutex<Connection>,
}

type Result<T> = std::result::Result<T, String>;

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

impl RelayStore {
    /// Opens the cache. Most of it is a cache of what the relays hold, but the outbox is not: it holds edits
    /// the relays don't have yet. So the file is only replaced when SQLite says it is damaged, and then the
    /// outbox (with the events it points at) is copied out of the damaged file first, as far as it can be read.
    /// Any other failure (the file locked by an antivirus, say) is retried; if it persists, the file is left
    /// untouched and the cache lives in memory for this run, so the next start finds the outbox again.
    pub fn open_or_reset(path: &Path) -> Self {
        let mut last = None;
        for delay_ms in [0u64, 250, 1000, 3000] {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            match Self::open(path) {
                Ok(store) => return store,
                Err(error) if is_damaged(&error) => {
                    last = Some(error);
                    break;
                }
                Err(error) => last = Some(error),
            }
        }
        let error = last.expect("at least one attempt");
        if !is_damaged(&error) {
            log::error!("{} could not be opened ({error}); relay cache kept in memory for this run", path.display());
            return Self::in_memory();
        }

        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut aside = path.as_os_str().to_owned();
        aside.push(format!(".unreadable-{stamp}"));
        // The journal files go with the database, and only once it has moved: a database kept in place
        // without its journal would lose the latest commits (unsent publishes among them).
        if let Err(error) = std::fs::rename(path, &aside) {
            log::error!("{} is damaged but could not be set aside ({error}); relay cache kept in memory", path.display());
            return Self::in_memory();
        }
        for suffix in ["-wal", "-shm"] {
            let mut from = path.as_os_str().to_owned();
            from.push(suffix);
            let mut to = aside.clone();
            to.push(suffix);
            let _ = std::fs::rename(&from, &to);
        }
        log::error!("{} is damaged ({error}); started a new relay cache", path.display());
        let store = Self::open(path).unwrap_or_else(|error| {
            log::error!("relay cache kept in memory only: {error}");
            Self::in_memory()
        });
        let (events, outbox) = salvage_outbox(Path::new(&aside));
        if !outbox.is_empty() {
            let kept = store.put_events(&events).and_then(|_| store.put_outbox(&outbox));
            match kept {
                Ok(()) => log::info!("kept {} unsent publishes from the damaged relay cache", outbox.len()),
                Err(error) => log::error!("could not keep the unsent publishes: {error}"),
            }
        }
        store
    }

    fn in_memory() -> Self {
        Self::init(Connection::open_in_memory().expect("in-memory SQLite")).expect("in-memory SQLite schema")
    }

    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let db = Connection::open(path)?;
        // Wait for a lock held briefly elsewhere instead of failing at once.
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        Self::init(db)
    }

    fn init(db: Connection) -> rusqlite::Result<Self> {
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS outbox (event_id TEXT PRIMARY KEY, json TEXT NOT NULL);",
        )?;
        // A damaged file can open fine and fail later: check it now, so open_or_reset can start a new one.
        let check: String = db.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
        if check != "ok" {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
                Some(check),
            ));
        }
        Ok(Self { db: Mutex::new(db) })
    }

    /// Every stored event as one JSON array (built here, so the page parses it once).
    pub fn load_all(&self) -> Result<String> {
        self.load_json("SELECT json FROM events")
    }

    pub fn load_outbox(&self) -> Result<String> {
        self.load_json("SELECT json FROM outbox")
    }

    fn load_json(&self, sql: &str) -> Result<String> {
        let db = self.db.lock().unwrap();
        let mut statement = db.prepare(sql).map_err(err)?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(err)?;
        let mut out = String::from("[");
        for (index, row) in rows.enumerate() {
            if index > 0 {
                out.push(',');
            }
            out.push_str(&row.map_err(err)?);
        }
        out.push(']');
        Ok(out)
    }

    pub fn put_events(&self, events: &[Value]) -> Result<()> {
        self.put("INSERT OR REPLACE INTO events (id, json) VALUES (?1, ?2)", events, "id")
    }

    pub fn put_outbox(&self, records: &[Value]) -> Result<()> {
        self.put("INSERT OR REPLACE INTO outbox (event_id, json) VALUES (?1, ?2)", records, "eventId")
    }

    fn put(&self, sql: &str, items: &[Value], id_field: &str) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction().map_err(err)?;
        {
            let mut statement = tx.prepare(sql).map_err(err)?;
            for item in items {
                let Some(id) = item.get(id_field).and_then(Value::as_str) else { continue };
                statement.execute(params![id, item.to_string()]).map_err(err)?;
            }
        }
        tx.commit().map_err(err)
    }

    pub fn delete_events(&self, ids: &[String]) -> Result<()> {
        self.delete("DELETE FROM events WHERE id = ?1", ids)
    }

    pub fn delete_outbox(&self, ids: &[String]) -> Result<()> {
        self.delete("DELETE FROM outbox WHERE event_id = ?1", ids)
    }

    fn delete(&self, sql: &str, ids: &[String]) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction().map_err(err)?;
        {
            let mut statement = tx.prepare(sql).map_err(err)?;
            for id in ids {
                statement.execute(params![id]).map_err(err)?;
            }
        }
        tx.commit().map_err(err)
    }

    pub fn clear(&self) -> Result<()> {
        self.db
            .lock()
            .unwrap()
            .execute_batch("DELETE FROM events; DELETE FROM outbox;")
            .map_err(err)
    }
}

/// SQLite's own verdict that the file is damaged or isn't a database (not a lock or an I/O hiccup).
fn is_damaged(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(e, _)
            if matches!(e.code, rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
    )
}

/// Reads what it can of the outbox, and the events it points at, from a damaged cache (read-only).
fn salvage_outbox(path: &Path) -> (Vec<Value>, Vec<Value>) {
    let Ok(db) = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return (Vec::new(), Vec::new());
    };
    let read = |sql: &str| -> Vec<Value> {
        let Ok(mut statement) = db.prepare(sql) else { return Vec::new() };
        let Ok(rows) = statement.query_map([], |row| row.get::<_, String>(0)) else { return Vec::new() };
        rows.filter_map(|row| row.ok()).filter_map(|json| serde_json::from_str(&json).ok()).collect()
    };
    let outbox = read("SELECT json FROM outbox");
    let events = read("SELECT events.json FROM events JOIN outbox ON outbox.event_id = events.id");
    (events, outbox)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn salvage_reads_the_outbox_and_only_the_events_it_points_at() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.db");
        {
            let store = RelayStore::open(&path).unwrap();
            store.put_events(&[json!({"id": "sent", "kind": 1}), json!({"id": "unsent", "kind": 1})]).unwrap();
            store.put_outbox(&[json!({"eventId": "unsent", "pending": ["wss://r"]})]).unwrap();
        }
        let (events, outbox) = salvage_outbox(&path);
        assert_eq!(outbox.len(), 1);
        assert_eq!(outbox[0]["eventId"], "unsent");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["id"], "unsent");
        // Nothing to read: nothing kept, no panic.
        assert_eq!(salvage_outbox(&dir.path().join("missing.db")).1.len(), 0);
    }
    #[test]
    fn a_file_that_is_not_a_database_is_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("relay.db");
        std::fs::write(&path, b"this is not sqlite at all, just text that is long enough to be read").unwrap();
        let store = RelayStore::open_or_reset(&path);
        store.put_outbox(&[json!({"eventId": "x"})]).unwrap();
        assert_eq!(serde_json::from_str::<Vec<Value>>(&store.load_outbox().unwrap()).unwrap().len(), 1);
        assert!(std::fs::read_dir(dir.path()).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains(".unreadable-")));
    }

    #[test]
    fn events_and_outbox_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("relay.db");
        let store = RelayStore::open(&path).unwrap();
        store
            .put_events(&[json!({"id": "a", "kind": 1, "content": "x"}), json!({"id": "b", "kind": 1})])
            .unwrap();
        store.put_events(&[json!({"id": "a", "kind": 1, "content": "y"})]).unwrap();
        store.put_outbox(&[json!({"eventId": "a", "pending": ["wss://r"], "attempts": 0, "nextAttemptAt": 0})]).unwrap();
        drop(store);

        let store = RelayStore::open(&path).unwrap();
        let events: Vec<Value> = serde_json::from_str(&store.load_all().unwrap()).unwrap();
        assert_eq!(events.len(), 2);
        assert!(events.iter().any(|e| e["id"] == "a" && e["content"] == "y"));
        let outbox: Vec<Value> = serde_json::from_str(&store.load_outbox().unwrap()).unwrap();
        assert_eq!(outbox[0]["pending"][0], "wss://r");

        store.delete_events(&["b".into()]).unwrap();
        store.delete_outbox(&["a".into()]).unwrap();
        assert_eq!(serde_json::from_str::<Vec<Value>>(&store.load_all().unwrap()).unwrap().len(), 1);
        assert_eq!(store.load_outbox().unwrap(), "[]");
        store.clear().unwrap();
        assert_eq!(store.load_all().unwrap(), "[]");
    }
}
