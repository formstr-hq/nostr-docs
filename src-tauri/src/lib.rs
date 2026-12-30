//! Formstr Pages desktop app: the same Vite build as the website, with everything it keeps on the
//! device stored as files in the app's data folder instead of IndexedDB or localStorage.
//!
//!   kv.json        preferences and caches            (web: localStorage)
//!   secrets.bin    accounts and page keys             (web: localStorage, IndexedDB), encrypted, key in the OS keychain
//!   docs/*.json    drafts, recovery copies, live-editing state, fonts  (web: sessionStorage, IndexedDB)
//!   relay.db       the local relay's events + outbox  (web: IndexedDB)

mod docs;
mod files;
mod keyvault;
mod relay;
mod store;

use files::{Files, OpenRequest, Stat};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::PathBuf;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

struct Storage {
    kv: store::JsonStore,
    secrets: store::JsonStore,
    docs: docs::DocStore,
    relay: relay::RelayStore,
}

type Result<T> = std::result::Result<T, String>;

/// Why the data folder couldn't be opened (the keychain is locked, say). The page shows it instead of starting.
struct StorageError(String);

fn storage<'a>(app: &'a AppHandle) -> Result<State<'a, Storage>> {
    app.try_state::<Storage>().ok_or_else(|| match app.try_state::<StorageError>() {
        Some(error) => error.0.clone(),
        None => "Storage is not open.".to_string(),
    })
}

// ---- key-value stores ---------------------------------------------------------------------------

#[derive(Serialize)]
struct Loaded {
    kv: BTreeMap<String, String>,
    secrets: BTreeMap<String, String>,
}

#[tauri::command]
async fn storage_load(app: AppHandle) -> Result<Loaded> {
    let storage = storage(&app)?;
    Ok(Loaded { kv: storage.kv.snapshot(), secrets: storage.secrets.snapshot() })
}

#[tauri::command]
async fn storage_apply(app: AppHandle, store: String, set: BTreeMap<String, String>, remove: Vec<String>) -> Result<()> {
    let storage = storage(&app)?;
    let target = match store.as_str() {
        "kv" => &storage.kv,
        "secrets" => &storage.secrets,
        _ => return Err(format!("Unknown store {store}.")),
    };
    target.apply(set, remove).map_err(|e| e.to_string())
}

// ---- device copies of pages --------------------------------------------------------------------

#[tauri::command]
async fn doc_read(app: AppHandle, coordinate: String) -> Result<Option<String>> {
    storage(&app)?.docs.read(&coordinate).map_err(|e| e.to_string())
}

#[tauri::command]
async fn doc_write(app: AppHandle, coordinate: String, json: String) -> Result<()> {
    storage(&app)?.docs.write(&coordinate, &json).map_err(|e| e.to_string())
}

#[tauri::command]
async fn doc_remove(app: AppHandle, coordinate: String) -> Result<()> {
    storage(&app)?.docs.remove(&coordinate).map_err(|e| e.to_string())
}

// ---- local relay cache --------------------------------------------------------------------------

#[tauri::command]
async fn relay_load_all(app: AppHandle) -> Result<String> {
    storage(&app)?.relay.load_all()
}

#[tauri::command]
async fn relay_load_outbox(app: AppHandle) -> Result<String> {
    storage(&app)?.relay.load_outbox()
}

#[tauri::command]
async fn relay_put_events(app: AppHandle, events: Vec<Value>) -> Result<()> {
    storage(&app)?.relay.put_events(&events)
}

#[tauri::command]
async fn relay_delete_events(app: AppHandle, ids: Vec<String>) -> Result<()> {
    storage(&app)?.relay.delete_events(&ids)
}

#[tauri::command]
async fn relay_put_outbox(app: AppHandle, records: Vec<Value>) -> Result<()> {
    storage(&app)?.relay.put_outbox(&records)
}

#[tauri::command]
async fn relay_delete_outbox(app: AppHandle, ids: Vec<String>) -> Result<()> {
    storage(&app)?.relay.delete_outbox(&ids)
}

#[tauri::command]
async fn relay_clear(app: AppHandle) -> Result<()> {
    storage(&app)?.relay.clear()
}

// ---- the user's own files -----------------------------------------------------------------------

