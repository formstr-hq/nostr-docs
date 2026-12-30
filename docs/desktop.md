# Desktop app (Tauri)

The desktop app is the same Vite build as the website in a native window (Tauri 2: WebView2 on Windows,
WKWebView on macOS, WebKitGTK on Linux). What differs is in `src-tauri/` (Rust), `src/lib/storage/`,
`src/lib/platform.ts` and `src/lib/localFiles.ts` (the page).

## Where it keeps things

Nothing of yours goes to the web view's IndexedDB or localStorage. Everything this device stores is a file in the
app's data folder:

| OS      | Folder |
|---------|--------|
| Windows | `%APPDATA%\com.formstr.pages\` |
| macOS   | `~/Library/Application Support/com.formstr.pages/` |
| Linux   | `~/.local/share/com.formstr.pages/` |

| File | Holds | Web build equivalent |
|------|-------|----------------------|
| `kv.json` | preferences and caches (theme, upload servers, the list of opened files) | localStorage |
| `secrets.bin` | accounts (encrypted nsec, NIP-46 client key) and the keys of pages opened here; encrypted with XChaCha20-Poly1305 | localStorage, IndexedDB |
| `docs/<sha256>.json` | the unsaved draft, recovery copies of files being edited, live-editing state, uploaded fonts | sessionStorage, IndexedDB |
| `relay.db` | the local relay's cache: Nostr events and the outbox of unsent publishes (SQLite) | IndexedDB |
| `storage.key` | only when there is no OS keychain (see below) | none |

The key for `secrets.bin` is in the OS keychain: Windows Credential Manager, macOS Keychain, or the Secret
Service on Linux (GNOME Keyring, KWallet). On a Linux desktop without one, and only on first start (before any
secrets exist), it is kept in `storage.key`, readable only by the user. Once `secrets.bin` exists, a keychain that
can't be read stops the app with a message instead of making a new key, which would leave the accounts
unreadable. A `kv.json` or `secrets.bin` that can't be read is renamed `*.unreadable-<time>`, never deleted; a
damaged `relay.db` is set aside the same way and a new cache started.

How the page reaches the files:

- `src/lib/storage/kv.ts`: all keys are loaded at start-up (`initStorage`, before the app's modules load, in
  `src/main.tsx`), reads are from memory, writes are batched to disk and flushed before the window closes. Code (and
  libraries) using `window.localStorage` directly get a stand-in over the same memory; `sessionStorage` is kept in
  memory only; `window.indexedDB` is removed. The one exception is downloaded speech models
  (`downloadCacheIndexedDB`), which are big and can be downloaded again.
- `src/lib/storage/docs.ts`: bigger pieces, one file each, written in order per key.
- `src/lib/storage/relayStorage.ts`: the relay worker can't call the app, so it asks the page over a
  `BroadcastChannel` and the page calls SQLite.
- `src/lib/storage/moveWebViewData.ts`: earlier desktop builds kept everything in the web view; the first start
  copies it into the files, checks it is there, then clears the old copy. The very first builds kept the secret
  key unencrypted in `secure-store.json`; `store.rs` moves it to `secrets.bin` and deletes that file.

## Files and links

- **Files on this computer** (`.docx`, `.md`, `.txt`) are edited in place. The "Open a file" card beside "New page" (or Ctrl+O), a double-click once
  the app is installed, Open with, or a drop on the window opens the file itself; it then shows as a card among
  the pages, marked "On this computer". Ctrl+S writes the file; Save as (Ctrl+Shift+S) continues in a new file, and also turns a new draft
  into one. Unsaved edits go to a recovery copy right after you stop typing, so closing the app loses nothing. A
  file changed by another app is noticed (on returning to the window, and before saving) and never overwritten
  without asking. Removing a file from the list leaves it on disk.
  - Word files: every block that wasn't edited is written back exactly as it was, an edited paragraph keeps the
    formatting the editor doesn't show, and headers, footnotes, styles and the rest of the package are untouched
    (`src/lib/ooxml/writer.ts`, tests: `npm run test:ooxml`). Parts the editor can't edit (drawings, tracked
    changes, page breaks inside text) show as read-only blocks. Pictures added go into the file.
  - Markdown files: blocks that weren't edited keep their original text, with the file's line ends, BOM and front
    matter (`src/lib/markdownMerge.ts`, tests: `npm run test:local-files`). A file with something the visual editor
    can't keep (pictures, HTML, task lists) opens as Markdown source. Text files are always edited as plain text.
- Opened files sit in the same grid as pages (All pages and Device), as cards marked **On this computer** with
  their format. A card's menu shows the file in its folder, turns the account copy on or off, or removes it from the
  list (the file stays where it is).
- **Keep a copy in my account** (per file, off by default; the sync button in the file's top bar, or the card's
  menu): the file is also kept as a page in your account, uploaded after it opens and after every save, encrypted
  like any page. The button says where it stands (only on this computer, syncing, synced, failed with Try again).
  If that page was edited elsewhere since, it isn't replaced and the file says so. **Sync my files** (account menu, the "Open a file" card,
  or "For all my files" in any file's sync menu) turns it on or off for every file on the list and every file opened
  later; a file can still be changed on its own afterwards. A file that isn't open uploads the next time it opens.
- **Pages** (in your account) also keep a real Word copy in `Documents/Formstr Pages`, written after each save and
  when opened. Renaming the page renames the file; deleting the page deletes it,
  unless it was changed outside the app: then it stays in the folder and the app says so. Double-clicking a copy opens its
  page. A copy edited in Word is never overwritten: the page offers to load those changes or ignore them.
- **Export**: a native Save dialog. PDF goes through the system's print dialog.
- The page can only read or write paths the user picked in a dialog, dropped, or opened with the app, and Word
  files directly inside `Documents/Formstr Pages` (`src-tauri/src/files.rs`). Picked paths are remembered across
  restarts (`opened-files.json`, the last 500). Every write goes to a temporary file that replaces the target only
  when complete.
- **Links**: `formstr-pages://doc/<naddr>#...` opens the page in the app. Links to `https://pages.formstr.app/...`
  clicked inside the app stay in the app; every other link opens in the browser.
