import { test, expect, type Page } from "@playwright/test";
import {
  LOCAL_BLOSSOM,
  blossomRequests,
  editorSurface,
  loginAsGuest,
  pubkeyFromDocUrl,
  queryLocalRelay,
  save,
  saveEdit,
  unlockAfterReload,
  uploadsSince,
} from "./helpers";

/**
 * Blossom blobs a page stores are deleted once nothing uses them, and a
 * rate-limited server is waited for. The test server stores blobs by sha256
 * and lets only the uploading key delete, like a real Blossom server; the app
 * runs with a 3 s grace period before deleting (2 minutes in production).
 */

type Stats = { count: number; hashes: string[] };
const stats = (): Promise<Stats> => fetch(`${LOCAL_BLOSSOM}/stats`).then((r) => r.json());
const control = (body: Record<string, number>) =>
  fetch(`${LOCAL_BLOSSOM}/control`, { method: "POST", body: JSON.stringify(body) });

// ~264 KB: one Blossom blob.
const BIG_BODY = "Large body paragraph. ".repeat(12000);

/** ~1.6 MB of varied text, so content-defined chunking finds several parts. */
function variedBody(): string {
  const words =
    "the page editor relay blossom chunk segment server upload profile nostr event signer manifest content draft".split(
      " ",
    );
  let seed = 11;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  const out: string[] = [];
  let size = 0;
  while (size < 1_650_000) {
    const word = words[next() % words.length];
    out.push(word);
    size += word.length + 1;
  }
  return out.join(" ");
}

async function openVisualEditor(page: Page) {
  // A 1.6 MB page's preview can keep the page busy for a while after a save.
  await page.getByRole("button", { name: "More actions" }).click({ timeout: 60_000 });
  await page.getByRole("menuitem", { name: "Visual editor" }).click();
  await expect(editorSurface(page)).toHaveAttribute("contenteditable", "true");
}

async function editAtEnd(page: Page, text: string) {
  await editorSurface(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
}

test.beforeEach(async () => {
  await fetch(`${LOCAL_BLOSSOM}/clear`, { method: "POST" });
});

test("a part a new version no longer uses is deleted once that version is published", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const marker = `REPLACED-MARKER-${Date.now()}`;
  await loginAsGuest(page);
  await editorSurface(page).click();
  await page.keyboard.insertText(`${marker} ${BIG_BODY}`);
  await save(page);
  const [first] = (await stats()).hashes;
  expect(first).toBeTruthy();

  await openVisualEditor(page);
  await editAtEnd(page, " EDITED");
  await saveEdit(page);

  // The edited body is a new blob; the old one is deleted after the grace
  // period, and only it.
  await expect.poll(async () => (await stats()).hashes, { timeout: 30_000 }).not.toContain(first);
  expect((await stats()).count).toBe(1);

  await page.reload();
  await unlockAfterReload(page);
  await expect(page.getByText("EDITED", { exact: false }).last()).toBeVisible({ timeout: 30_000 });
});

test("a part that is gone from the server is uploaded again instead of reused", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const marker = `REUSE-MARKER-${Date.now()}`;
  await loginAsGuest(page);
  await editorSurface(page).click();
  await page.keyboard.insertText(`${marker} ${variedBody()}`);
  await save(page);
  const parts = (await stats()).hashes;
  expect(parts.length).toBeGreaterThanOrEqual(2);

  // Another device of this author deleted a part this device still lists
  // (simulated by removing it on the server).
  const gone = parts[0];
  await fetch(`${LOCAL_BLOSSOM}/drop/${gone}`, { method: "POST" });

  await openVisualEditor(page);
  await editAtEnd(page, " TAIL-EDIT");
  const since = Date.now();
  await saveEdit(page);
  // The edited last part, plus the missing one again; the others are reused.
  expect(await uploadsSince(since)).toBe(2);

  // The saved version is complete: it loads on a fresh open.
  await page.reload();
  await unlockAfterReload(page);
  await expect(page.getByText("TAIL-EDIT", { exact: false }).last()).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole("alert").filter({ hasText: "couldn't be loaded" })).toHaveCount(0);
});

test("deleting a page deletes the parts it stored", async ({ page }) => {
  test.setTimeout(120_000);
  const marker = `DELETE-MARKER-${Date.now()}`;
  await loginAsGuest(page);
  await editorSurface(page).click();
  await page.keyboard.insertText(`${marker} ${BIG_BODY}`);
  await save(page);
  expect((await stats()).count).toBe(1);

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).not.toHaveURL(/\/doc\//);

  // The relays were asked to delete the page, so its parts go too.
  await expect.poll(async () => (await stats()).count, { timeout: 30_000 }).toBe(0);
});

test("a rate-limited server is waited for, as long as it asks", async ({ page }) => {
  test.setTimeout(120_000);
  const marker = `RATE-MARKER-${Date.now()}`;
  await loginAsGuest(page);
  await editorSurface(page).click();
  await page.keyboard.insertText(`${marker} ${BIG_BODY}`);

  // Uploading: the first two requests are refused with Retry-After: 1.
  await control({ rateLimit: 2, retryAfterSeconds: 1 });
  const saveStarted = Date.now();
  await save(page);
  const author = pubkeyFromDocUrl(page.url());
  expect((await queryLocalRelay({ kinds: [33458], authors: [author] })).length).toBe(1);
  const uploads = (await blossomRequests()).filter((r) => r.method === "PUT" && r.at >= saveStarted);
  expect(uploads.map((r) => r.status)).toEqual([429, 429, 200]);
  // It waited the second the server asked for, each time.
  expect(uploads[2].at - uploads[0].at).toBeGreaterThanOrEqual(1_900);

  // Downloading: the page still opens.
  await control({ rateLimit: 2, retryAfterSeconds: 1 });
  const openStarted = Date.now();
  await page.reload();
  await unlockAfterReload(page);
  await expect(page.getByText(marker, { exact: false }).last()).toBeVisible({ timeout: 30_000 });
  const gets = (await blossomRequests()).filter((r) => r.method === "GET" && r.at >= openStarted);
  expect(gets.filter((r) => r.status === 429).length).toBe(2);
  expect(gets.at(-1)?.status).toBe(200);
  await expect(page.getByRole("alert").filter({ hasText: "couldn't be loaded" })).toHaveCount(0);
});
