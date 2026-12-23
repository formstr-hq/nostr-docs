# Architecture: nostr-docs (Formstr Pages)

Nostr-docs is a Nostr-based encrypted Markdown note editor. Users write private documents that are NIP-44 encrypted before being published as Nostr events. Documents can be shared via URL-embedded view keys. A shared document can have **multiple writers** (v2): each writer owns their own replaceable slot, all encrypted with the shared view key, and the owner controls write access with a roster. See `NIP-multi-writer-documents.md` and `SHARING-PLAN.md`.

---

## Provider Hierarchy

```
ThemeProvider
└── UserProvider          (auth state, login modal)
    └── RelayProvider     (relay list, must be inside UserProvider)
        └── DocumentProvider   (personal documents map, decrypt)
            └── SharedPagesProvider  (shared-with-me list)
                └── BrowserRouter
                    └── App UI (AppBar, Drawer, Routes)
```

`RelayProvider` must be inside `UserProvider` because it reads `user` to fetch the user's NIP-65 relay list (kind 10002).

---

## Event Kinds

| Kind  | NIP / Purpose | Notes |
|-------|--------------|-------|
| **0** | NIP-01 User metadata | Fetched on login to populate name/avatar. Closed after first event received or EOSE. |
| **5** | NIP-09 Deletion request | Fetched on startup with `#k: [33457, 33458]` filter so deleted documents are hidden. |
| **10002** | NIP-65 Relay list | Fetched per-user to switch from default relays to user-preferred relays. |
| **11234** | _(removed)_ | Was never implemented; the "shared with me" store is kind 34579 metadata carrying `viewKey` (see below). |
| **22457** | CRDT op (realtime) | App-specific, ephemeral. NIP‑44(viewKey) of `{ a: <attestation token|null>, m: <base64 Yjs sync message> }`, tagged `["a", <room>]`, signed by a per-tab session key. Live in-session merging only — Yjs is not stored. |
| **24578** | Presence (realtime) | Same shape as 22457 with a Yjs awareness update (remote carets). Ephemeral. |
| **33457** | Legacy encrypted document (replaceable) | Backward-compatible Markdown documents. Content is NIP‑44(viewKey) Markdown. New pages use **33458**; this kind remains readable and writable for legacy pages and links. Tags `["d", <document id>]` and `["a", <room>]`. |
| **33458** | Rich encrypted document (replaceable) | Default for new documents. Content is NIP‑44(viewKey) JSON `{format:"prosemirror-json",version:1,doc:<ProseMirror JSON>}`. HTML/Markdown/DOCX/PDF are adapters around this model. Tags `["d", <document id>]` and `["a", <room>]`; the same roster/realtime/sharing rules apply. |
| **34579** | Per-document metadata / roster | Encrypted JSON. Authored by each user for their own view (`{tags, title, layout, viewKey, editKey?, sharedAs?}`) **and**, for a v2 shared doc, by the **owner** as the shareable roster `{v:2, epoch, mode, title, tags, members[]}` encrypted with the document view key. Shared layout is a separate owner-authored `34579` event at `d = <root>:layout`, viewKey-encrypted, so it cannot overwrite the roster. `layout` holds canvas (notes/page), page size/margins/header-footer and document-level typography. Writes go through `nextCreatedAt()`. |
| **34581** | Session attestation token | Not published. A real-key-signed event embedded inside 22457/24578 payloads, binding a session key to its real pubkey (presence attribution / restricted-mode authorisation). |

---

## Transport (local relay)

All network I/O goes through a `@formstr/local-relay` Web Worker "local relay"
(`src/dataLayer/`). The main thread only declares interests (`subscribe`,
`fetchOne`, `fetchMany`) and publishes; the worker owns every connection
decision, caches events in its own IndexedDB (`pollerama-local-relay:nostr-docs`,
stores `events` + `outbox`), and re-delivers failed publishes from a durable
outbox. If the worker fails to boot, the helpers transparently fall back to the
plain `SimplePool` (`src/nostr/relayPool.ts`) — protection against errors.

Storage ownership is split by *what* the data is, not duplicated per event:

- **Events live in the local relay.** It is the single owner of event payloads —
  including device-only pages, which are signed with an empty `sig` and never
  published (they pass the worker's structural validation and are stored
  locally without fan-out). New events are **never** written to the legacy DB.
- **`nostr-docs-local` (`src/lib/localStore.ts`) owns per-document keys and flags
  only** — `viewKey`/`editKey`, `localOnly` (Device), `visited`, `trashedAt`,
  `pendingBroadcast`. Relays never hold these, and the local relay's event store
  has no place for them, so they keep a small address-keyed state store. Its write
  API (`saveLocalDocState`) takes no event and never persists one.

The legacy DB is **never deleted or migrated**; rows written before this rule keep
their `event` and stay readable (read-only back-compat), and reads union both
sources. Because the local relay's durable write-through is debounced (~1s, no
flush API), hydration resolves events from the relay cache first and falls back to
a live relay fetch (`resolveEventsByAddress`) when a page isn't on disk yet.

