import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import {
  band,
  closeShareDialog,
  editBandCell,
  editorSurface,
  loginAsGuest,
  save,
  typeIntoEditor,
  unlockAfterReload,
} from "./helpers";

/** The body editor's ProseMirror JSON (the document that is saved). */
function bodyDoc(page: Page) {
  return page.evaluate(() => {
    const element = document.querySelector(".tiptap") as
      | (HTMLElement & { editor?: { getJSON(): unknown } })
      | null;
    return JSON.stringify(element?.editor?.getJSON() ?? null);
  });
}

/** Insert a field from the band bar's "Insert field" menu. */
async function insertField(page: Page, label: string) {
  await page.getByRole("button", { name: "Insert field" }).click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
}

async function newLetterhead(page: Page) {
  await loginAsGuest(page);
  await page.getByRole("button", { name: "All pages" }).click();
  await page.getByRole("button", { name: "New page" }).first().click();
  const picker = page.getByRole("dialog").filter({ hasText: "Start a new page" });
  await picker.getByRole("button", { name: "Start with Letterhead" }).click();
  await expect(page.getByText("NORTHWIND STUDIO").first()).toBeVisible({
    timeout: 20_000,
  });
}

test("letterhead header is editable in place, formatted, and saved with the document", async ({
  page,
}) => {
  await newLetterhead(page);

  // Click into the header and format it with the regular toolbar.
  await editBandCell(page, "header", 0);
  const editor = page.locator('[aria-label="header"]');
  await expect(editor).toBeFocused();
  await page.keyboard.type(" LTD");
  await page.keyboard.press("Shift+Home");
  await page.getByRole("button", { name: /^Bold/ }).click();
  await page.getByRole("combobox", { name: "Font size" }).click();
  await page.getByRole("option", { name: "14", exact: true }).click();
  await expect(editor.locator("strong")).toHaveText("NORTHWIND STUDIO LTD");
  await expect(editor.locator("span[style*='font-size: 14pt']")).toBeVisible();
  // Page breaks are body-only; tables and images are allowed in headers.
  await expect(page.getByRole("button", { name: "Page break" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Insert table" })).toBeVisible();

  // Back in the body, the toolbar formats the body again.
  await editorSurface(page).getByText("Dear Jordan").click();
  await expect(page.getByRole("button", { name: "Page break" })).toBeVisible();

  // The header lives in the document (same event as the body).
  expect(await bodyDoc(page)).toContain('"type":"pageHeader"');

  // A Markdown-source round trip re-parses the body from Markdown, which has
  // no header/footer: they must survive it.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Markdown source" }).click();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Visual editor" }).click();
  await expect(band(page, "header").locator("strong")).toHaveText(
    "NORTHWIND STUDIO LTD",
  );

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/doc\/naddr1/, { timeout: 20_000 });
  await page.reload();
  await unlockAfterReload(page);

  await expect(band(page, "header").locator("strong")).toHaveText(
    "NORTHWIND STUDIO LTD",
    { timeout: 20_000 },
  );
  await expect(band(page, "header")).toContainText("hello@northwind.studio");
  await expect(band(page, "footer")).toContainText("northwind.studio");
  // Saved docs reopen in preview; the editor holds the stored document.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  expect(await bodyDoc(page)).toContain('"type":"pageFooter"');
});

test("an empty header can be added from the page margin", async ({ page }) => {
  await loginAsGuest(page);
  await editorSurface(page).click();
  await page.keyboard.type("Body text");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Page view" }).click();

  // An empty band is only a hint in the margin: it must not make the page
  // taller or scrollable.
  await expect(band(page, "header")).toBeAttached();
  const overflow = await page.locator("[data-pages-page]").first().evaluate((sheet) => {
    const wrapper = sheet.parentElement!;
    return wrapper.scrollHeight - wrapper.clientHeight;
  });
  expect(overflow).toBeLessThanOrEqual(1);

  await editBandCell(page, "header", 2);
  await page.keyboard.type("Draft v2");
  // Editing keeps header proportions (no body-editor min-height).
  const height = await band(page, "header").evaluate(
    (el) => el.getBoundingClientRect().height,
  );
  expect(height).toBeLessThan(60);
  await page.keyboard.press("Escape");

  await expect(band(page, "header")).toContainText("Draft v2");
  // The band's text is document content, hidden in the body: never visible there.
  const visibleBody = () =>
    page.locator("[data-pages-content]").first().evaluate((el) => (el as HTMLElement).innerText);
  await expect.poll(visibleBody).toContain("Body text");
  await expect.poll(visibleBody).not.toContain("Draft v2");
});

test("page numbers and a different first page, on screen and in exports", async ({
  page,
}) => {
  await newLetterhead(page);

  // Footer: "Page N of M" with live fields.
  await editBandCell(page, "footer", 2);
  await page.keyboard.type("Page ");
  await insertField(page, "Page number");
  await page.keyboard.type(" of ");
  await insertField(page, "Page count");
  await page.keyboard.press("Escape");
  await expect(band(page, "footer")).toContainText("Page 1 of 1");

  // A second page: its footer counts on.
  await editorSurface(page).getByText("Sincerely,").click();
  await page.getByRole("button", { name: "Add page" }).click();
  await expect(page.locator("[data-pages-page]")).toHaveCount(2);
  await expect(band(page, "footer", 0)).toContainText("Page 1 of 2");
  await expect(band(page, "footer", 1)).toContainText("Page 2 of 2");

  // Different first page: page 1 gets its own header, page 2 keeps the default.
  await editBandCell(page, "header", 0, 0);
  await page.getByLabel("Different first page").click();
  await expect(page.getByLabel("Different first page")).toBeChecked();
  await page.keyboard.type("Cover");
  await page.keyboard.press("Escape");
  await expect(band(page, "header", 0)).toHaveAttribute("data-variant", "first");
  await expect(band(page, "header", 0)).toContainText("Cover");
  // Typing in the new band edits only the band, never the body.
  await expect(editorSurface(page).locator("h1").first()).toHaveText("Brand partnership proposal");
  await expect(band(page, "header", 1)).toHaveAttribute("data-variant", "default");
  await expect(band(page, "header", 1)).toContainText("NORTHWIND STUDIO");
  await expect(band(page, "footer", 1)).toContainText("Page 2 of 2");

  // HTML export: one section per page, each with its own header and numbers.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const htmlDownload = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /HTML/ }).click();
  const html = await readFile(await (await htmlDownload).path(), "utf8");
  const sections = html.split('<section class="pages-page">').slice(1);
  expect(sections).toHaveLength(2);
  expect(sections[0]).toContain("Cover");
  expect(sections[0]).not.toContain("NORTHWIND STUDIO</");
  // Like Word, "different first page" gives page 1 its own (blank) footer.
  expect(sections[0]).not.toContain("data-page-field");
  // The hidden header/footer nodes never leak into the body.
  expect(html).not.toContain("data-page-header");
  expect(sections[1]).toContain("NORTHWIND STUDIO");
  expect(sections[1]).toMatch(/data-page-field="page"[^>]*>2</);
  expect(sections[1]).toMatch(/data-page-field="pages"[^>]*>2</);

  // Word export: real header parts, a first-page variant and PAGE fields.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const docxDownload = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /Word/ }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await docxDownload).path()));
  const documentXml = await zip.file("word/document.xml")!.async("string");
  expect(documentXml).toContain("<w:titlePg");
  expect(documentXml).toMatch(/w:headerReference[^>]*w:type="first"/);
  const parts = await Promise.all(
    Object.keys(zip.files)
      .filter((name) => /^word\/(header|footer)\d+\.xml$/.test(name))
      .map((name) => zip.file(name)!.async("string")),
  );
  const all = parts.join("\n");
  expect(all).toContain("Cover");
  expect(all).toContain("NORTHWIND STUDIO");
  expect(all).toMatch(/PAGE/);
  expect(all).toMatch(/NUMPAGES/);
});

test("a collaborator's header edit syncs live, like the body", async ({
  page,
  browser,
}) => {
  // Owner: page canvas, saved, shared with an open edit link.
  await loginAsGuest(page);
  await typeIntoEditor(page, `# Shared header ${Date.now()}\n\nbody`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Page view" }).click();
  await save(page);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Share Page" });
  await dialog.getByRole("switch", { name: "Can edit" }).click();
  await dialog.getByRole("switch", { name: "Anyone with the link can edit" }).click();
  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/, { timeout: 20_000 });
  await closeShareDialog(page);
  const shareLink = page.url();

  // Collaborator opens the link in the visual editor.
  const context = await browser.newContext();
  const collaborator = await context.newPage();
  await loginAsGuest(collaborator);
  await collaborator.goto(shareLink);
  await unlockAfterReload(collaborator);
  await expect(collaborator.getByText("Shared page · edit access")).toBeVisible({
    timeout: 20_000,
  });
  for (const p of [page, collaborator]) {
    await expect(p.getByText(/Connecting/)).toBeHidden({ timeout: 20_000 });
    await p.getByRole("button", { name: "More actions" }).click();
    await p.getByRole("menuitem", { name: "Visual editor" }).click();
  }

  // The collaborator writes the header; the owner sees it without saving.
  await editBandCell(collaborator, "header", 1);
  await collaborator.keyboard.type("Edited together");
  await expect(band(page, "header")).toContainText("Edited together", {
    timeout: 15_000,
  });

  await context.close();
});

test("Word headers import with variants, fields and images, and edits write back", async ({
  page,
}, testInfo) => {
  const {
    Document,
    ExternalHyperlink,
    Footer,
    Header,
    ImageRun,
    Packer,
    PageNumber,
    Paragraph,
    SimpleField,
    TextRun,
  } = await import("docx");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const source = new Document({
    sections: [
      {
        properties: { titlePage: true },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                children: [
                  new TextRun({ text: "Acme Header", bold: true }),
                  new ImageRun({ data: png, transformation: { width: 40, height: 20 }, type: "png" }),
                ],
              }),
            ],
          }),
          first: new Header({
            children: [
              new Paragraph({
                children: [
                  new TextRun("Cover Header by "),
                  new SimpleField("AUTHOR", "Jane Doe"),
                  new TextRun(" · "),
                  new ExternalHyperlink({
                    link: "https://acme.example",
                    children: [new TextRun("acme.example")],
                  }),
                ],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                children: [
                  new TextRun("Page "),
                  new TextRun({ children: [PageNumber.CURRENT] }),
                  new TextRun(" of "),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES] }),
                ],
              }),
            ],
          }),
        },
        children: [new Paragraph("Imported body text")],
      },
    ],
  });
  const sourceBytes = await Packer.toBuffer(source);
  const sourceZip = await JSZip.loadAsync(sourceBytes);
  const path = testInfo.outputPath("headers.docx");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path, sourceBytes);

  await loginAsGuest(page);
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /Import pages/ }).click();
  const importDialog = page.getByRole("dialog").filter({ hasText: "Import pages" });
  await importDialog.getByLabel("Choose Markdown or zip files").setInputFiles([path]);
  await importDialog.getByRole("button", { name: "Import 1 page" }).click();
  await expect(importDialog.getByText("Imported 1 page.")).toBeVisible({ timeout: 30_000 });
  await importDialog.getByRole("button", { name: "View pages" }).click();
  await page.getByText("Imported body text", { exact: false }).first().click();
  await expect(page.locator("[data-pages-page]").first()).toBeVisible({ timeout: 20_000 });

  // Page 1: Word's first-page header; its footer is blank (no first footer).
  await expect(band(page, "header", 0)).toHaveAttribute("data-variant", "first");
  await expect(band(page, "header", 0)).toContainText("Cover Header");
  // Other Word fields keep their value; hyperlinks stay links.
  await expect(band(page, "header", 0).locator('[data-page-field="author"]')).toHaveText("Jane Doe");
  await expect(band(page, "header", 0).locator('a[href="https://acme.example"]')).toHaveText("acme.example");
  await expect(page.locator('[data-header-footer="footer"]')).toHaveCount(0);

  // A second page shows the default header (bold text + logo) and the fields.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Visual editor" }).click();
  await editorSurface(page).getByText("Imported body text").click();
  await page.getByRole("button", { name: "Add page" }).click();
  await expect(page.locator("[data-pages-page]")).toHaveCount(2);
  const defaultHeader = band(page, "header", 1);
  await expect(defaultHeader).toHaveAttribute("data-variant", "default");
  await expect(defaultHeader.locator("strong")).toHaveText("Acme Header");
  await expect(defaultHeader.locator("img")).toHaveCount(1);
  // (In edit mode page 1's blank footer is an "Add footer" target.)
  await expect(band(page, "footer", 1)).toContainText("Page 2 of 2");

  // Edit only the default header, then export through the original package.
  await defaultHeader.locator("strong").click();
  await expect(page.locator('[aria-label="header"][contenteditable="true"]')).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" edited");
  await page.keyboard.press("Escape");
  await expect(defaultHeader).toContainText("edited");

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /Word/ }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
  const documentXml = await zip.file("word/document.xml")!.async("string");
  expect(documentXml).toContain("<w:titlePg");
  const partTexts = async (z: JSZip) =>
    Object.fromEntries(
      await Promise.all(
        Object.keys(z.files)
          .filter((name) => /^word\/(header|footer)\d+\.xml$/.test(name))
          .map(async (name) => [name, await z.file(name)!.async("string")] as const),
      ),
    );
  const before = await partTexts(sourceZip);
  const after = await partTexts(zip);
  const edited = Object.keys(after).filter((name) => after[name] !== before[name]);
  // Only the default header changed; it keeps its logo and gains the edit.
  expect(edited).toHaveLength(1);
  expect(after[edited[0]]).toContain("Acme Header");
  expect(after[edited[0]]).toContain("edited");
  expect(after[edited[0]]).toContain("<w:drawing>");
  expect(Object.values(after).some((xml) => xml.includes("Cover Header"))).toBe(true);
  expect(Object.values(after).some((xml) => /PAGE/.test(xml))).toBe(true);
});