#[tauri::command]
async fn pick_save_path(app: AppHandle, files: State<'_, Files>, name: String, extensions: Vec<String>) -> Result<Option<String>> {
    let mut dialog = app.dialog().file().set_file_name(&name);
    if !extensions.is_empty() {
        let exts: Vec<&str> = extensions.iter().map(String::as_str).collect();
        dialog = dialog.add_filter(extensions.join(", ").to_uppercase(), &exts);
    }
    let Some(picked) = dialog.blocking_save_file() else { return Ok(None) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let path = files.approve_save_target(&path);
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
async fn pick_open_file(app: AppHandle, files: State<'_, Files>) -> Result<Option<OpenRequest>> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Documents", files::DOCUMENT_EXTENSIONS)
        .blocking_pick_file();
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    Ok(files.approve(&path))
}

#[tauri::command]
async fn file_write_begin(files: State<'_, Files>, path: String) -> Result<u32> {
    files.begin_write(&path)
}

/// The chunk travels as raw bytes (no JSON), with its handle in the `x-handle` header.
#[tauri::command]
async fn file_write_chunk(request: Request<'_>, files: State<'_, Files>) -> Result<()> {
    let handle: u32 = request
        .headers()
        .get("x-handle")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or("Missing file handle.")?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Expected raw bytes.".into()) };
    files.write_chunk(handle, bytes)
}

/// Ends a write. `commit`: the finished file replaces the target (returning its new size and time); otherwise
/// the partial file is thrown away and the target is left as it was.
#[tauri::command]
async fn file_write_end(files: State<'_, Files>, handle: u32, commit: bool) -> Result<Stat> {
    files.end_write(handle, commit)
}

#[tauri::command]
async fn file_stat(files: State<'_, Files>, path: String) -> Result<Option<Stat>> {
    files.stat(&path)
}

/// Documents/Formstr Pages, created if missing: every cloud page keeps a .docx copy there.
#[tauri::command]
async fn pages_folder(app: AppHandle, files: State<'_, Files>) -> Result<String> {
    let documents = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Documents")))
        .map_err(|e| e.to_string())?;
    let dir = files.set_pages_dir(&documents.join("Formstr Pages"))?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
async fn pages_folder_remove(files: State<'_, Files>, path: String) -> Result<()> {
    files.remove_in_pages_dir(&path)
}

/// Shows a file the app may use in Explorer / Finder / the file manager.
#[tauri::command]
async fn reveal_file(files: State<'_, Files>, path: String) -> Result<()> {
    files.stat(&path)?;
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| e.to_string())
}

#[tauri::command]
async fn file_read_chunk(files: State<'_, Files>, path: String, offset: u64, length: u32) -> Result<Response> {
    Ok(Response::new(files.read_chunk(&path, offset, length)?))
}

#[tauri::command]
async fn take_open_requests(files: State<'_, Files>) -> Result<Vec<OpenRequest>> {
    Ok(files.take_pending())
}

#[tauri::command]
async fn open_external(url: String) -> Result<()> {
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "https" | "http" | "mailto") {
        return Err("Only web and mail links open outside the app.".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

// ---- start-up -----------------------------------------------------------------------------------

/// Queues files and links from command-line arguments, a second launch, a drop or a deep link,
/// and tells the page to collect them.
fn deliver(app: &AppHandle, args: &[String], cwd: Option<&str>, links: bool) {
    let links = if links { files::link_args(args) } else { Vec::new() };
    deliver_items(app, files::document_args(args, cwd), links);
}

fn deliver_items(app: &AppHandle, paths: Vec<PathBuf>, links: Vec<String>) {
    let files = app.state::<Files>();
    let mut any = false;
    for path in paths {
        if let Some(request) = files.approve(&path) {
            files.queue(request);
            any = true;
        }
    }
    for url in links {
        files.queue(OpenRequest::Url { url });
        any = true;
    }
    if any {
        let _ = app.emit("native-open", ());
        focus(app);
    }
}

fn focus(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// The app's own pages: the bundled assets, or the Vite dev server while developing.
fn is_app_origin(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "asset" => true,
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") => true,
            // The Vite dev server, only in a development build.
            Some("localhost") | Some("127.0.0.1") => cfg!(debug_assertions),
            _ => false,
        },
        _ => false,
    }
}

/// Runs before the page's own scripts: a flag the page reads to pick native storage.
const INIT_SCRIPT: &str = "window.__FORMSTR_DESKTOP__ = true;";

/// macOS: the standard Quit item (Cmd+Q) ends the app without closing its window, so the page never gets
/// to write what is still in memory. This Quit closes the window instead; the page's close handler writes
/// everything, and the app exits once its last window is gone.
#[cfg(target_os = "macos")]
fn quit_through_window(app: &mut tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};
    let handle = app.handle().clone();
    let menu = Menu::default(&handle)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        for item in app_menu.items()? {
            if let MenuItemKind::Predefined(predefined) = &item {
                if predefined.text()?.starts_with("Quit") {
                    app_menu.remove(predefined)?;
                }
            }
        }
        app_menu.append(&MenuItem::with_id(&handle, "quit", "Quit Formstr Pages", true, Some("CmdOrCtrl+Q"))?)?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id() == "quit" {
            match app.get_webview_window("main") {
                Some(window) => {
                    let _ = window.close();
                }
                None => app.exit(0),
            }
        }
    });
    Ok(())
}

