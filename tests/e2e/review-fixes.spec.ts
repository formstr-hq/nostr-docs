import { join } from "node:path";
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

/** Pastes HTML, as from the clipboard. */
async function paste(page: Page, html: string) {
  await page.locator(".tiptap").first().evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData("text/html", value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);
}

const gaps = (page: Page) => page.locator(".pm-page-gap:not(.pm-page-gap-twin)");

test("a table that crosses a page keeps its columns", async ({ page }) => {
  await fixedPage(page);
  await editorSurface(page).click();
  const row = (n: number) => `<tr><td><p>Row ${n}</p></td><td><p>Middle</p></td><td><p>Last</p></td></tr>`;
  await paste(page, `<table><tbody>${Array.from({ length: 45 }, (_, i) => row(i + 1)).join("")}</tbody></table>`);
  await expect(gaps(page).first()).toBeVisible({ timeout: 10_000 });
  const widths = await page.locator(".tiptap table tr").first().locator("td:not(.tbl-handle-cell)").evaluateAll((cells) =>
    cells.map((cell) => Math.round(cell.getBoundingClientRect().width)),
  );
  expect(widths).toHaveLength(3);
  expect(Math.min(...widths)).toBeGreaterThan(100);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(4);
});

test("a two-column section longer than a page goes on to the next one", async ({ page }) => {
  await fixedPage(page);
  await editorSurface(page).click();
  const column = (name: string, count: number) =>
    `<div data-column="true">${Array.from({ length: count }, (_, i) => `<p>${name} ${i + 1}</p>`).join("")}</div>`;
  await paste(page, `<p>Before</p><div data-columns="2">${column("Left", 60)}${column("Right", 50)}</div><p>After the columns</p>`);
  await expect(gaps(page).first()).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bands = Array.from(document.querySelectorAll(".pm-page-gap:not(.pm-page-gap-twin) .pm-page-gap-sep")).map((el) =>
          el.getBoundingClientRect(),
        );
        // No line of text may lie on the space between two pages.
        const lines = Array.from(document.querySelectorAll(".tiptap [data-column] p"));
        return {
          bands: bands.length > 0,
          crossed: lines.filter((line) => {
            const box = line.getBoundingClientRect();
            return bands.some((band) => box.top < band.bottom - 1 && box.bottom > band.top + 1);
          }).length,
        };
      }),
    )
    .toEqual({ bands: true, crossed: 0 });
});

test("Page setup changes the headings of a page from Word", async ({ page }) => {
  await loginAsGuest(page);
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /Import pages/ }).click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Import pages" });
  await dialog.getByLabel("Choose Markdown or zip files").setInputFiles([join(process.cwd(), "tests/fixtures/docx/report.docx")]);
  await dialog.getByRole("button", { name: "Import 1 page" }).click();
  await expect(dialog.getByText("Imported 1 page.")).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "View pages" }).click();
  await page.getByRole("heading", { name: /Northwind Studio/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const heading = page.locator('.tiptap h1[data-word-style="Heading1"]').first();
  await expect(heading).toBeVisible({ timeout: 20_000 });
  const look = () =>
    heading.evaluate((element) => {
      const style = getComputedStyle(element);
      return { size: Math.round(parseFloat(style.fontSize)), font: style.fontFamily, align: style.textAlign };
    });
  const before = await look();
  const second = await page.locator(".tiptap h2").first().evaluate((element) => getComputedStyle(element).fontSize);

  await page.getByRole("button", { name: "Page setup" }).first().click();
  const setup = page.getByRole("dialog").filter({ hasText: "Page setup" });
  // The dialog shows the size the heading has.
  expect(Math.round((Number(await setup.getByLabel("Heading 1 size").inputValue()) * 96) / 72)).toBe(before.size);
  await setup.getByLabel("Heading 1 size").fill("40");
  // The page changing meanwhile (a save, someone else's edit) leaves what was typed.
  await page.locator(".tiptap").first().evaluate((element) => {
    const { editor } = element as unknown as { editor: { commands: { insertContentAt: (at: number, text: string) => boolean }; state: { doc: { content: { size: number } } } } };
    editor.commands.insertContentAt(editor.state.doc.content.size - 2, " and more");
  });
  await expect(page.locator(".tiptap").first()).toContainText("and more");
  await page.waitForTimeout(500);
  await expect(setup.getByLabel("Heading 1 size")).toHaveValue("40");
  await setup.getByLabel("Base font").fill("Georgia");
  await setup.getByRole("button", { name: /^(Apply|Save|Done)/ }).click();
  await expect.poll(async () => (await look()).size).toBe(53);
  expect((await look()).font).toContain("Georgia");
  // What wasn't changed stays as Word has it.
  expect(await page.locator(".tiptap h2").first().evaluate((element) => getComputedStyle(element).fontSize)).toBe(second);
});

test("after everything is deleted the page is still a page, and typing goes on", async ({ page }) => {
  await fixedPage(page);
  await editorSurface(page).click();
  await page.keyboard.type("# Title");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Some text");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect(page.locator(".tiptap [data-pages-page]")).toHaveCount(1);
  await page.keyboard.type("Typed right away");
  await expect(page.locator(".tiptap").first()).toContainText("Typed right away");
  await expect(page.locator(".tiptap").first()).not.toContainText("Some text");
  // Long text splits into pages again.
  await paste(page, Array.from({ length: 70 }, (_, i) => `<p>Line ${i}</p>`).join(""));
  await expect(gaps(page).first()).toBeVisible({ timeout: 10_000 });
});