> Note: in this package `onEose` means the **local cache replay** finished, not
> the network. `fetchOne`/`fetchMany` therefore settle a short debounce after the
> last match (or a bounded grace window on an empty cache) instead of resolving on
> `onEose` — otherwise a cold cache resolves instantly and misses the network.


---

## Encryption Model

### Document content (kinds 33457 and 33458)

All document content is NIP-44 encrypted **before** being sent to relays. Relays only ever see ciphertext.

- **33458 (default)** stores a versioned ProseMirror JSON envelope:
  `{ "format": "prosemirror-json", "version": 1, "doc": { ... } }`.
- **33457 (legacy)** stores Markdown and remains readable/writable for old pages
  and links. New documents never use it.

Two encryption modes:

1. **Owner encryption** (personal documents): The signer's own pubkey is used as both sender and recipient. The NIP-44 conversation key is derived from `(privkey, pubkey)` where both sides are the same key.

2. **viewKey encryption** (shared documents) uses a random 32-byte key as the NIP-44 private key and its pubkey as the recipient. Share links carry the hex key in the URL fragment. Relays receive only encrypted copies of the key.

### Multi-writer documents (v2)

Each author publishes a replaceable version at `<kind>:<their-pubkey>:<document-id>` encrypted with the shared viewKey and tagged `["a", <room>]`. The owner signs a viewKey-encrypted roster (kind 34579) listing the members and write mode. Pages fetches versions by authorized author in restricted mode or by room in open mode and renders the newest valid version.

The roster carries `["owner_view_key", <ciphertext>]`. The owner's signer uses NIP-44 to encrypt the hex viewKey to the owner's own public key. On a new device, Pages verifies the owner signature and root address, asks the signer to decrypt the tag, then checks that the key decrypts the roster. Once Pages decrypts a document version, it stores the key locally. Collaborators use the share link as usual.

### EditKey (legacy)

Older shares used an editKey: a random 32-byte key used to `finalizeEvent` (sign) the shared document, so all editors wrote to **one** replaceable slot. New shares no longer use an editKey; legacy links still decode and work (a doc with no roster resolves to a single author).

### URL format

```
/doc/<naddr>#<nkeys>        (v2 carries viewKey, legacy may also carry editKey)
```

The hash fragment (`#`) is never sent to the server, so keys are client-only.

---

## Signer Types

The `signerManager` singleton (`src/signer/index.ts`) abstracts over three signing backends:

| Type | Class | Storage | Notes |
|------|-------|---------|-------|
| **NIP-07** | `nip07Signer` | Extension (hardware-wallet-style) | Private key never touches app memory |
| **NIP-46** | `createNip46Signer` | Remote bunker | Bunker URI stored in `localStorage`; private key stays in bunker |
| **LocalSigner** (guest) | `createLocalSigner` | `sessionStorage` only | Private key held in memory + sessionStorage (wiped on tab close). Pubkey stored in `localStorage` for UI continuity. |

The `signerManager` exposes:
- `getSigner()` — returns the active signer, or triggers the login modal if none is set
- `registerLoginModal(cb)` — called by `UserProvider` to wire up the React modal
- `onChange(cb)` — subscribe to login/logout events
- `restoreFromStorage()` — called once after `onChange` listeners are registered (in `UserProvider` `useEffect`)
- `hasSigner()` — returns `true` if a signer is active (avoids leaking `private signer` field)

---

## Data Flow

### Startup / Login

```
App mounts
  → UserProvider useEffect registers onChange + calls restoreFromStorage()
    → restoreFromStorage checks: bunkerUri? → NIP-46; pubkey only? → NIP-07; sessionStorage secret? → LocalSigner
    → notify() fires onChange
      → UserContext fetches kind-0 profile, sets user state
        → RelayProvider fetches kind-10002, switches to user relays
          → DocumentList useEffect fetches kind-33457 documents + kind-5 deletions
          → SharedPagesProvider loads kind-34579 metadata and recovers missing owner keys
            → DocMetadataProvider uses the same result for titles, tags and layouts
```

### Write / Save

```
User edits Markdown in DocEditorSurface
  → handleSave()
    → mdDirty: encryptContent(markdown, viewKey) → NIP-44 ciphertext
    → sign kind-33457 → publishEvent → addDocument → decrypt + add to DocumentContext
    → layoutDirty: setDocLayout(address, layout)
        → personal doc: self-encrypted kind-34579 {tags, title, layout}
        → shared owner: viewKey-encrypted kind-34579 at d=<root>:layout
```

### Share (v2)

```
ShareModal → onPrivateLink(canEdit, rotate, open)
  → shareV2.enableGroupSharing(...)
      → prepareOwnerContent() encrypts and signs the owner's version (33457 or 33458)
      → prepareRoster() self-encrypts the viewKey and signs the encrypted roster at d=<root>
      → prepareSharedLayout() prepares the optional layout at d=<root>:layout
      → publishEvent() sends content and roster concurrently through the durable outbox
      → cache the signed content, then publish the optional layout
  → URL = /doc/<naddr>#<{viewKey}>
  → member management: updateRosterMembers() add/remove editors (restricted mode)

Legacy edit-key shares: no roster → resolves as a single-author document; unchanged.
```

