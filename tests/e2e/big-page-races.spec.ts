import { test, expect, type Browser, type Page } from "@playwright/test";
import {
  LOCAL_BLOSSOM,
  editorSurface,
  loginAsGuest,
  pubkeyFromDocUrl,
  queryLocalRelay,
  save,
  unlockAfterReload,
} from "./helpers";

/**
 * Races and failures around pages whose body lives on Blossom: a body that
 * can't be downloaded, a remote update arriving while the user types, and
 * typing while a save is uploading. Each one used to lose the user's work.
 */

type Control = { getDelayMs?: number; getStatus?: number; uploadDelayMs?: number };
const blossom = (path: string, body?: unknown) =>
  fetch(`${LOCAL_BLOSSOM}${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).then((response) => response.json());
const setBlossom = (control: Control) => blossom("/control", control);
const blossomLog = (): Promise<{ method: string; path: string; at: number }[]> =>
  blossom("/log");

// ~264 KB: over the relay limit, so the body is one Blossom blob.
const BIG_BODY = "Large body paragraph. ".repeat(12000);

async function createBigPage(page: Page, marker: string) {
  await loginAsGuest(page);
  await editorSurface(page).click();
  await page.keyboard.insertText(`${marker} ${BIG_BODY}`);
  await save(page);
  const author = pubkeyFromDocUrl(page.url());
  const events = await queryLocalRelay({ kinds: [33458], authors: [author] });
  expect(events.at(-1)?.content.length ?? Infinity).toBeLessThan(20_000);
  return author;
}

async function openVisualEditor(page: Page) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Visual editor" }).click();
  await expect(editorSurface(page)).toHaveAttribute("contenteditable", "true");
}

async function latestContent(author: string) {
  const events = await queryLocalRelay({ kinds: [33458], authors: [author] });
  return events.sort((a, b) => a.created_at - b.created_at).at(-1);
}

test.beforeEach(async () => {
  await fetch(`${LOCAL_BLOSSOM}/clear`, { method: "POST" });
});

test("T3: a body that can't be downloaded is never saved over", async ({ page }) => {
  test.setTimeout(120_000);
  const marker = `T3-MARKER-${Date.now()}`;
  const author = await createBigPage(page, marker);
  const before = await latestContent(author);

  await setBlossom({ getStatus: 503 });
  // The fallback must only ask servers this user chose, never the offered
  // ones they didn't pick.
  const unchosen: string[] = [];
  await page.route(/nostr\.download|blossom\.formstr\.app/, (route) => {
    unchosen.push(route.request().url());
    return route.abort();
  });
  await page.reload();
  await unlockAfterReload(page);

  // The page says it couldn't load, and offers to retry.
  const alert = page.getByRole("alert").filter({ hasText: "couldn't be loaded" });
  await expect(alert).toBeVisible({ timeout: 30_000 });

  // The empty editor can't be edited or saved over the page.
  await expect(alert).toContainText("storage server didn't send it");
  await expect(alert).not.toContainText("503");
  const saveButton = page.getByRole("button", { name: "Save", exact: true });
  await expect(saveButton).toBeDisabled();
  await saveButton.hover({ force: true });
  await expect(page.getByRole("tooltip")).toContainText("couldn't be loaded");
  // Even in the visual editor, the empty placeholder can't be typed into.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Visual editor" }).click();
  await expect(page.locator('.tiptap[contenteditable="true"]')).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(2000);
  expect((await latestContent(author))?.id).toBe(before?.id);
  expect(unchosen).toEqual([]);

  // Once the server is back, Retry loads the page.
  await setBlossom({ getStatus: 0 });
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText(marker, { exact: false }).last()).toBeVisible({ timeout: 30_000 });
  await expect(alert).toBeHidden();
});

/**
 * Device B saves an edit while A's download of it is slow, and A types during
 * that download. Returns B's context (to close) and the page's author.
 */
async function remoteSaveWhileTyping(page: Page, browser: Browser, marker: string) {
  const author = await createBigPage(page, marker);
  const docUrl = page.url();

  // Device B: the same account in a second browser.
  const state = await page.context().storageState({ indexedDB: true });
  const contextB = await browser.newContext({ storageState: state });
  const pageB = await contextB.newPage();
  await pageB.goto(docUrl);
  await unlockAfterReload(pageB);
  await expect(pageB.getByText(marker, { exact: false }).last()).toBeVisible({ timeout: 30_000 });

  await openVisualEditor(page);
  await openVisualEditor(pageB);

  // B saves an edit; A's download of it is slow.
  await setBlossom({ getDelayMs: 5000 });
  const logStart = Date.now();
  await editorSurface(pageB).click();
  await pageB.keyboard.press("Control+End");
  await pageB.keyboard.type(" B-EDIT");
  await pageB.getByRole("button", { name: "Save", exact: true }).click();
  await expect(pageB.getByText("Saved", { exact: true })).toBeVisible({ timeout: 30_000 });
  const bVersion = await latestContent(author);

  // A types while it downloads B's version.
  await expect
    .poll(async () => (await blossomLog()).some((r) => r.method === "GET" && r.at > logStart), {
      timeout: 30_000,
    })
    .toBe(true);
  await editorSurface(page).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("A-TYPED ");
  return { contextB, author, bVersion };
}

const remoteNotice = (page: Page) =>
  page.getByRole("alert").filter({ hasText: "saved on another device" });

test("T1: a remote update arriving while typing doesn't wipe the typing, and the user chooses", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const { contextB } = await remoteSaveWhileTyping(page, browser, `T1-MARKER-${Date.now()}`);

  // Long after the download finished, A's typing is still there and unsaved,
  // and A is told another device saved.
  await expect(remoteNotice(page)).toBeVisible({ timeout: 30_000 });
  await expect(editorSurface(page).getByText("A-TYPED", { exact: false })).toBeVisible();
  await expect(page.getByText("Unsaved changes", { exact: false })).toBeVisible();

  // Choosing the other device's version shows it, and nothing is left unsaved.
  await setBlossom({ getDelayMs: 0 });
  await remoteNotice(page).getByRole("button", { name: "Discard mine, load theirs" }).click();
  await expect(editorSurface(page).getByText("B-EDIT", { exact: false })).toBeVisible({
    timeout: 30_000,
  });
  await expect(editorSurface(page).getByText("A-TYPED", { exact: false })).toHaveCount(0);
  await expect(page.getByText("Unsaved changes", { exact: false })).toBeHidden();
  await expect(remoteNotice(page)).toBeHidden();
  await contextB.close();
});

test("T1b: autosave doesn't replace the other device's save until the user keeps theirs", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const { contextB, author, bVersion } = await remoteSaveWhileTyping(
    page,
    browser,
    `T1B-MARKER-${Date.now()}`,
  );
  await expect(remoteNotice(page)).toBeVisible({ timeout: 30_000 });

  // Past the 30 s autosave delay, B's version is still the latest.
  await page.waitForTimeout(36_000);
  expect((await latestContent(author))?.id).toBe(bVersion?.id);

  // Keeping this device's version and saving replaces it, on purpose.
  await setBlossom({ getDelayMs: 0 });
  await remoteNotice(page).getByRole("button", { name: "Keep mine" }).click();
  await expect(remoteNotice(page)).toBeHidden();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Unsaved changes", { exact: false })).toBeHidden({
    timeout: 30_000,
  });
  await expect
    .poll(async () => (await latestContent(author))?.id, { timeout: 30_000 })
    .not.toBe(bVersion?.id);
  await contextB.close();
});

test("a big page shows that it is loading, and why Save waits", async ({ page }) => {
  test.setTimeout(120_000);
  const marker = `LOADING-MARKER-${Date.now()}`;
  await createBigPage(page, marker);

  await setBlossom({ getDelayMs: 4000 });
  await page.reload();
  await unlockAfterReload(page);
  const loading = page.getByRole("status").filter({ hasText: "Loading this page" });
  await expect(loading).toBeVisible({ timeout: 30_000 });
  const saveButton = page.getByRole("button", { name: "Save", exact: true });
  await expect(saveButton).toBeDisabled();
  await saveButton.hover({ force: true });
  await expect(page.getByRole("tooltip")).toHaveText("Wait for the page to finish loading");

  await expect(page.getByText(marker, { exact: false }).last()).toBeVisible({ timeout: 30_000 });
  await expect(loading).toBeHidden();
  await expect(saveButton).toBeEnabled();
});

test("T2: typing during a save's upload stays unsaved and is kept", async ({ page }) => {
  test.setTimeout(180_000);
  const marker = `T2-MARKER-${Date.now()}`;
  const author = await createBigPage(page, marker);
  await openVisualEditor(page);

  await setBlossom({ uploadDelayMs: 4000 });
  await editorSurface(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" FIRST");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: /Saving/ })).toBeVisible();
  await editorSurface(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" DURING-UPLOAD");
  await expect(page.getByRole("button", { name: /Saving/ })).toBeVisible();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 30_000 });

  // What was typed during the upload is still marked unsaved...
  await expect(page.getByText("Unsaved changes", { exact: false })).toBeVisible();
  // ...and the next save stores it.
  await setBlossom({ uploadDelayMs: 0 });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Unsaved changes", { exact: false })).toBeHidden({
    timeout: 30_000,
  });
  const latest = await latestContent(author);
  await page.reload();
  await unlockAfterReload(page);
  await expect(page.getByText("DURING-UPLOAD", { exact: false }).last()).toBeVisible({
    timeout: 30_000,
  });
  expect(latest).toBeTruthy();
});

/** ~1.6 MB of varied text (repeating text would defeat content-defined cuts). */
function variedBody(): string {
  const words =
    "the page editor relay blossom chunk segment server upload profile nostr event signer manifest content draft".split(
      " ",
    );
  let seed = 7;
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

test("an edit near the start uploads one or two parts, and other devices download only those", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const marker = `CDC-MARKER-${Date.now()}`;
  await loginAsGuest(page);
  await editorSurface(page).click();
  await page.keyboard.insertText(`${marker} ${variedBody()}`);
  await save(page);
  const first = await fetch(`${LOCAL_BLOSSOM}/stats`).then((r) => r.json());
  expect(first.count).toBeGreaterThanOrEqual(2);

  // Device B opens the page (and so holds every part).
  const state = await page.context().storageState({ indexedDB: true });
  const contextB = await browser.newContext({ storageState: state });
  const pageB = await contextB.newPage();
  await pageB.goto(page.url());
  await unlockAfterReload(pageB);
  await expect(pageB.getByText(marker, { exact: false }).last()).toBeVisible({ timeout: 60_000 });

  // Device A edits near the very start and saves.
  await openVisualEditor(page);
  await editorSurface(page).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("EARLY-EDIT ");
  const since = Date.now();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 60_000 });
  const second = await fetch(`${LOCAL_BLOSSOM}/stats`).then((r) => r.json());
  const uploaded = second.count - first.count;
  expect(uploaded).toBeGreaterThanOrEqual(1);
  expect(uploaded).toBeLessThanOrEqual(2);

  // B shows the edit after downloading only the new parts.
  await expect(pageB.getByText("EARLY-EDIT", { exact: false }).last()).toBeVisible({
    timeout: 60_000,
  });
  const gets = (await blossomLog()).filter((r) => r.method === "GET" && r.at >= since);
  expect(gets.length).toBeLessThanOrEqual(uploaded);
  await contextB.close();
});