- Sign-in: nsec (encrypted with a passphrase), a new account, or a bunker:// remote signer. There are no browser
  extensions in the app.

## Develop

Needs Rust 1.77.2 or newer (`rustup update stable`) and the platform's prerequisites
(<https://v2.tauri.app/start/prerequisites/>): on Windows the MSVC Build Tools ("Desktop development with C++")
and WebView2 (part of Windows 10/11); on Linux the WebKitGTK packages listed in `docker/desktop.Dockerfile`.

```
npm install
npm run desktop:dev      # the app, with the Vite dev server and hot reload
npm run desktop:test     # Rust unit tests (storage, files)
npm run desktop:build    # installers for this OS in src-tauri/target/release/bundle/
```

## Build for every OS with Docker

`docker/desktop.Dockerfile` builds from one Linux image; installers are copied to `release/<target>/`:

```
npm run desktop:docker:linux          # release/linux-amd64: .deb, .rpm, .AppImage
npm run desktop:docker:linux-arm64    # release/linux-arm64 (under QEMU on an x64 machine: slow)
npm run desktop:docker:windows        # release/windows-x64: NSIS setup .exe (cross-compiled with cargo-xwin)
npm run desktop:docker:rust-test      # the Rust unit tests on Linux
npm run desktop:docker:all
```

For arm64 on an x64 machine, enable emulation once: `docker run --privileged --rm tonistiigi/binfmt --install arm64`.

macOS can't be built in a container (Apple's SDK only runs on macOS), and the Windows `.msi` needs WiX, which only
runs on Windows. `.github/workflows/desktop.yml` builds those on macOS and Windows runners, and the Docker targets
on Linux runners (arm64 on a native arm64 runner). It runs on `main`, and by hand for any branch
(Actions > Desktop app > Run workflow), not on pull requests.

## Not done yet

- Code signing and notarisation (Windows Authenticode, Apple Developer ID) need certificates kept as CI secrets.
  Unsigned builds show SmartScreen / Gatekeeper warnings.
- Auto-update (`tauri-plugin-updater`) needs a signing key and a place to publish releases.