The owner signs all events after encrypting their payloads with the shared
`viewKey`. If preparation fails, the original document stays in the cache and
on the relays. Once publishing starts, each event is delivered and retried
independently.

### Delete

```
handleDelete()
  → guard: if isDraft return
  → deleteEvent({address, relays, reason}) → publishes kind-5 deletion request
  → removeDocument(id) → removes from DocumentContext Map
  → navigate("/") → returns user to home
```

---

## Headers, Footers and Sections

Running headers/footers are **document content**, not layout:

- They are `pageHeader` / `pageFooter` nodes in the ProseMirror document whose
  children are the band's blocks (paragraphs, tables, images, the
  left/center/right `bandRow`, `pageField` fields). The nodes are atoms, hidden
  in the body; each page sheet shows and edits them through a nested band
  editor bound to the node (local steps are mapped into the body, body changes
  come back as a minimal diff). They are saved in the same encrypted event as
  the body and merge character by character in live collaboration.
- Attributes: `variant` (`default`, `first`, `even` — Word's "different first
  page" / "different odd & even"), `section`, and `source` (the imported DOCX
  part and a fingerprint, so untouched bands export byte-for-byte). Imported
  blocks carry an `ooxml` attribute (original XML, properties, fingerprint);
  DOCX export warns if an imported band arrives without it.
- **Sections** (`src/lib/sections.ts`): a section break is a page break, or a
  page sheet, with `section` settings (page-setup overrides). Section 0 is the
  document `PageLayout`; later sections inherit and override. A section with
  no header/footer of its own uses the previous section's ("link to
  previous").
- **Exports**: HTML renders one section per page sheet; PDF paginates with
  Paged.js (real printed pages, per-page variants and page numbers; falls back
  to per-sheet layout if the library can't load); DOCX writes real
  header/footer parts per section and variant (see `src/lib/ooxml/README.md`).
- **Legacy layouts and templates**: a `PageLayout.header/footer` with
  plain-text slots (templates, and layouts saved before headers became
  content) is shown as the default band and moved into the document on the
  next save. Pages that are never saved again keep the layout form, which
  keeps rendering. Bands saved with their content in a node attribute (an
  early form) are converted to child content when loaded.

## Key Source Files

| File | Role |
|------|------|
| `src/signer/index.ts` | `signerManager` singleton — auth state machine |
| `src/signer/utils.ts` | localStorage / sessionStorage helpers for auth state |
| `src/contexts/UserContext.tsx` | React auth context, login modal wiring |
| `src/contexts/RelayContext.tsx` | Relay list management |
| `src/contexts/DocumentContext.tsx` | Personal document store + decrypt |
| `src/contexts/SharedDocsContext.tsx` | Shared-with-me document store |
| `src/nostr/kinds.ts` | Event kind constants |
| `src/nostr/sharedDoc.ts` | Multi-writer model: roster, author set, tip selection, group resolution |
| `src/nostr/shareV2.ts` | v2 share mechanics: enable group sharing, roster members, mode |
| `src/nostr/fetchFile.ts` | Fetch kind-33457 documents |
| `src/nostr/fetchProfile.ts` | Fetch kind-0 profile |
| `src/nostr/fetchDelete.ts` | Fetch kind-5 deletion requests |
| `src/nostr/publish.ts` | Publish events to relays (through the local relay) |
| `src/dataLayer/index.ts` | App data layer — worker bootstrap, subscribe/one-shot helpers, fallback |
| `src/dataLayer/relay.worker.ts` | Local-relay worker entry (IndexedDB namespace + prune policy) |
| `src/dataLayer/migration.ts` | One-time, non-destructive seed of the local relay from the legacy store |
| `src/nostr/relayPool.ts` | `SimplePool` used only as the fallback transport + `DEFAULT_RELAYS` |
| `src/nostr/relayPool.ts` | Shared `SimplePool` instance + default relays |
| `src/utils/encryption.ts` | `encryptContent()` wrapper |
| `src/utils/nkeys.ts` | URL hash encode/decode for view/edit keys |
| `src/components/editor/DocEditorController.tsx` | Save / delete / share orchestration |
| `src/lib/docLayout.ts` | Page layout + document block styles + normalization |
| `src/components/editor/DocumentPage.tsx` | Notes/page canvases (page frame, margins, header/footer, block styles) |
| `src/components/editor/PageSetupDialog.tsx` | Page setup + heading/body style UI |
| `src/utils/exportDocument.ts` | MD/HTML/PDF/DOCX export with page layout + page breaks |
| `src/components/DocPage.tsx` | Route-level document loader |
| `src/components/LoginModal.tsx` | Login method picker dialog |