test("date and title fields fill in live and export as Word fields", async ({ page }) => {
  await newLetterhead(page);
  await editBandCell(page, "footer", 0);
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Backspace");
  await insertField(page, "Document title");
  await page.keyboard.type(" — ");
  await insertField(page, "Date");
  await page.keyboard.press("Escape");

  const today = new Date().toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const footer = band(page, "footer");
  await expect(footer.locator('[data-page-field="date"]')).toHaveText(today);
  await expect(footer.locator('[data-page-field="title"]')).toHaveText(
    "Brand partnership proposal",
  );

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const htmlDownload = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /HTML/ }).click();
  const html = await readFile(await (await htmlDownload).path(), "utf8");
  expect(html).toContain(today);
  expect(html).toMatch(/data-page-field="title"[^>]*>Brand partnership proposal</);

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const docxDownload = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /Word/ }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await docxDownload).path()));
  const parts = await Promise.all(
    Object.keys(zip.files)
      .filter((name) => /^word\/footer\d+\.xml$/.test(name))
      .map((name) => zip.file(name)!.async("string")),
  );
  const footerXml = parts.join("\n");
  expect(footerXml).toMatch(/DATE/);
  expect(footerXml).toMatch(/FILENAME/);
  expect(footerXml).toContain(today);
});

