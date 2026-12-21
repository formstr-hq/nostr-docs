// The user's Blossom servers, on their Nostr profile:
//  - kind 10063 (BUD-03): the server list, shared with Formstr Sheets and Drive
//    and other Blossom apps.
//  - kind 30078 (NIP-78) d="formstr-pages:upload-prefs": which server Pages
//    uploads to. Not secret, so stored as a plain tag (like Sheets' prefs).

import type { Event } from "nostr-tools";
import { fetchOne } from "../dataLayer";
import { signerManager } from "../signer";
import { publishEvent } from "./publish";
import { mergeServers, sanitizeServers } from "../blossom/servers";

export const KIND_BLOSSOM_SERVERS = 10063;
export const KIND_APP_DATA = 30078;
export const UPLOAD_PREFS_D = "formstr-pages:upload-prefs";

const FETCH_TIMEOUT_MS = 5000;

export async function fetchServerList(pubkey: string, relays: string[]): Promise<string[]> {
  const event = (await fetchOne(
    [{ kinds: [KIND_BLOSSOM_SERVERS], authors: [pubkey] }],
    relays,
    FETCH_TIMEOUT_MS,
  )) as Event | null;
  if (!event) return [];
  return sanitizeServers(event.tags.filter((t) => t[0] === "server" && t[1]).map((t) => t[1]));
}

export interface UploadPrefs {
  server: string;
  at: number;
}

export async function fetchUploadPrefs(pubkey: string, relays: string[]): Promise<UploadPrefs | null> {
  const event = (await fetchOne(
    [{ kinds: [KIND_APP_DATA], authors: [pubkey], "#d": [UPLOAD_PREFS_D] }],
    relays,
    FETCH_TIMEOUT_MS,
  )) as Event | null;
  if (!event) return null;
  const raw = event.tags.find((t) => t[0] === "server")?.[1];
  const [server] = sanitizeServers(raw ? [raw] : []);
  return server ? { server, at: event.created_at } : null;
}

async function signAndPublish(
  template: { kind: number; tags: string[][]; content: string; created_at: number },
  relays: string[],
): Promise<Event> {
  const signer = await signerManager.getSigner();
  if (!signer) throw new Error("Sign in first.");
  const event = (await signer.signEvent(template)) as Event;
  await publishEvent(event, relays);
  return event;
}

/** Publish the chosen upload server to the account. */
export async function publishUploadPrefs(server: string, relays: string[]): Promise<UploadPrefs> {
  const at = Math.floor(Date.now() / 1000);
  await signAndPublish(
    { kind: KIND_APP_DATA, created_at: at, content: "", tags: [["d", UPLOAD_PREFS_D], ["server", server]] },
    relays,
  );
  return { server, at };
}

/**
 * Publish the server list: re-read the current one first, so servers added in
 * another app since are kept, then apply this edit.
 */
export async function publishServerList(
  pubkey: string,
  relays: string[],
  added: string[],
  removed: string[],
): Promise<string[]> {
  const current = await fetchServerList(pubkey, relays).catch(() => [] as string[]);
  const next = mergeServers(current, added, removed);
  const unchanged = next.length === current.length && next.every((url, i) => url === current[i]);
  if (unchanged) return next;
  await signAndPublish(
    {
      kind: KIND_BLOSSOM_SERVERS,
      created_at: Math.floor(Date.now() / 1000),
      content: "",
      tags: next.map((url) => ["server", url]),
    },
    relays,
  );
  return next;
}
