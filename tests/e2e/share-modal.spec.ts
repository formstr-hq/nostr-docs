import { test, expect, type Page } from "@playwright/test";
import { generateSecretKey, getPublicKey, nip44, verifyEvent, type EventTemplate } from "nostr-tools";
import { encrypt as encryptSecretKey } from "nostr-tools/nip49";
import { hexToBytes } from "nostr-tools/utils";
import { decodeNKeys } from "../../src/utils/nkeys";
import {
  TEST_PASSPHRASE,
  closeShareDialog,
  loginAsGuest,
  pubkeyFromDocUrl,
  queryLocalRelay,
  typeIntoEditor,
  save,
  unlockAfterReload,
} from "./helpers";

/**
 * Share dialog UX. These lock in the fixes for the flow that used to be broken:
 * the dialog closing itself the moment a link was generated (the page remounted
 * on the URL hash change), view-only links that opened to "Document not found"
 * (a same-second replaceable event got dropped by relays), and sharing an
 * unsaved draft erroring with "No document selected".
 */

const shareDialog = (page: Page) =>
  page.getByRole("dialog").filter({ hasText: "Share Page" });

/** Open the Share dialog from the editor toolbar and return its locator. */
async function openShare(page: Page) {
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = shareDialog(page);
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  return dialog;
}

/** The read-only link field inside the dialog. */
const linkField = (dialog: ReturnType<typeof shareDialog>) =>
  dialog.locator("input[readonly]").first();

/** Sign in, write a page and save it. Returns the page's heading text. */
async function createPage(page: Page): Promise<string> {
  const title = `share-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await loginAsGuest(page);
  await typeIntoEditor(page, `# ${title}\n\nsome body text`);
  await save(page);
  return title;
}

for (const target of ["document", "owner key", "roster", "layout"] as const) {
  const operation = target === "owner key" ? "owner key encryption" : `${target} signature`;
  test(`editable sharing preserves the original page on rejected ${operation}`, async ({ page }) => {
    const title = await createPage(page);
    const url = page.url();
    const owner = pubkeyFromDocUrl(url);
    const filter = { authors: [owner], kinds: [33457, 33458, 34579] };
    const relayIds = async () => (await queryLocalRelay(filter)).map((e) => e.id).sort();
    const original = await relayIds();
    expect(original).not.toHaveLength(0);
    const dialog = await openShare(page);
    await dialog.getByRole("switch", { name: "Can edit" }).click();

    // Reject just one step, letting the real signer complete the earlier ones.
    await page.evaluate(async (target) => {
      const { signerManager } = await import("/src/signer/index.ts");
      const signer = await signerManager.getSigner();
      if (target === "owner key") {
        signer.nip44Encrypt = async () => { throw new Error("Rejected owner key encryption"); };
        return;
      }
      const sign = signer.signEvent;
      signer.signEvent = async (event: EventTemplate) => {
        const d = event.tags.find(([key]) => key === "d")?.[1];
        const isTarget = target === "document"
          ? event.kind === 33457 || event.kind === 33458
          : event.kind === 34579 && d?.endsWith(":layout") === (target === "layout");
        if (isTarget) throw new Error(`Rejected ${target} signature`);
        return sign(event);
      };
    }, target);

    await dialog.getByRole("button", { name: "Generate Link" }).click();
    await expect(dialog.getByText(`Rejected ${operation}`)).toBeVisible();
    await expect(page).toHaveURL(url);
    await expect(linkField(dialog)).toHaveCount(0);
    expect(await relayIds()).toEqual(original);
    const cached = await page.evaluate(async (filter) => {
      const { fetchCachedMany } = await import("/src/dataLayer/index.ts");
      return fetchCachedMany([filter]);
    }, filter);
    expect(cached.map((e) => e.id).sort()).toEqual(original);

    await page.reload();
    await unlockAfterReload(page);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("some body text", { exact: true })).toBeVisible();
    expect(await relayIds()).toEqual(original);
  });
}