test("PDF export paginates with Paged.js: variants and page numbers per printed page", async ({
  page,
}) => {
  // Keep the print window open for inspection.
  await page.context().addInitScript(() => {
    window.print = () => {};
  });
  await newLetterhead(page);

  // Footer "Page N of M", and a different first page header.
  await editBandCell(page, "footer", 2);
  await page.keyboard.type("Page ");
  await insertField(page, "Page number");
  await page.keyboard.type(" of ");
  await insertField(page, "Page count");
  await page.getByLabel("Different first page").click();
  await page.keyboard.press("Escape");
  // Long content so the first sheet overflows onto more printed pages
  // (inserted in one step: typing it key by key is slow on CI runners).
  await editorSurface(page).getByText("Sincerely,").click();
  await page.keyboard.press("End");
  await page.evaluate(() => {
    const element = document.querySelector(".tiptap") as HTMLElement & {
      editor: { chain(): { focus(): { insertContent(html: string): { run(): void } } } };
    };
    const filler = Array.from(
      { length: 40 },
      (_, i) => `<p>Filler paragraph ${i} to push the letter onto another page.</p>`,
    ).join("");
    element.editor.chain().focus().insertContent(filler).run();
  });
  await expect(editorSurface(page).getByText("Filler paragraph 39")).toBeVisible();

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("menuitem", { name: /PDF/ }).click();
  const popup = await popupPromise;
  await popup.waitForFunction(
    () => (window as Window & { __pagesPaginated?: boolean }).__pagesPaginated === true,
    undefined,
    { timeout: 30_000 },
  );
  const pages = await popup.evaluate(() =>
    Array.from(document.querySelectorAll(".pagedjs_page")).map((sheet) => ({
      header: (sheet.querySelector(".pagedjs_margin-top-center") as HTMLElement | null)?.innerText.trim() ?? "",
      footer: (sheet.querySelector(".pagedjs_margin-bottom-center") as HTMLElement | null)?.innerText.trim() ?? "",
    })),
  );
  expect(pages.length).toBeGreaterThanOrEqual(2);
  // Page 1: the (empty) first-page variant; later pages: the default bands.
  expect(pages[0].header).not.toContain("NORTHWIND STUDIO");
  expect(pages[1].header).toContain("NORTHWIND STUDIO");
  expect(pages[1].footer).toContain(`Page 2 of ${pages.length}`);
  expect(pages.at(-1)!.footer).toContain(`Page ${pages.length} of ${pages.length}`);
});