fn open_storage(app: &AppHandle) -> std::result::Result<Storage, Box<dyn std::error::Error>> {
    let dir: PathBuf = app.path().app_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    let secrets_file = dir.join("secrets.bin");
    let key = keyvault::storage_key(&dir, &secrets_file)?;
    let kv = store::JsonStore::open(dir.join("kv.json"), None);
    let secrets = store::JsonStore::open(secrets_file, Some(key));
    if let Err(error) = store::take_old_secret(&dir, &kv, &secrets) {
        log::error!("The key of an earlier version could not be moved: {error}");
    }
    Ok(Storage {
        kv,
        secrets,
        docs: docs::DocStore::new(dir.join("docs")),
        relay: relay::RelayStore::open_or_reset(&dir.join("relay.db")),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // First: a second launch (opening another file, or a link) hands its arguments to the running app.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            // Links in the arguments reach the deep-link handler below (the plugin's deep-link feature).
            deliver(app, &args, Some(cwd.as_str()), false);
            focus(app);
        }));
    }

    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(if cfg!(debug_assertions) { log::LevelFilter::Debug } else { log::LevelFilter::Info })
                .build(),
        )
        .manage(Files::default())
        .setup(|app| {
            let handle = app.handle().clone();
            // Files opened in earlier runs stay allowed, so Recent files open again.
            if let Ok(dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&dir);
                app.state::<Files>().remember_in(dir.join("opened-files.json"));
            }
            match open_storage(&handle) {
                Ok(storage) => {
                    app.manage(storage);
                }
                Err(error) => {
                    // The window still opens, so the page can say what went wrong (storage_load returns it).
                    log::error!("Could not open the data folder: {error}");
                    app.manage(StorageError(error.to_string()));
                }
            }

            let navigate_handle = handle.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Formstr Pages")
                .inner_size(1280.0, 820.0)
                .min_inner_size(380.0, 560.0)
                .initialization_script(INIT_SCRIPT)
                .on_navigation(move |url| {
                    if is_app_origin(url) {
                        return true;
                    }
                    // Links to the public site of a page open here; anything else opens in the browser.
                    if files::is_app_link(url.as_str()) {
                        navigate_handle.state::<Files>().queue(OpenRequest::Url { url: url.to_string() });
                        let _ = navigate_handle.emit("native-open", ());
                    } else if matches!(url.scheme(), "http" | "https" | "mailto") {
                        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                    }
                    false
                })
                .build()?;

            // Files dropped on the window: the page opens documents, and inserts pictures and the rest into the open page.
            let drops = handle.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                    let files = drops.state::<Files>();
                    let mut any = false;
                    for path in paths {
                        if let Some(request) = files.approve(path) {
                            files.queue(request);
                            any = true;
                        }
                    }
                    if any {
                        let _ = drops.emit("native-open", ());
                    }
                }
            });

            // formstr-pages:// links. Installers register the scheme; a dev build registers it now.
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                #[cfg(all(debug_assertions, any(target_os = "windows", target_os = "linux")))]
                let _ = app.deep_link().register_all();
                let links = handle.clone();
                app.deep_link().on_open_url(move |event| {
                    // macOS delivers files opened from Finder (the file associations) here as file:// URLs.
                    let mut paths = Vec::new();
                    let mut urls = Vec::new();
                    for url in event.urls() {
                        if url.scheme() == "file" {
                            if let Ok(path) = url.to_file_path() {
                                if files::is_document(&path) {
                                    paths.push(path);
                                }
                            }
                        } else if files::is_app_link(url.as_str()) {
                            urls.push(url.to_string());
                        }
                    }
                    deliver_items(&links, paths, urls);
                });
            }

            #[cfg(target_os = "macos")]
            quit_through_window(app)?;

            // Opened with a file or link (file association, "Open with", a link click).
            let args: Vec<String> = std::env::args().collect();
            deliver(&handle, &args, std::env::current_dir().ok().as_deref().and_then(|p| p.to_str()), true);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            storage_load,
            storage_apply,
            doc_read,
            doc_write,
            doc_remove,
            relay_load_all,
            relay_load_outbox,
            relay_put_events,
            relay_delete_events,
            relay_put_outbox,
            relay_delete_outbox,
            relay_clear,
            pick_save_path,
            pick_open_file,
            file_write_begin,
            file_write_chunk,
            file_write_end,
            file_stat,
            pages_folder,
            pages_folder_remove,
            reveal_file,
            file_read_chunk,
            take_open_requests,
            open_external,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Formstr Pages");
}
