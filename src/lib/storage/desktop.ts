// The desktop (Tauri) app: detection and calls into its Rust side (src-tauri/src/lib.rs).
//
// Nothing here loads on the website: `@tauri-apps/api` is imported only once the desktop app is detected.

type DesktopWindow = { __FORMSTR_DESKTOP__?: boolean; __TAURI_INTERNALS__?: unknown };

/** True inside the desktop app. The Rust side sets `__FORMSTR_DESKTOP__` before any page script runs. */
export function isDesktopApp(): boolean {
  if (typeof globalThis === "undefined") return false;
  const scope = globalThis as unknown as DesktopWindow;
  return scope.__FORMSTR_DESKTOP__ === true || (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window);
}

/** Calls a command of the desktop app. Throws on the website. */
export async function invokeNative<T>(command: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args as Record<string, unknown> | undefined, headers ? { headers } : undefined);
}

/** Listens for an event from the desktop app's Rust side. */
export async function listenNative(event: string, handler: () => void): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen(event, handler);
}