test("a floating Word header logo lands where Word puts it and stays anchored", async ({
  page,
}, testInfo) => {
  const docx = await import("docx");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const source = new docx.Document({
    sections: [
      {
        headers: {
          default: new docx.Header({
            children: [
              new docx.Paragraph({
                children: [
                  new docx.TextRun("Floating Logo Co"),
                  new docx.ImageRun({
                    data: png,
                    type: "png",
                    transformation: { width: 48, height: 48 },
                    floating: {
                      horizontalPosition: {
                        relative: docx.HorizontalPositionRelativeFrom.PAGE,
                        offset: 480 * 9525, // 5in from the page's left edge
                      },
                      verticalPosition: {
                        relative: docx.VerticalPositionRelativeFrom.PAGE,
                        offset: 24 * 9525, // 0.25in from the top
                      },
                      wrap: { type: docx.TextWrappingType.NONE },
                    },
                  }),
                ],
              }),
            ],
          }),
        },
        children: [new docx.Paragraph("Floating body")],
      },
    ],
  });
  const path = testInfo.outputPath("floating.docx");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path, await docx.Packer.toBuffer(source));

  await loginAsGuest(page);
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /Import pages/ }).click();
  const importDialog = page.getByRole("dialog").filter({ hasText: "Import pages" });
  await importDialog.getByLabel("Choose Markdown or zip files").setInputFiles([path]);
  await importDialog.getByRole("button", { name: "Import 1 page" }).click();
  await expect(importDialog.getByText("Imported 1 page.")).toBeVisible({ timeout: 30_000 });
  await importDialog.getByRole("button", { name: "View pages" }).click();
  await page.getByText("Floating body", { exact: false }).first().click();

  const header = band(page, "header");
  await expect(header).toContainText("Floating Logo Co", { timeout: 20_000 });
  const logo = header.locator('[data-float="true"]');
  await expect(logo).toHaveCount(1);
  await expect(logo.locator("img")).toBeVisible();
  const placed = await logo.evaluate((element) => {
    const sheet = element.closest("[data-pages-page]")!.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return { left: box.left - sheet.left, top: box.top - sheet.top };
  });
  expect(Math.abs(placed.left - 480)).toBeLessThan(3);
  expect(Math.abs(placed.top - 24)).toBeLessThan(3);

  // Edit the header text; the logo goes back as the same anchored drawing.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Visual editor" }).click();
  await header.getByText("Floating Logo Co").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Ltd");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /Word/ }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
  const headers = await Promise.all(
    Object.keys(zip.files)
      .filter((name) => /^word\/header\d+\.xml$/.test(name))
      .map((name) => zip.file(name)!.async("string")),
  );
  const edited = headers.find((xml) => xml.includes("Floating Logo Co Ltd"));
  expect(edited).toBeTruthy();
  expect(edited).toContain("<wp:anchor");
  expect(edited).toContain(`<wp:posOffset>${480 * 9525}</wp:posOffset>`);
});