test("Tab in a table goes to the next cell", async ({ page }) => {
  await loginAsGuest(page);
  await editorSurface(page).click();
  await paste(page, "<table><tbody><tr><td><p>One</p></td><td><p>Two</p></td></tr></tbody></table>");
  await page.locator(".tiptap td").first().click();
  // The paste leaves the cursor in the last cell, where Tab adds a row: wait for the click to move it.
  await expect
    .poll(() =>
      page.locator(".tiptap").first().evaluate(
        (element) => (element as unknown as { editor: { state: { selection: { $from: { parent: { textContent: string } } } } } }).editor.state.selection.$from.parent.textContent,
      ),
    )
    .toBe("One");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Second");
  await expect(page.locator(".tiptap td").nth(1)).toContainText("Second");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("First");
  await expect(page.locator(".tiptap td").first()).toContainText("First");
  await expect(page.locator(".tiptap td [data-indent]")).toHaveCount(0);
});

test("superscript is drawn from its own size, and keeps it when pasted", async ({ page }) => {
  await loginAsGuest(page);
  await editorSurface(page).click();
  await paste(page, '<p>Big<span style="vertical-align: super; font-size: 9.38pt; line-height: 0" data-font-size="14pt">2</span></p>');
  const mark = page.locator('.tiptap span[data-font-size="14pt"]');
  await expect(mark).toHaveText("2");
  // Two thirds of 14pt (18.67px).
  const size = await mark.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  expect(size).toBeCloseTo(12.5, 0);
});

test("a pasted footnote is still a footnote, and superscript keeps its own size", async ({ page }) => {
  await loginAsGuest(page);
  const read = await page.evaluate(async () => {
    const { htmlToRichDocument } = await import("/src/lib/markdownToDocument.ts");
    const inline = (html: string) => htmlToRichDocument(`<p>${html}</p>`).content?.[0].content ?? [];
    return {
      notes: inline(
        'A<sup data-ooxml-inline="true" data-note="footnote" data-note-id="1" data-mark="1" data-note-text="First note">1</sup>' +
          '<sup data-ooxml-inline="true" data-note="footnote" data-note-id="1&quot;/><w:evil">x</sup>',
      ).filter((node) => node.type === "ooxmlInline"),
      sized: inline('<span style="vertical-align: super; font-size: 9.38pt" data-font-size="14pt">2</span>')[0].marks?.[0].attrs,
      foreign: inline('<span style="vertical-align: super; font-size: 28pt">2</span>')[0].marks?.[0].attrs,
      plain: inline('<span style="vertical-align: super; font-size: 0.67em">2</span>')[0].marks?.[0].attrs,
    };
  });
  expect(read.notes).toHaveLength(1);
  expect(read.notes[0].attrs).toMatchObject({ kind: "footnote", noteId: "1", mark: "1", note: "First note" });
  expect(read.notes[0].attrs?.xml).toContain('<w:footnoteReference w:id="1"/>');
  expect(read.sized).toMatchObject({ verticalAlign: "super", fontSize: "14pt" });
  expect(read.foreign).toMatchObject({ verticalAlign: "super", fontSize: "28pt" });
  expect(read.plain?.verticalAlign).toBe("super");
  expect(read.plain?.fontSize ?? null).toBeNull();
});

test("a page written here exports its lists and tables to Word as lists and tables", async ({ page }) => {
  await loginAsGuest(page);
  const { document: xml, numbering } = await page.evaluate(async () => {
    const { htmlToDocxBlob } = await import("/src/utils/exportDocument.ts");
    const { DocxPackage } = await import("/src/lib/ooxml/package.ts");
    const blob = await htmlToDocxBlob(
      "<ol><li><p>First</p><ul><li><p>Inner</p></li></ul></li><li><p>Second</p></li></ol>" +
        '<p>A <strong>bold <em>word</em></strong> here</p><ol start="4"><li><p>Fourth</p></li></ol>' +
        "<table><tbody><tr><th><p>Name</p></th><th><p>Age</p></th></tr><tr><td><p>Ada</p></td><td><p>36</p></td></tr></tbody></table>",
    );
    const pkg = await DocxPackage.load(new Uint8Array(await blob.arrayBuffer()));
    return { document: await pkg.text("word/document.xml"), numbering: await pkg.text("word/numbering.xml") };
  });
  const paragraphs = [...xml.matchAll(/<w:p>[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
  const texts = paragraphs.map((p) => [...p.matchAll(/<w:t[^>]*>([^<]*)/g)].map((m) => m[1]).join(""));
  expect(texts.filter(Boolean)).toEqual(["First", "Inner", "Second", "A bold word here", "Fourth", "Name", "Age", "Ada", "36"]);
  const numId = (text: string) => /<w:numId w:val="(\d+)"/.exec(paragraphs[texts.indexOf(text)])?.[1];
  expect(numId("First")).toBe(numId("Second"));
  expect(numId("First")).not.toBe(numId("Inner"));
  expect(numId("Fourth")).not.toBe(numId("First"));
  expect(numbering).toContain('<w:start w:val="4"/>');
  expect((xml.match(/<w:tbl>/g) ?? []).length).toBe(1);
  expect((xml.match(/<w:tr>/g) ?? []).length).toBe(2);
});
