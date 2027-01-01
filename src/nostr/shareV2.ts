// src/nostr/shareV2.ts
//
// v2 share mechanics for multi-writer encrypted documents
// (NIP-multi-writer-documents.md). These are the data-layer primitives the share
// UI calls; they do not decide UX. Everything is owner-signed and backward
// compatible — legacy edit-key shares are untouched and still work.
//
// A v2 document keeps its root address. The owner publishes content and a
// roster (kind 34579) encrypted with the document viewKey.
// Members then author their own versions under their own pubkeys.

import type { Event } from "nostr-tools";
import { signerManager } from "../signer";
import { publishEvent } from "./publish";
import { KIND_FILE } from "./kinds";
import { cacheLocalEvents } from "../dataLayer";
import { collabRoom, encryptWithViewKey, fetchRoster, type DocMember, type DocMode, type DocRole } from "./sharedDoc";
import {
  prepareRoster,
  prepareSharedLayout,
  saveRoster,
  type DocMetadata,
} from "./docMetadata";
import type { PageLayout } from "../lib/docLayout";

/** Encrypt and sign the owner's version without publishing or caching it. */
async function prepareOwnerContent(
  owner: string,
  d: string,
  viewKey: string,
  content: string,
  createdAt?: number,
  kind: number = KIND_FILE,
): Promise<Event> {
  const signer = await signerManager.getSigner();
  if (!signer) throw new Error("No signer");

  const pubkey = await signer.getPublicKey();
  if (pubkey !== owner) {
    throw new Error("Only the document owner can publish the root content");
  }

  const encrypted = encryptWithViewKey(content, viewKey);
  return signer.signEvent({
    kind,
    tags: [["d", d], ["a", collabRoom(viewKey)]],
    content: encrypted,
    created_at: createdAt ?? Math.floor(Date.now() / 1000),
  });
}

/** Publish just the owner's version under the shared viewKey. */
export async function publishOwnerContent(
  owner: string,
  d: string,
  viewKey: string,
  content: string,
  relays: string[],
  createdAt?: number,
  kind: number = KIND_FILE,
): Promise<Event> {
  const signed = await prepareOwnerContent(owner, d, viewKey, content, createdAt, kind);
  await publishEvent(signed, relays);
  cacheLocalEvents([signed]);
  return signed;
}

/**
 * Turn the owner's document into a v2 group document: publish the owner's
 * content under the viewKey and a roster. `members` seeds editors (restricted
 * mode); `mode` selects capability ("open") vs roster ("restricted") writes.
 */
export async function enableGroupSharing(
  owner: string,
  d: string,
  viewKey: string,
  content: string,
  relays: string[],
  members: DocMember[] = [],
  mode: DocMode = "restricted",
  createdAt?: number,
  kind: number = KIND_FILE,
  layout?: PageLayout,
): Promise<Event> {
  // The caller adopts the viewKey only after this returns. Finish every
  // signer prompt before replacing the owner's self-encrypted document.
  const contentEvent = await prepareOwnerContent(owner, d, viewKey, content, createdAt, kind);
  const rosterEvent = await prepareRoster(owner, d, viewKey, { v: 2, mode, tags: [], members }, kind);
  const layoutEvent = layout
    ? await prepareSharedLayout(owner, d, viewKey, layout, kind)
    : undefined;

  await Promise.all([
    publishEvent(contentEvent, relays),
    publishEvent(rosterEvent, relays),
  ]);
  cacheLocalEvents([contentEvent]);
  if (layoutEvent) await publishEvent(layoutEvent, relays);
  return contentEvent;
}

/**
 * Replace the roster's member list, preserving any title/tags already stored on
 * the owner's roster metadata (and the current mode unless `mode` is given).
 * Owner-only.
 */
export async function updateRosterMembers(
  owner: string,
  d: string,
  viewKey: string,
  members: DocMember[],
  relays: string[],
  mode?: DocMode,
  kind: number = KIND_FILE,
): Promise<void> {
  const current = await fetchRoster(owner, d, viewKey, relays, kind);
  const roster: DocMetadata = {
    v: 2,
    mode: mode ?? current?.mode ?? "restricted",
    tags: current?.tags ?? [],
    title: current?.title,
    members,
  };
  await saveRoster(owner, d, viewKey, roster, relays, kind);
}

/** Switch the document's write-authorization mode, preserving everything else. */
export async function setDocMode(
  owner: string,
  d: string,
  viewKey: string,
  mode: DocMode,
  relays: string[],
  kind: number = KIND_FILE,
): Promise<void> {
  const current = await fetchRoster(owner, d, viewKey, relays, kind);
  await saveRoster(owner, d, viewKey, {
    v: 2,
    mode,
    tags: current?.tags ?? [],
    title: current?.title,
    members: current?.members ?? [],
  }, relays, kind);
}

/** Insert or update a member (idempotent by pubkey). */
export function upsertMember(
  members: DocMember[],
  pubkey: string,
  role: DocRole,
): DocMember[] {
  const next = members.filter((m) => m.pubkey !== pubkey);
  next.push({ pubkey, role });
  return next;
}

/** Remove a member by pubkey. */
export function removeMember(members: DocMember[], pubkey: string): DocMember[] {
  return members.filter((m) => m.pubkey !== pubkey);
}