test("sections: own page setup and header, link to previous, exported", async ({ page }) => {
  await newLetterhead(page);

  // A section break starts section 2 on a new sheet.
  await editorSurface(page).getByText("Sincerely,").click();
  await page.getByRole("button", { name: "Section break" }).click();
  await expect(page.locator("[data-pages-page]")).toHaveCount(2);
  await page.keyboard.type("Annex body");

  // Section 2's header follows section 1 until it is unlinked.
  await expect(band(page, "header", 1)).toContainText("NORTHWIND STUDIO");
  await editBandCell(page, "header", 0, 1);
  await expect(page.getByText(/Section 2 · header/i)).toBeVisible();
  const link = page.getByLabel("Link to previous");
  await expect(link).toBeChecked();
  await link.click();
  await expect(link).not.toBeChecked();
  await editBandCell(page, "header", 0, 1);
  await page.keyboard.type(" Annex");
  await page.keyboard.press("Escape");
  await expect(band(page, "header", 1)).toContainText("NORTHWIND STUDIO Annex");
  await expect(band(page, "header", 0)).not.toContainText("Annex");

  // Section 2 in landscape, section 1 stays portrait.
  await editorSurface(page).getByText("Annex body").click();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Page setup/ }).click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Page setup" });
  await expect(dialog.getByText("This section (section 2)")).toBeVisible();
  await dialog.getByLabel("Orientation", { exact: true }).click();
  await page.getByRole("option", { name: "Landscape", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog).toBeHidden();
  const sizes = await page.locator("[data-pages-page]").evaluateAll((sheets) =>
    sheets.map((sheet) => {
      const box = sheet.getBoundingClientRect();
      return box.width > parseFloat(getComputedStyle(sheet).minHeight);
    }),
  );
  expect(sizes).toEqual([false, true]);

  // HTML export: each page with its own section's header.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const htmlDownload = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /HTML/ }).click();
  const html = await readFile(await (await htmlDownload).path(), "utf8");
  const pages = html.split('<section class="pages-page">').slice(1);
  expect(pages).toHaveLength(2);
  expect(pages[0]).not.toContain("Annex<");
  expect(pages[1]).toContain("Annex");

  // Word export: two sections, the second landscape with its own header.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const docxDownload = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /Word/ }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await docxDownload).path()));
  const documentXml = await zip.file("word/document.xml")!.async("string");
  const sectPrs = documentXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
  expect(sectPrs).toHaveLength(2);
  expect(sectPrs[0]).not.toContain('w:orient="landscape"');
  expect(sectPrs[1]).toContain('w:orient="landscape"');
  expect(sectPrs[1]).toMatch(/w:headerReference/);
  const headerTexts = await Promise.all(
    Object.keys(zip.files)
      .filter((name) => /^word\/header\d+\.xml$/.test(name))
      .map((name) => zip.file(name)!.async("string")),
  );
  expect(headerTexts.some((xml) => xml.includes("Annex"))).toBe(true);
});

