import { test, expect, type Page } from "@playwright/test";
import { createAccountFromOpenModal, editorSurface, LOCAL_BLOSSOM } from "./helpers";

/**
 * The desktop app's own behaviour, in a browser: its Rust side is stood in for
 * by files kept here, which last over a reload as they do on a disk.
 */
class Desktop {
  files = new Map<string, { bytes: number[]; modified: number }>();
  docs = new Map<string, string>();
  kv: Record<string, string> = {};
  secrets: Record<string, string> = {};
  open: string[] = [];
  private clock = 1_700_000_000_000;
  private writes = new Map<number, { path: string; bytes: number[] }>();

  put(path: string, text: string) {
    this.files.set(path, { bytes: [...Buffer.from(text)], modified: (this.clock += 1000) });
  }

  text(path: string) {
    return Buffer.from(this.files.get(path)?.bytes ?? []).toString();
  }

  private stat(path: string) {
    const file = this.files.get(path);
    return file ? { size: file.bytes.length, modified: file.modified } : null;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  call(command: string, args: any, handleHeader?: string): unknown {
    switch (command) {
      case "storage_load":
        return { kv: this.kv, secrets: this.secrets };
      case "storage_apply": {
        const store = args.store === "kv" ? this.kv : this.secrets;
        Object.assign(store, args.set);
        for (const key of args.remove) delete store[key];
        return null;
      }
      case "doc_read":
        return this.docs.get(args.coordinate) ?? null;
      case "doc_write":
        this.docs.set(args.coordinate, args.json);
        return null;
      case "doc_remove":
        this.docs.delete(args.coordinate);
        return null;
      case "relay_load_all":
      case "relay_load_outbox":
        return "[]";
      case "take_open_requests":
        return this.open.splice(0).map((path) => ({ type: "file", path, name: path.split("/").pop(), ...this.stat(path) }));
      case "pages_folder":
        return "/home/me/Documents/Formstr Pages";
      case "pages_folder_remove":
        this.files.delete(args.path);
        return null;
      case "file_stat":
        return this.stat(args.path);
      case "file_read_chunk":
        return { bytes: this.files.get(args.path)?.bytes.slice(args.offset, args.offset + args.length) ?? [] };
      case "file_write_begin": {
        const handle = this.writes.size + 1;
        this.writes.set(handle, { path: args.path, bytes: [] });
        return handle;
      }
      case "file_write_chunk":
        this.writes.get(Number(handleHeader))!.bytes.push(...args);
        return null;
      case "file_write_end": {
        const { path, bytes } = this.writes.get(args.handle)!;
        if (!args.commit) return null;
        this.files.set(path, { bytes, modified: (this.clock += 1000) });
        return this.stat(path);
      }
      default:
        return null;
    }
  }
}

async function startDesktop(page: Page, desktop: Desktop) {
  await page.exposeFunction("__native", (command: string, args: unknown, handle?: string) => desktop.call(command, args, handle));
  await page.addInitScript(() => {
    type Native = (command: string, args: unknown, handle?: string) => Promise<unknown>;
    const scope = window as unknown as Record<string, unknown>;
    let callbacks = 0;
    scope.__FORMSTR_DESKTOP__ = true;
    scope.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    scope.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => (callbacks += 1),
      unregisterCallback: () => {},
      invoke: async (command: string, args: unknown, options?: { headers?: Record<string, string> }) => {
        const sent = args instanceof Uint8Array ? [...args] : (args ?? {});
        const answer = await (scope.__native as Native)(command, sent, options?.headers?.["x-handle"]);
        const bytes = (answer as { bytes?: number[] } | null)?.bytes;
        return bytes ? new Uint8Array(bytes).buffer : answer;
      },
    };
  });
}

const FILE = "/home/me/notes.md";
const warning = (page: Page) => page.getByText("This file was changed by another app.");

test("the warning that a file was changed elsewhere stays until it is settled", async ({ page }) => {
  const desktop = new Desktop();
  desktop.put(FILE, "First line\n");
  desktop.open.push(FILE);
  await startDesktop(page, desktop);
  await page.goto("/");
  await expect(editorSurface(page)).toContainText("First line", { timeout: 20_000 });
  await editorSurface(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" and mine");
  await expect.poll(() => [...desktop.docs.values()].some((copy) => copy.includes("and mine")), { timeout: 20_000 }).toBe(true);
  desktop.put(FILE, "First line, edited in another app\n");

  // Opened again, and again: the warning is there each time.
  for (let time = 0; time < 2; time += 1) {
    await page.reload();
    await expect(editorSurface(page)).toContainText("and mine", { timeout: 20_000 });
    await expect(warning(page)).toBeVisible();
    // Typing keeps the recovery copy going, on the version it was made on.
    await editorSurface(page).click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("!");
    await expect.poll(() => [...desktop.docs.values()].some((copy) => copy.includes(`mine${"!".repeat(time + 1)}`)), { timeout: 20_000 }).toBe(true);
  }

  // Turned down, a save still asks before it replaces the other app's text.
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect(warning(page)).toBeHidden();
  await editorSurface(page).click();
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Replace the changed file?")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(desktop.text(FILE)).toBe("First line, edited in another app\n");
  await editorSurface(page).click();
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Replace it" }).click();
  await expect.poll(() => desktop.text(FILE)).toContain("and mine!!");
});

test("a page's Word copy edited in Word outlives the page", async ({ page }) => {
  test.slow();
  const desktop = new Desktop();
  await startDesktop(page, desktop);
  desktop.kv["formstr:blossom-servers"] = JSON.stringify([LOCAL_BLOSSOM]);
  await page.goto("/");
  const newPage = async () => {
    await page.getByRole("button", { name: "New page" }).first().click();
    await page.getByRole("button", { name: /Start with Blank page/ }).click();
  };
  await newPage();
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await createAccountFromOpenModal(page);
  const write = async (title: string) => {
    await editorSurface(page).click();
    await page.keyboard.type(title);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => [...desktop.files.keys()].some((path) => path.endsWith(`/${title}.docx`)), { timeout: 30_000 }).toBe(true);
  };
  const remove = async () => {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: /Delete/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: /Delete|trash/i }).click();
  };
  const path = (title: string) => `/home/me/Documents/Formstr Pages/${title}.docx`;

  await write("Untouched copy");
  await remove();
  await expect.poll(() => desktop.files.has(path("Untouched copy")), { timeout: 15_000 }).toBe(false);

  await newPage();
  await write("Edited copy");
  desktop.put(path("Edited copy"), "edited in Word");
  await remove();
  await expect(page.getByText(/Its Word copy was changed in another app/)).toBeVisible({ timeout: 15_000 });
  expect(desktop.text(path("Edited copy"))).toBe("edited in Word");
});
