import { verifyEvent, type Event, type EventTemplate } from "nostr-tools";
import { publishEvent } from "./publish";
import { signerManager } from "../signer";
import { isDocumentKind, KIND_DOC_METADATA, KIND_FILE } from "./kinds";
import { fetchMany, fetchOne } from "../dataLayer";
import {
  decodeRosterEvent,
  decryptWithViewKey,
  encryptWithViewKey,
  parseRootAddress,
  rosterDTag,
  type DocMember,
  type DocMode,
} from "./sharedDoc";
import { layoutEquals, normalizePageLayout, type PageLayout } from "../lib/docLayout";

const OWNER_VIEW_KEY = "owner_view_key";

export interface DocMetadata {
  tags: string[];
  title?: string;
  /** Page geometry, header/footer and document typography. */
  layout?: PageLayout;
  viewKey?: string;
  editKey?: string;
  sharedAs?: string; // address of the shared (editKey-signed) copy
  /** Present (2) only on the owner's viewKey-encrypted roster for a group doc. */
  v?: number;
  /** v2 access mode for content versions. */
  mode?: DocMode;
  /** v2 group-doc roster: authorized authors and roles. */
  members?: DocMember[];
}

/**
 * High-water mark of `created_at` per document address.
 *
 * KIND_DOC_METADATA is parameterised-replaceable, so a relay stores an event
 * only if its `created_at` is strictly newer than the one it holds. `created_at`
 * has 1-second granularity, so two metadata writes in the same second (e.g.
 * rename + add a tag) collided and the relay silently dropped the second — the
 * just-added tag vanished on reload. Seeding this from fetched events and always
 * emitting `max(now, last + 1)` guarantees monotonic timestamps.
 */
const metaHighWater = new Map<string, number>();

function nextCreatedAt(address: string): number {
  const now = Math.floor(Date.now() / 1000);
  const next = Math.max(now, (metaHighWater.get(address) ?? 0) + 1);
  metaHighWater.set(address, next);
  return next;
}

export async function fetchAllDocMetadata(
  relays: string[],
  pubkey: string,
  viewKeys?: Map<string, string>,
): Promise<Map<string, DocMetadata>> {
  const result = new Map<string, DocMetadata>();
  if (relays.length === 0 || !pubkey) return result;

  // Through the local relay: cache replay first, then the network — so already
  // persisted tags/titles are available offline, and fresh ones keep flowing.
  let events: Event[];
  try {
    events = await fetchMany(
      [{ kinds: [KIND_DOC_METADATA], authors: [pubkey] }],
      relays,
      5000,
    );
  } catch {
    return result;
  }
  if (events.length === 0) return result;

  events.sort((a, b) => b.created_at - a.created_at);

  let signer;
  try {
    signer = await signerManager.getSigner();
    if (!signer?.nip44Decrypt || (await signer.getPublicKey()) !== pubkey) return result;
  } catch {
    return result;
  }

  const seen = new Set<string>();
  for (const event of events) {
    const dTag = event.tags.find((t: string[]) => t[0] === "d")?.[1];
    if (!dTag || seen.has(dTag)) continue;
    seen.add(dTag);

    // Seed the high-water mark even if the event is undecryptable.
    metaHighWater.set(dTag, Math.max(metaHighWater.get(dTag) ?? 0, event.created_at));

    try {
      const wrapped = event.tags.find(([name]) => name === OWNER_VIEW_KEY)?.[1];
      if (wrapped) {
        const root = parseRootAddress(dTag);
        if (
          !root || !isDocumentKind(root.kind) || root.owner !== pubkey ||
          event.kind !== KIND_DOC_METADATA || event.pubkey !== pubkey || !verifyEvent(event)
        ) continue;

        // Prefer a working local key. On a new device (or after rotation),
        // accept the owner's recovered key only if it decrypts this roster.
        let viewKey = viewKeys?.get(dTag);
        let roster = viewKey ? decodeRosterEvent(event, viewKey) : null;
        if (!roster) {
          viewKey = await signer.nip44Decrypt(pubkey, wrapped);
          if (!/^[0-9a-f]{64}$/i.test(viewKey)) continue;
          roster = decodeRosterEvent(event, viewKey);
        }
        // SharedPagesProvider uses this in-memory key to load the owner's
        // versions and persist the key locally. It never goes in roster JSON.
        if (roster && viewKey) result.set(dTag, { ...roster, viewKey });
        continue;
      }

      let decrypted: string;
      try {
        // Self-encrypted: the per-user metadata we have always written.
        decrypted = await signer.nip44Decrypt(pubkey, event.content);
      } catch {
        // v2: the owner's shareable roster is encrypted with the document
        // viewKey instead of the owner's own key. Only attempt this when we
        // know the viewKey for that address; otherwise leave the event alone
        // so legacy undecryptable events are still skipped as before.
        const viewKey = viewKeys?.get(dTag);
        if (!viewKey) throw new Error("no viewKey");
        decrypted = decryptWithViewKey(event.content, viewKey);
      }
      result.set(dTag, JSON.parse(decrypted) as DocMetadata);
    } catch {
      // skip undecryptable events
    }
  }

  return result;
}

/**
 * Structural equality for two metadata records. Used to skip re-signing (and the
 * signer prompt it triggers) when a save wouldn't change anything. `tags` is
 * order-sensitive here — the app never reorders tags without an actual edit.
 */