test("Word sections import with inheritance and export their own sectPr", async ({
  page,
}, testInfo) => {
  const docx = await import("docx");
  const source = new docx.Document({
    sections: [
      {
        headers: { default: new docx.Header({ children: [new docx.Paragraph("First Section Header")] }) },
        children: [new docx.Paragraph("Section one body")],
      },
      {
        properties: {
          page: { size: { orientation: docx.PageOrientation.LANDSCAPE, width: 12240, height: 15840 } },
        },
        footers: { default: new docx.Footer({ children: [new docx.Paragraph("Second Footer")] }) },
        children: [new docx.Paragraph("Section two body")],
      },
    ],
  });
  const path = testInfo.outputPath("sections.docx");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path, await docx.Packer.toBuffer(source));

  await loginAsGuest(page);
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /Import pages/ }).click();
  const importDialog = page.getByRole("dialog").filter({ hasText: "Import pages" });
  await importDialog.getByLabel("Choose Markdown or zip files").setInputFiles([path]);
  await importDialog.getByRole("button", { name: "Import 1 page" }).click();
  await expect(importDialog.getByText("Imported 1 page.")).toBeVisible({ timeout: 30_000 });
  await importDialog.getByRole("button", { name: "View pages" }).click();
  await page.getByText("Section one body", { exact: false }).first().click();

  const sheets = page.locator("[data-pages-page]");
  await expect(sheets).toHaveCount(2, { timeout: 20_000 });
  // Section 2 inherits the header, has its own footer, and is landscape.
  await expect(band(page, "header", 1)).toContainText("First Section Header");
  await expect(band(page, "footer", 0)).toContainText("Second Footer");
  const landscape = await sheets.evaluateAll((all) =>
    all.map((sheet) => sheet.getBoundingClientRect().width > parseFloat(getComputedStyle(sheet).minHeight)),
  );
  expect(landscape).toEqual([false, true]);

  // Export keeps both sections; section 2 still inherits its header.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /Word/ }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
  const documentXml = await zip.file("word/document.xml")!.async("string");
  const sectPrs = documentXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
  expect(sectPrs).toHaveLength(2);
  expect(sectPrs[0]).toMatch(/w:headerReference/);
  expect(sectPrs[1]).not.toMatch(/w:headerReference/);
  expect(sectPrs[1]).toMatch(/w:footerReference/);
  expect(sectPrs[1]).toContain('w:orient="landscape"');
});

