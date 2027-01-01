import { test, expect, type Page } from "@playwright/test";
import { editorSurface, loginAsGuest } from "./helpers";

/** A page in fixed page view, where long text splits into pages. */
async function fixedPage(page: Page) {
  await loginAsGuest(page);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Page view" }).click();
  await expect(page.locator("[data-pages-page]")).toBeVisible();
  if ((await page.locator("[data-pages-page][data-page-height]").count()) === 0) {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Fixed page layout" }).click();
  }
  await expect(page.locator("[data-pages-page][data-page-height]")).toBeVisible();
}

const menuItem = (page: Page, name: string) => page.getByRole("menuitemcheckbox", { name: new RegExp(`^${name}`) });

test("a paragraph set to start a new page starts one, and undo takes it back", async ({ page }) => {
  await fixedPage(page);
  await editorSurface(page).click();
  await page.keyboard.type("First paragraph");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second paragraph");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Starts a page");
  await expect(page.locator(".pm-page-gap")).toHaveCount(0);

  await page.getByRole("button", { name: "Paragraph pagination" }).click();
  await expect(menuItem(page, "Page break before")).toHaveAttribute("aria-checked", "false");
  await expect(menuItem(page, "Widow and orphan control")).toHaveAttribute("aria-checked", "true");
  await menuItem(page, "Page break before").click();
  await page.keyboard.press("Escape");

  const target = page.locator(".tiptap p", { hasText: "Starts a page" });
  await expect(target).toHaveAttribute("data-break-before", "true");
  // The page splits right before it: one gap, and the paragraph below it.
  await expect(page.locator(".pm-page-gap")).toHaveCount(1, { timeout: 10_000 });
  const below = await page.evaluate(() => {
    const gap = document.querySelector(".pm-page-gap-sep")!.getBoundingClientRect();
    const second = Array.from(document.querySelectorAll(".tiptap p")).find((p) => p.textContent === "Second paragraph")!;
    const starts = Array.from(document.querySelectorAll(".tiptap p")).find((p) => p.textContent === "Starts a page")!;
    return { second: second.getBoundingClientRect().bottom <= gap.top, starts: starts.getBoundingClientRect().top >= gap.bottom };
  });
  expect(below).toEqual({ second: true, starts: true });

  await page.getByRole("button", { name: "Paragraph pagination" }).click();
  await expect(menuItem(page, "Page break before")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  await editorSurface(page).click();
  await page.keyboard.press("Control+z");
  await expect(target).not.toHaveAttribute("data-break-before", /.*/);
  await expect(page.locator(".pm-page-gap")).toHaveCount(0, { timeout: 10_000 });
});

test("a heading keeps with next until it is turned off", async ({ page }) => {
  await fixedPage(page);
  await editorSurface(page).click();
  await page.keyboard.type("# A heading");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Text");
  await page.locator(".tiptap h1").click();
  await page.getByRole("button", { name: "Paragraph pagination" }).click();
  await expect(menuItem(page, "Keep with next")).toHaveAttribute("aria-checked", "true");
  await menuItem(page, "Keep with next").click();
  await expect(page.locator(".tiptap h1")).toHaveAttribute("data-keep-with-next", "false");
  // Back on: the default again, so nothing is stored.
  await menuItem(page, "Keep with next").click();
  await expect(page.locator(".tiptap h1")).not.toHaveAttribute("data-keep-with-next", /.*/);
});

test("a page that never came from Word exports its settings to Word", async ({ page }) => {
  await loginAsGuest(page);
  const xml = await page.evaluate(async () => {
    const { htmlToDocxBlob } = await import("/src/utils/exportDocument.ts");
    const { DocxPackage } = await import("/src/lib/ooxml/package.ts");
    const blob = await htmlToDocxBlob(
      '<h2 data-keep-with-next="false">Heading</h2><h2>Kept heading</h2>' +
        '<p data-break-before="true" data-keep-lines-together="true">New page</p>' +
        '<p data-widow-control="false">Plain</p><p>Default</p>',
    );
    const pkg = await DocxPackage.load(new Uint8Array(await blob.arrayBuffer()));
    return pkg.text("word/document.xml");
  });
  const pPr = (text: string) => {
    const p = [...xml.matchAll(/<w:p>[\s\S]*?<\/w:p>/g)].map((m) => m[0]).find((x) => x.includes(`>${text}<`)) ?? "";
    return /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(p)?.[1] ?? "";
  };
  expect(pPr("Heading")).not.toContain("keepNext");
  expect(pPr("Kept heading")).toContain("<w:keepNext/>");
  expect(pPr("New page")).toContain("<w:keepLines/>");
  expect(pPr("New page")).toContain("<w:pageBreakBefore/>");
  expect(pPr("Plain")).toMatch(/<w:widowControl w:val="(false|0)"\/>/);
  expect(pPr("Default")).not.toMatch(/keepNext|keepLines|pageBreakBefore|widowControl/);
});