test("editable sharing publishes signed content, roster and shared layout", async ({ page }) => {
  const title = await createPage(page);
  const owner = pubkeyFromDocUrl(page.url());
  const [original] = await queryLocalRelay({ authors: [owner], kinds: [33458] });
  const d = original.tags.find(([key]) => key === "d")![1];
  const root = `33458:${owner}:${d}`;
  const dialog = await openShare(page);
  await dialog.getByRole("switch", { name: "Can edit" }).click();
  await dialog.getByRole("switch", { name: "Anyone with the link can edit" }).uncheck();
  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/);

  const { viewKey } = decodeNKeys(new URL(page.url()).hash.slice(1));
  const bytes = hexToBytes(viewKey);
  const room = getPublicKey(bytes);
  const key = nip44.getConversationKey(bytes, room);
  const [content] = await queryLocalRelay({ authors: [owner], kinds: [33458], "#d": [d] });
  const [roster] = await queryLocalRelay({ authors: [owner], kinds: [34579], "#d": [root] });
  const [layout] = await queryLocalRelay({ authors: [owner], kinds: [34579], "#d": [`${root}:layout`] });
  for (const event of [content, roster, layout]) expect(verifyEvent(event)).toBe(true);
  expect(content.created_at).toBeGreaterThan(original.created_at);
  expect(content.tags).toEqual([["d", d], ["a", room]]);
  expect(nip44.decrypt(content.content, key)).toContain(title);
  expect(roster.tags).toEqual([["d", root], ["owner_view_key", expect.any(String)]]);
  expect(JSON.stringify(roster.tags)).not.toContain(viewKey);
  const recovered = await page.evaluate(async ({ owner, wrapped }) => {
    const { signerManager } = await import("/src/signer/index.ts");
    return (await signerManager.getSigner()).nip44Decrypt?.(owner, wrapped);
  }, { owner, wrapped: roster.tags[1][1] });
  expect(recovered).toBe(viewKey);
  expect(JSON.parse(nip44.decrypt(roster.content, key))).toEqual({
    v: 2, mode: "restricted", tags: [], members: [],
  });
  expect(JSON.parse(nip44.decrypt(layout.content, key))).toHaveProperty("layout");
  expect(layout.tags).toEqual([["d", `${root}:layout`]]);
});

test("owner discovers an editable page on a fresh device without a share link", async ({ page, browser }) => {
  const secret = generateSecretKey();
  const owner = getPublicKey(secret);
  const recoveryKey = encryptSecretKey(secret, TEST_PASSPHRASE);
  const title = `recover-${Date.now()}`;
  async function signIn(device: Page) {
    await device.goto("/new");
    await device.getByRole("button", { name: "Login", exact: true }).click();
    await device.getByText("Existing Key", { exact: true }).click();
    await device.getByLabel("ncryptsec1…").fill(recoveryKey);
    await device.getByLabel("Passphrase", { exact: true }).fill(TEST_PASSPHRASE);
    await device.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(device.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  }

  await signIn(page);
  await typeIntoEditor(page, `# ${title}\n\nRecovered body`);
  await save(page);
  const dialog = await openShare(page);
  await dialog.getByRole("switch", { name: "Can edit" }).click();
  await dialog.getByRole("switch", { name: "Anyone with the link can edit" }).uncheck();
  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/);
  const { viewKey } = decodeNKeys(new URL(page.url()).hash.slice(1));
  const editor = getPublicKey(generateSecretKey());
  await dialog.getByLabel("npub1… or hex pubkey").fill(editor);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog.getByRole("button", { name: `Remove editor ${editor.slice(0, 8)}` })).toBeVisible();
  await closeShareDialog(page);
  const tag = page.getByPlaceholder(/add tag/i).first();
  await tag.fill("recoverable");
  await tag.press("Enter");
  await expect(page.getByText("recoverable", { exact: true }).first()).toBeVisible();

  const metadata = await queryLocalRelay({ kinds: [34579], authors: [owner] });
  expect(metadata).toHaveLength(2);
  const roster = metadata.find(e => e.tags.some(([t]) => t === "owner_view_key"))!;
  const wrapped = roster.tags.find(([t]) => t === "owner_view_key")![1];
  expect(nip44.decrypt(wrapped, nip44.getConversationKey(secret, owner))).toBe(viewKey);
  const bytes = hexToBytes(viewKey);
  expect(JSON.parse(nip44.decrypt(roster.content, nip44.getConversationKey(bytes, getPublicKey(bytes))))).toEqual({
    v: 2, mode: "restricted", tags: ["recoverable"], members: [{ pubkey: editor, role: "editor" }],
  });

  // The second profile gets only the owner's login, with no URL or storage copied.
  const context = await browser.newContext();
  const fresh = await context.newPage();
  await signIn(fresh);
  await fresh.getByRole("button", { name: "All pages" }).click();
  await fresh.getByText(title, { exact: true }).first().click();
  await expect(fresh.getByText("Recovered body", { exact: true })).toBeVisible();
  await expect(fresh.getByText("recoverable", { exact: true }).first()).toBeVisible();
  await context.close();
});

