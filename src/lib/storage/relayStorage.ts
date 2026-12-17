// The local relay's cache in the desktop app: SQLite on the Rust side (src-tauri/src/relay.rs) in place of
// IndexedDB.
//
// The relay runs in a worker, and a worker can't call the desktop app's commands. So the worker uses
// BridgeStorage, which asks the page over a BroadcastChannel, and the page (serveRelayStorage) runs the
// command and answers. Like every StorageAdapter, BridgeStorage never throws: a failure means "nothing
// stored", and the relay's in-memory copy stays the source of truth.

import type { StorageAdapter } from "@formstr/local-relay";
import { invokeNative } from "./desktop";

export const RELAY_WORKER_DESKTOP_NAME = "relay:desktop";
/** How long the relay holds cache writes before sending them, in the desktop app. */
export const RELAY_DESKTOP_DEBOUNCE_MS = 150;
const CHANNEL = "formstr-pages:relay-storage";
const ANSWER_TIMEOUT_MS = 60_000;

type Event = Parameters<StorageAdapter["batchPut"]>[0][number];
type OutboxRecord = Parameters<StorageAdapter["putOutbox"]>[0][number];
type Operation = "loadAll" | "batchPut" | "batchDelete" | "clear" | "loadOutbox" | "putOutbox" | "deleteOutbox";

interface Request {
  kind: "request";
  id: number;
  op: Operation;
  arg?: unknown;
}

interface Answer {
  kind: "answer";
  id: number;
  ok: boolean;
  value?: unknown;
}

/** Minimal BroadcastChannel shape, so tests can pass a pair of linked fakes. */
export interface PortLike {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

export class BridgeStorage implements StorageAdapter {
  private nextId = 0;
  private readonly waiting = new Map<number, (answer: Answer | null) => void>();

  private readonly port: PortLike;

  constructor(port: PortLike = new BroadcastChannel(CHANNEL)) {
    this.port = port;
    port.onmessage = (event) => {
      const answer = event.data as Answer;
      if (answer?.kind !== "answer") return;
      this.waiting.get(answer.id)?.(answer);
    };
  }

  private call<T>(op: Operation, arg: unknown, fallback: T): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve) => {
      const timer = setTimeout(() => finish(null), ANSWER_TIMEOUT_MS);
      const finish = (answer: Answer | null) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(answer?.ok ? ((answer.value as T) ?? fallback) : fallback);
      };
      this.waiting.set(id, finish);
      try {
        this.port.postMessage({ kind: "request", id, op, arg } satisfies Request);
      } catch {
        finish(null);
      }
    });
  }

  loadAll(): Promise<Event[]> {
    return this.call("loadAll", undefined, []);
  }
  batchPut(events: Event[]): Promise<void> {
    return events.length ? this.call("batchPut", events, undefined) : Promise.resolve();
  }
  batchDelete(ids: string[]): Promise<void> {
    return ids.length ? this.call("batchDelete", ids, undefined) : Promise.resolve();
  }
  clear(): Promise<void> {
    return this.call("clear", undefined, undefined);
  }
  loadOutbox(): Promise<OutboxRecord[]> {
    return this.call("loadOutbox", undefined, []);
  }
  putOutbox(records: OutboxRecord[]): Promise<void> {
    return records.length ? this.call("putOutbox", records, undefined) : Promise.resolve();
  }
  deleteOutbox(eventIds: string[]): Promise<void> {
    return eventIds.length ? this.call("deleteOutbox", eventIds, undefined) : Promise.resolve();
  }
}

/** What each operation does on the page side: the desktop app's commands, or a test double. */
export type RelayBackend = { [K in Operation]: (arg: never) => Promise<unknown> };

export const nativeRelayBackend: RelayBackend = {
  loadAll: async () => JSON.parse(await invokeNative<string>("relay_load_all")),
  loadOutbox: async () => JSON.parse(await invokeNative<string>("relay_load_outbox")),
  batchPut: (events: Event[]) => invokeNative("relay_put_events", { events }),
  batchDelete: (ids: string[]) => invokeNative("relay_delete_events", { ids }),
  putOutbox: (records: OutboxRecord[]) => invokeNative("relay_put_outbox", { records }),
  deleteOutbox: (ids: string[]) => invokeNative("relay_delete_outbox", { ids }),
  clear: () => invokeNative("relay_clear"),
};

/** Page side: the requests still being written, so closing the window can wait for them. */
let serving: Promise<void> = Promise.resolve();

const FLUSH_CHANNEL = "formstr-pages:relay-flush";

/**
 * Resolves once every relay cache write is on disk: first the worker is asked to send what it is still
 * holding back (its writes wait a moment to be batched) and answers when the page has stored them, then the
 * page's own queue is awaited. Gives up waiting for the worker after `timeoutMs` (a stuck worker must not keep
 * the window open), and still waits for the page's queue.
 */
export async function flushRelayStorage(timeoutMs = 3000, port: PortLike = new BroadcastChannel(FLUSH_CHANNEL)): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, timeoutMs);
    function done() {
      clearTimeout(timer);
      port.onmessage = null;
      (port as Partial<BroadcastChannel>).close?.();
      resolve();
    }
    port.onmessage = (event) => {
      if ((event.data as { kind?: string })?.kind === "flushed") done();
    };
    try {
      port.postMessage({ kind: "flush" });
    } catch {
      done();
    }
  });
  await serving;
}

/**
 * Worker side: on the page's request (the window is closing), runs `flush` (which stops the relay and writes
 * everything it holds back) and answers once it has finished.
 */
export function answerRelayFlush(flush: () => Promise<void>, port: PortLike = new BroadcastChannel(FLUSH_CHANNEL)): void {
  port.onmessage = (event) => {
    if ((event.data as { kind?: string })?.kind !== "flush") return;
    void flush()
      .catch((error) => console.error("Relay cache: flush failed", error))
      .finally(() => port.postMessage({ kind: "flushed" }));
  };
}

/** Page side: answers BridgeStorage. Start it before the relay worker, so its first load is answered. */
export function serveRelayStorage(port: PortLike = new BroadcastChannel(CHANNEL), backend: RelayBackend = nativeRelayBackend): void {
  // One request at a time, in order: a put must not overtake an earlier delete of the same event.
  let queue: Promise<void> = Promise.resolve();
  port.onmessage = (event) => {
    const request = event.data as Request;
    if (request?.kind !== "request") return;
    queue = queue.then(async () => {
      let answer: Answer;
      try {
        const value = await (backend[request.op] as (arg: unknown) => Promise<unknown>)(request.arg);
        answer = { kind: "answer", id: request.id, ok: true, value };
      } catch (error) {
        console.error(`Relay cache: ${request.op} failed`, error);
        answer = { kind: "answer", id: request.id, ok: false };
      }
      port.postMessage(answer);
    });
    serving = queue;
  };
}
