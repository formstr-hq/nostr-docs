# Shared edit access & live viewers — visuals

Screenshots and diagrams for the "edit link gave view access / viewers can't
follow live edits / sign in to edit" PR. Safe to delete.

| File | Shows |
| --- | --- |
| `01-edit-link-defaults-open.png` | Share dialog: turning on "Can edit" now defaults "Anyone with the link can edit" to on |
| `02-viewer-sees-live-edit.png` | A view-only recipient sees the owner's unsaved live edit and presence avatar |
| `03-signed-out-sign-in-to-edit.png` | A signed-out visitor on an open link gets a "Sign in to edit" action |
| `04-after-sign-in-edit-access.png` | After signing in the same tab has edit access, no reload |

## Where sharing settings live (nostr events)

| Kind | Event | Holds | Stored? |
| --- | --- | --- | --- |
| 33457 / 33458 | Page version | viewKey-encrypted content, one replaceable slot per author | relays |
| 34579 | Roster (`d` = `33457:<owner>:<d>`) | viewKey-encrypted `{ mode: "open" \| "restricted", members: [{ pubkey, role }] }` — the only source of edit rights | relays |
| 22457 | CRDT op | viewKey-encrypted Yjs sync messages (live typing) | ephemeral |
| 24578 | Presence | viewKey-encrypted Yjs awareness (cursors) | ephemeral |
| 34581 | Session attestation | real pubkey ↔ session key, embedded inside 22457/24578 payloads | never published alone |

The share URL is `/doc/<naddr>#<nkeys{viewKey}>` — identical for view and edit
links on v2 pages. Edit rights come only from the roster.

## Intended flow

```mermaid
flowchart TD
  subgraph Owner
    SD["Share dialog<br/>Can edit · Anyone with link can edit · Editors"]
    TY["Owner typing / cursor"]
  end
  subgraph Relays
    R["kind 34579 Roster<br/>mode + members"]
    V["kind 33457/33458 Page version"]
    OP["kind 22457 CRDT op (ephemeral)"]
    PR["kind 24578 Presence (ephemeral)"]
  end
  SD -- Generate link --> R
  SD -- save --> V
  TY --> OP
  TY --> PR
  L["Link /doc/naddr#nkeys{viewKey}"] --> REC["Recipient opens link"]
  REC -- fetchRoster --> R
  REC --> D{"canWrite?<br/>owner · mode=open · roster editor · legacy editKey<br/>(signed in)"}
  D -- yes --> W["Editable page<br/>live session: read + write"]
  D -- no --> VO["View-only page<br/>live session: read-only (NEW)"]
  D -- "signed out, could edit" --> SI["Sign in to edit (NEW)"] --> D
  OP --> W
  PR --> W
  OP --> VO
  PR --> VO
```

## What went wrong

```mermaid
flowchart LR
  subgraph "Bug 1: edit link → view access"
    A1["Can edit ON"] --> A2["'Anyone with link can edit'<br/>defaulted OFF"] --> A3["Roster saved:<br/>mode=restricted, members=[]"] --> A4["Nobody but the owner can edit;<br/>the 'edit link' is a view link"]
  end
  subgraph "Bug 2: viewer can't follow"
    B1["Recipient !canWrite"] --> B2["useCollabSession(null)<br/>never subscribes to 22457/24578"] --> B3["No live edits, no cursor;<br/>only saved versions"]
  end
  subgraph "Gap: signed out"
    C1["Signed-out visitor"] --> C2["Roster never fetched,<br/>no banner"] --> C3["No way to know<br/>signing in allows editing"]
  end
```