export function metadataEqual(a: DocMetadata | undefined, b: DocMetadata | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.title !== b.title) return false;
  if (a.viewKey !== b.viewKey) return false;
  if (a.editKey !== b.editKey) return false;
  if (a.sharedAs !== b.sharedAs) return false;
  if (a.v !== b.v) return false;
  if (a.mode !== b.mode) return false;
  if (
    !layoutEquals(
      normalizePageLayout(a.layout ?? {}),
      normalizePageLayout(b.layout ?? {}),
    )
  ) {
    return false;
  }
  const am = a.members ?? [];
  const bm = b.members ?? [];
  if (am.length !== bm.length) return false;
  for (let i = 0; i < am.length; i++) {
    if (am[i].pubkey !== bm[i].pubkey || am[i].role !== bm[i].role) return false;
  }
  const at = a.tags ?? [];
  const bt = b.tags ?? [];
  if (at.length !== bt.length) return false;
  return at.every((t, i) => t === bt[i]);
}

export async function saveDocMetadata(
  address: string,
  metadata: DocMetadata,
  relays: string[],
): Promise<void> {
  const signer = await signerManager.getSigner();
  if (!signer) throw new Error("No signer");

  const pubkey = await signer.getPublicKey();
  const encrypted = await signer.nip44Encrypt!(pubkey, JSON.stringify(metadata));

  const event: EventTemplate = {
    kind: KIND_DOC_METADATA,
    tags: [["d", address]],
    content: encrypted,
    created_at: nextCreatedAt(address),
  };

  const signed = await signer.signEvent(event);
  await publishEvent(signed, relays);
}

/**
 * Prepare the owner's signed roster for a v2 group document. The
 * content is NIP-44 encrypted with the document viewKey — not the owner's own
 * key — so every member who holds the viewKey can read it. Only the owner may
 * write it; the relay's parameterized-replaceable slot is `(34579, owner, root)`.
 */
export async function prepareRoster(
  owner: string,
  d: string,
  viewKey: string,
  roster: DocMetadata,
  kind: number = KIND_FILE,
): Promise<Event> {
  const signer = await signerManager.getSigner();
  if (!signer) throw new Error("No signer");

  const pubkey = await signer.getPublicKey();
  if (pubkey !== owner) throw new Error("Only the document owner can write the roster");
  if (!signer.nip44Encrypt) throw new Error("Sharing requires NIP-44 encryption");

  const wrapped = await signer.nip44Encrypt(owner, viewKey);
  // Some external signers return an error string instead of rejecting.
  // A NIP-44 envelope must be longer than the key and base64 encoded.
  if (!wrapped || wrapped.length <= viewKey.length || wrapped.includes(viewKey) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(wrapped)) {
    throw new Error("Failed to encrypt the owner's view key");
  }

  const dTag = rosterDTag(owner, d, kind);
  // DocMetadata can also carry private keys. Only share roster fields.
  const { v, mode, tags, title, members, layout } = roster;
  const encrypted = encryptWithViewKey(
    JSON.stringify({ v, mode, tags, title, members, layout }),
    viewKey,
  );

  const event: EventTemplate = {
    kind: KIND_DOC_METADATA,
    tags: [["d", dTag], [OWNER_VIEW_KEY, wrapped]],
    content: encrypted,
    created_at: nextCreatedAt(dTag),
  };

  return signer.signEvent(event);
}

export async function saveRoster(
  owner: string,
  d: string,
  viewKey: string,
  roster: DocMetadata,
  relays: string[],
  kind: number = KIND_FILE,
): Promise<void> {
  const signed = await prepareRoster(owner, d, viewKey, roster, kind);
  await publishEvent(signed, relays);
}

/**
 * d-tag for a shared document's dedicated layout event. Using a separate
 * addressable slot (`<root>:layout`) keeps layout independent from the roster
 * and from each user's self-encrypted metadata, so one can never overwrite the
 * other.
 */
export function layoutDTag(
  owner: string,
  d: string,
  kind: number = KIND_FILE,
): string {
  return `${rosterDTag(owner, d, kind)}:layout`;
}

/** Prepare the owner-authored, viewKey-encrypted layout for a shared document. */
export async function prepareSharedLayout(
  owner: string,
  d: string,
  viewKey: string,
  layout: PageLayout,
  kind: number = KIND_FILE,
): Promise<Event> {
  const signer = await signerManager.getSigner();
  if (!signer) throw new Error("No signer");

  const pubkey = await signer.getPublicKey();
  if (pubkey !== owner) {
    throw new Error("Only the document owner can write the shared layout");
  }

  const dTag = layoutDTag(owner, d, kind);
  const encrypted = encryptWithViewKey(
    JSON.stringify({ layout: normalizePageLayout(layout) }),
    viewKey,
  );

  const event: EventTemplate = {
    kind: KIND_DOC_METADATA,
    tags: [["d", dTag]],
    content: encrypted,
    created_at: nextCreatedAt(dTag),
  };

  return signer.signEvent(event);
}

export async function saveSharedLayout(
  owner: string,
  d: string,
  viewKey: string,
  layout: PageLayout,
  relays: string[],
  kind: number = KIND_FILE,
): Promise<void> {
  const signed = await prepareSharedLayout(owner, d, viewKey, layout, kind);
  await publishEvent(signed, relays);
}

/** Fetch a shared document's layout, if the owner has published one. */
export async function fetchSharedLayout(
  owner: string,
  d: string,
  viewKey: string,
  relays?: string[],
  kind: number = KIND_FILE,
): Promise<PageLayout | null> {
  const event = await fetchOne(
    [
      {
        kinds: [KIND_DOC_METADATA],
        authors: [owner],
        "#d": [layoutDTag(owner, d, kind)],
      },
    ],
    relays,
  );
  if (!event) return null;
  try {
    const parsed = JSON.parse(decryptWithViewKey(event.content, viewKey)) as {
      layout?: unknown;
    };
    return parsed.layout ? normalizePageLayout(parsed.layout) : null;
  } catch {
    return null;
  }
}
