// Desktop: this device's copy of a live-editing session, as one file in the app's data folder (the website uses
// y-indexeddb). Same shape as the parts of IndexeddbPersistence the session uses.

import * as Y from "yjs";
import { base64ToBytes, bytesToBase64 } from "../lib/base64";
import { readDocCopy, writeDocCopy } from "../lib/storage/docs";
import { beforeAppClose } from "../lib/platform";

const WRITE_DELAY_MS = 500;

export class DesktopPersistence {
  readonly whenSynced: Promise<void>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private readonly key: string;
  private readonly ydoc: Y.Doc;
  private readonly stopClosing: () => void;

  constructor(name: string, ydoc: Y.Doc) {
    this.key = `live:${name}`;
    this.ydoc = ydoc;
    this.whenSynced = readDocCopy<{ state: string }>(this.key).then((stored) => {
      if (this.destroyed) return;
      if (stored?.state) Y.applyUpdate(ydoc, base64ToBytes(stored.state), this);
      ydoc.on("update", this.onUpdate);
    });
    this.stopClosing = beforeAppClose(async () => this.write());
  }

  private readonly onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin === this) return;
    this.timer ??= setTimeout(() => this.write(), WRITE_DELAY_MS);
  };

  private write(): void {
    if (this.timer == null) return;
    clearTimeout(this.timer);
    this.timer = null;
    writeDocCopy(this.key, { state: bytesToBase64(Y.encodeStateAsUpdate(this.ydoc)) });
  }

  destroy(): void {
    this.write();
    this.destroyed = true;
    this.stopClosing();
    this.ydoc.off("update", this.onUpdate);
  }
}