test("two people typing in the same header merge, and a removed variant stays removed", async ({
  page,
  browser,
}) => {
  // Owner: a letterhead in page view with a saved header, shared for editing.
  await newLetterhead(page);
  await editBandCell(page, "header", 1);
  await page.keyboard.type("Draft");
  await page.keyboard.press("Escape");
  await save(page);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Share Page" });
  await dialog.getByRole("switch", { name: "Can edit" }).click();
  await dialog.getByRole("switch", { name: "Anyone with the link can edit" }).click();
  await dialog.getByRole("button", { name: "Generate Link" }).click();
  await expect(page).toHaveURL(/#nkeys1/, { timeout: 20_000 });
  await closeShareDialog(page);
  const shareLink = page.url();

  const context = await browser.newContext();
  const collaborator = await context.newPage();
  await loginAsGuest(collaborator);
  await collaborator.goto(shareLink);
  await unlockAfterReload(collaborator);
  for (const p of [page, collaborator]) {
    await p.getByRole("button", { name: "More actions" }).click();
    await p.getByRole("menuitem", { name: "Visual editor" }).click();
    await expect(band(p, "header")).toContainText("Draft", { timeout: 20_000 });
  }
  // Wait until live sync really runs both ways (a body edit round-trips);
  // "Connecting…" can be absent before the session has even started.
  await editorSurface(page).getByText("Sincerely,").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" (synced)");
  await expect(editorSurface(collaborator).getByText("Sincerely, (synced)")).toBeVisible({
    timeout: 20_000,
  });
  for (const p of [page, collaborator]) {
    await expect(p.getByText(/Connecting/)).toBeHidden({ timeout: 20_000 });
  }

  // Both edit the same header at the same time: owner in the left cell,
  // collaborator in the right one. Both edits survive on both screens.
  await editBandCell(page, "header", 0);
  await editBandCell(collaborator, "header", 2);
  await Promise.all([
    page.keyboard.type(" OWNER", { delay: 40 }),
    collaborator.keyboard.type(" GUEST", { delay: 40 }),
  ]);
  for (const p of [page, collaborator]) {
    await expect(band(p, "header")).toContainText("OWNER", { timeout: 15_000 });
    await expect(band(p, "header")).toContainText("GUEST", { timeout: 15_000 });
  }

  // The collaborator works in a first-page header while the owner turns
  // "different first page" off: the variant stays off (not brought back).
  await collaborator.keyboard.press("Escape");
  await editBandCell(collaborator, "header", 1);
  await collaborator.getByLabel("Different first page").click();
  await collaborator.keyboard.type("Cover");
  await expect(band(page, "header")).toHaveAttribute("data-variant", "first", { timeout: 15_000 });
  await page.keyboard.press("Escape");
  await editBandCell(page, "header", 1);
  await page.getByLabel("Different first page").click();
  await expect(band(page, "header")).toHaveAttribute("data-variant", "default");
  await collaborator.keyboard.type(" more");
  await expect(band(collaborator, "header")).toHaveAttribute("data-variant", "default", {
    timeout: 15_000,
  });
  await page.waitForTimeout(1500);
  await expect(band(page, "header")).toHaveAttribute("data-variant", "default");

  await context.close();
});

