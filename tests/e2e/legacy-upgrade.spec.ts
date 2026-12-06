import { test, expect, type Page } from "@playwright/test";
import { nip19, type Event } from "nostr-tools";
import {
  editorSurface,
  loginAsGuest,
  publishToLocalRelay,
  queryLocalRelay,
  unlockAfterReload,
} from "./helpers";

const KIND_FILE = 33457;
const KIND_RICH_DOCUMENT = 33458;

/**
 * Sign a personal page as the logged-in guest, the way older app versions
 * stored it: self-encrypted content on the given kind. Runs inside the app so
 * it uses the same signer module instance (Vite dev server).
 */
async function signPersonalPage(
  page: Page,
  kind: number,
  dTag: string,
  content: string,
): Promise<Event> {
  return page.evaluate(
    async ({ kind, dTag, content }) => {
      const { signerManager } = await import("/src/signer/index.ts");
      const { encryptContent } = await import("/src/utils/encryption.ts");
      const signer = await signerManager.getSigner();
      return signer.signEvent({
        kind,
        tags: [["d", dTag]],
        content: await encryptContent(content),
        created_at: Math.floor(Date.now() / 1000),
      });
    },
    { kind, dTag, content },
  );
}

function naddrFor(kind: number, pubkey: string, dTag: string) {
  return nip19.naddrEncode({ kind, pubkey, identifier: dTag });
}

test("a personal legacy page is upgraded to the rich kind on save", async ({
  page,
}) => {
  await loginAsGuest(page);
  const dTag = `legacy-${Date.now()}`;
  const legacy = await signPersonalPage(
    page,
    KIND_FILE,
    dTag,
    "# Legacy note\n\nold body",
  );
  await publishToLocalRelay(legacy);

  await page.goto(`/doc/${naddrFor(KIND_FILE, legacy.pubkey, dTag)}`);
  await unlockAfterReload(page);
  await expect(page.getByRole("heading", { name: "Legacy note" })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await editorSurface(page).getByText("old body").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" upgraded");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  const richNaddr = naddrFor(KIND_RICH_DOCUMENT, legacy.pubkey, dTag);
  await expect(page).toHaveURL(new RegExp(`/doc/${richNaddr}`), {
    timeout: 20_000,
  });

  await expect
    .poll(async () =>
      (
        await queryLocalRelay({
          kinds: [KIND_RICH_DOCUMENT],
          authors: [legacy.pubkey],
          "#d": [dTag],
        })
      ).length,
    )
    .toBe(1);
  const deletions = await queryLocalRelay({
    kinds: [5],
    authors: [legacy.pubkey],
    "#a": [`${KIND_FILE}:${legacy.pubkey}:${dTag}`],
  });
  expect(deletions.length).toBe(1);

  // Old links (bookmarks, page links) land on the upgraded page.
  await page.goto(`/doc/${naddrFor(KIND_FILE, legacy.pubkey, dTag)}`);
  await unlockAfterReload(page);
  await expect(page).toHaveURL(new RegExp(`/doc/${richNaddr}`), {
    timeout: 20_000,
  });
  await expect(page.getByText("old body upgraded")).toBeVisible({
    timeout: 20_000,
  });
});

test("a stale legacy copy never overwrites an existing upgrade", async ({
  page,
}) => {
  await loginAsGuest(page);
  const dTag = `legacy-conflict-${Date.now()}`;
  const legacy = await signPersonalPage(page, KIND_FILE, dTag, "stale body");
  await publishToLocalRelay(legacy);

  await page.goto(`/doc/${naddrFor(KIND_FILE, legacy.pubkey, dTag)}`);
  await unlockAfterReload(page);
  await expect(page.getByText("stale body").first()).toBeVisible({ timeout: 20_000 });

  // Another device upgrades the page while this tab still has the old copy.
  const richPayload = JSON.stringify({
    format: "prosemirror-json",
    version: 1,
    doc: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "newer body" }] },
      ],
    },
  });
  const rich = await signPersonalPage(page, KIND_RICH_DOCUMENT, dTag, richPayload);
  await publishToLocalRelay(rich);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await editorSurface(page).getByText("stale body").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" edit");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByText(/already upgraded on another device/)).toBeVisible({
    timeout: 20_000,
  });
  const stored = await queryLocalRelay({
    kinds: [KIND_RICH_DOCUMENT],
    authors: [legacy.pubkey],
    "#d": [dTag],
  });
  expect(stored.map((event) => event.id)).toEqual([rich.id]);
});

test("opening a legacy page that was upgraded elsewhere opens the rich copy", async ({
  page,
}) => {
  await loginAsGuest(page);
  const dTag = `legacy-open-${Date.now()}`;
  const legacy = await signPersonalPage(page, KIND_FILE, dTag, "stale body");
  await publishToLocalRelay(legacy);
  const legacyNaddr = naddrFor(KIND_FILE, legacy.pubkey, dTag);

  // Open it once so this device has the legacy page cached.
  await page.goto(`/doc/${legacyNaddr}`);
  await unlockAfterReload(page);
  await expect(page.getByText("stale body").first()).toBeVisible({
    timeout: 20_000,
  });

  // Another device upgrades the page.
  const rich = await signPersonalPage(
    page,
    KIND_RICH_DOCUMENT,
    dTag,
    JSON.stringify({
      format: "prosemirror-json",
      version: 1,
      doc: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "newer body" }] },
        ],
      },
    }),
  );
  await publishToLocalRelay(rich);

  // Cold start on the legacy link: the legacy page is in the local cache, the
  // rich copy only on the relay. It must open the rich copy, not the stale one.
  await page.goto(`/doc/${legacyNaddr}`);
  await unlockAfterReload(page);

  const richNaddr = naddrFor(KIND_RICH_DOCUMENT, legacy.pubkey, dTag);
  await expect(page).toHaveURL(new RegExp(`/doc/${richNaddr}`), {
    timeout: 20_000,
  });
  await expect(page.getByText("newer body").first()).toBeVisible({
    timeout: 20_000,
  });
});
