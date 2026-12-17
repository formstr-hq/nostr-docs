/**
 * Session-scoped store for the single in-progress draft (the `/new` scratch
 * page). A draft has no document address until it is saved, so it cannot live
 * in the per-document local store.
 *
 * Why this exists: logging in (or out) remounts the account-scoped subtree
 * (`AuthedApp`'s key), which tears down the editor. Without this stash a draft
 * typed while logged out vanished the moment you signed in. Backed by
 * `sessionStorage` so it also survives a reload within the tab, and is cleared
 * once the draft is saved or emptied. The desktop app keeps it in a file of its
 * own instead (read once at start-up by `preloadDraft`), so it also survives
 * closing the app.
 *
 * New drafts store the rich document envelope (ProseMirror JSON). Legacy drafts
 * stored `markdown`; those are still accepted and restored through the
 * Markdown adapter.
 */
import {
  DEFAULT_PAGE_LAYOUT,
  normalizePageLayout,
  type PageLayout,
} from "./docLayout";
import { isDesktopApp } from "./storage/desktop";
import { readDocCopy, removeDocCopy, writeDocCopy } from "./storage/docs";

export type DraftContentFormat = "prosemirror-json" | "markdown";

const KEY = "formstr:unsaved-draft";

export interface StoredDraft {
  /** Serialized canonical document (rich envelope) or legacy Markdown. */
  content: string;
  format: DraftContentFormat;
  /** Mirrors the draft's "device only" toggle so it is preserved too. */
  localOnly: boolean;
  /** Page setup for the draft. Older drafts fall back to the default. */
  layout: PageLayout;
}

/** Desktop: the draft as JSON text, held in memory so reads stay synchronous. */
let desktopDraft: string | null = null;

/** Desktop: reads the draft kept on disk. Runs before the app renders; a no-op on the website. */
export async function preloadDraft(): Promise<void> {
  if (!isDesktopApp()) return;
  const stored = await readDocCopy<StoredDraft>(KEY);
  desktopDraft = stored ? JSON.stringify(stored) : null;
}

export function saveDraft(draft: StoredDraft): void {
  if (isDesktopApp()) {
    desktopDraft = JSON.stringify(draft);
    writeDocCopy(KEY, draft);
    return;
  }
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // Storage unavailable / quota exceeded — the draft just won't survive a
    // remount. Never fatal.
  }
}

export function loadDraft(): StoredDraft | null {
  try {
    const raw = isDesktopApp() ? desktopDraft : sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as
      | (Partial<StoredDraft> & { markdown?: string })
      | null;
    if (!parsed) return null;

    const layout = parsed.layout
      ? normalizePageLayout(parsed.layout)
      : DEFAULT_PAGE_LAYOUT;

    // New shape.
    if (typeof parsed.content === "string") {
      return {
        content: parsed.content,
        format: parsed.format === "markdown" ? "markdown" : "prosemirror-json",
        localOnly: !!parsed.localOnly,
        layout,
      };
    }

    // Legacy shape: { markdown, localOnly }.
    if (typeof parsed.markdown === "string") {
      return {
        content: parsed.markdown,
        format: "markdown",
        localOnly: !!parsed.localOnly,
        layout,
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function clearDraft(): void {
  if (isDesktopApp()) {
    if (desktopDraft != null) removeDocCopy(KEY);
    desktopDraft = null;
    return;
  }
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}