test("an imported Word header keeps its paragraph formatting through the editor", async ({
  page,
}) => {
  // The resume header line has a bottom border and a right tab stop; editing
  // its text in the app must keep both (source info survives the editor,
  // the body schema and the step mapping).
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  await loginAsGuest(page);
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /Import pages/ }).click();
  const importDialog = page.getByRole("dialog").filter({ hasText: "Import pages" });
  await importDialog
    .getByLabel("Choose Markdown or zip files")
    .setInputFiles([join(process.cwd(), "tests/fixtures/docx/resume-sidebar.docx")]);
  await importDialog.getByRole("button", { name: "Import 1 page" }).click();
  await expect(importDialog.getByText("Imported 1 page.")).toBeVisible({ timeout: 30_000 });
  await importDialog.getByRole("button", { name: "View pages" }).click();
  await page.getByRole("heading", { name: "Alex Morgan", exact: true }).first().click();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Visual editor" }).click();

  const header = band(page, "header");
  await expect(header).toContainText("ALEX MORGAN", { timeout: 20_000 });
  await header.getByText("ALEX MORGAN").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" (edited)");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /Word/ }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
  const headers = await Promise.all(
    Object.keys(zip.files)
      .filter((name) => /^word\/header\d+\.xml$/.test(name))
      .map((name) => zip.file(name)!.async("string")),
  );
  const edited = headers.find((xml) => xml.includes("(edited)"));
  expect(edited).toBeTruthy();
  expect(edited).toMatch(/<w:pBdr>[\s\S]*w:color="DBEAFE"/);
  expect(edited).toMatch(/<w:tab w:val="right" w:pos="9360"\/>/);
  expect(warnings.filter((text) => text.includes("lost its Word source info"))).toEqual([]);
});

test("PDF export still prints headers when Paged.js cannot load", async ({ page }) => {
  await page.context().addInitScript(() => {
    window.print = () => {};
  });
  await newLetterhead(page);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /Export/ }).click();
  // Simulate the pagination library failing to load: offline, the print
  // window can't fetch it.
  await page.context().setOffline(true);
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("menuitem", { name: /PDF/ }).click();
  const popup = await popupPromise;
  // Falls back to the page-sheet layout, each sheet with its header/footer.
  await expect(popup.locator("section.pages-page header.pages-header")).toContainText(
    "NORTHWIND STUDIO",
    { timeout: 20_000 },
  );
  await expect(popup.locator("section.pages-page footer.pages-footer")).toContainText(
    "northwind.studio",
  );
});