test("generating a link keeps the dialog open and shows the link", async ({
  page,
}) => {
  await createPage(page);
  const dialog = await openShare(page);

  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/, { timeout: 20_000 });

  // The dialog used to close on its own here (the page remounted on navigate).
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Link ready\./)).toBeVisible();

  const value = await linkField(dialog).inputValue();
  expect(value).toContain("/doc/naddr1");
  expect(value).toContain("#nkeys1");
});

test("the editor stays mounted through the share flow", async ({ page }) => {
  const title = await createPage(page);
  const dialog = await openShare(page);

  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/, { timeout: 20_000 });

  // No reloading flash while the dialog is open. (Role queries skip the
  // aria-hidden background, so use a text/CSS locator here.)
  await expect(page.getByText("Loading document...")).toBeHidden();
  await expect(page.locator("h1", { hasText: title })).toBeVisible();

  // And the dialog is still up a beat later (not just before a remount lands).
  await page.waitForTimeout(1_500);
  await expect(dialog).toBeVisible();

  // Closing the dialog reveals the same editor, still mounted underneath.
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Share", exact: true }),
  ).toBeVisible();
});

test("reopening share shows the existing link", async ({ page }) => {
  await createPage(page);
  let dialog = await openShare(page);
  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/, { timeout: 20_000 });
  const link = await linkField(dialog).inputValue();

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  dialog = await openShare(page);
  await expect(linkField(dialog)).toHaveValue(link);
  await expect(
    dialog.getByRole("button", { name: "Rotate View Access" }),
  ).toBeVisible();
});

test("sharing an unsaved draft saves the page and opens the dialog", async ({
  page,
}) => {
  const title = `draft-${Date.now()}`;
  await loginAsGuest(page);
  await typeIntoEditor(page, `# ${title}\n\nunsaved body`);

  // No save first — Share should save the page then present the dialog (it
  // used to just show the raw "No document selected" error).
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page).toHaveURL(/\/doc\/naddr1/, { timeout: 20_000 });

  const dialog = shareDialog(page);
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await expect(
    dialog.getByRole("button", { name: "Generate Link" }),
  ).toBeVisible();
  await expect(page.getByText("No document selected")).toBeHidden();
});

test("a view-only link opens immediately for a fresh identity", async ({
  page,
  browser,
}) => {
  const title = await createPage(page);

  // Generate right after saving — same wall-clock second. The replaceable
  // share event must still supersede the just-saved version.
  const dialog = await openShare(page);
  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/, { timeout: 20_000 });
  const link = page.url();

  const context = await browser.newContext();
  const visitor = await context.newPage();
  await loginAsGuest(visitor);
  await visitor.goto(link);
  await unlockAfterReload(visitor);

  await expect(
    visitor.getByRole("heading", { name: title }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(visitor.getByText("Shared page · view only")).toBeVisible({
    timeout: 20_000,
  });
  await context.close();
});

test("opening and closing share repeatedly is stable", async ({ page }) => {
  await createPage(page);
  for (let i = 0; i < 5; i++) {
    const dialog = await openShare(page);
    await expect(
      dialog.getByRole("button", { name: /Generate Link|Rotate View Access/ }),
    ).toBeVisible({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden({ timeout: 10_000 });
  }
});

test("copy link puts the URL on the clipboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await createPage(page);
  const dialog = await openShare(page);
  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/, { timeout: 20_000 });
  const link = await linkField(dialog).inputValue();

  await dialog.getByRole("button", { name: "Copy link" }).first().click();
  // The confirmation snackbar renders outside the dialog.
  await expect(page.getByText(/copied to clipboard/i)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();

  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toBe(link);
});
