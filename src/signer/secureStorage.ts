// Secure storage abstraction for native platforms.
// Tauri (desktop): the app's encrypted key file (its key is in the OS keychain)
// Capacitor (Android): capacitor-secure-storage-plugin (Android Keystore)

import { kvGet, kvRemove, kvSet } from "../lib/storage/kv";

const NSEC_KEY = "formstr:nsec";

const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const isCapacitor =
  typeof window !== "undefined" && "Capacitor" in window;

export const isNativePlatform = isTauri || isCapacitor;
export { isCapacitor };

export async function saveNsec(nsec: string): Promise<void> {
  if (isTauri) {
    kvSet(NSEC_KEY, nsec);
  } else if (isCapacitor) {
    const { SecureStoragePlugin } = await import(
      "capacitor-secure-storage-plugin"
    );
    await SecureStoragePlugin.set({ key: NSEC_KEY, value: nsec });
  }
}

export async function loadNsec(): Promise<string | null> {
  if (isTauri) {
    return kvGet(NSEC_KEY);
  } else if (isCapacitor) {
    const { SecureStoragePlugin } = await import(
      "capacitor-secure-storage-plugin"
    );
    try {
      const { value } = await SecureStoragePlugin.get({ key: NSEC_KEY });
      return value;
    } catch {
      return null;
    }
  }
  return null;
}

export async function removeNsec(): Promise<void> {
  if (isTauri) {
    kvRemove(NSEC_KEY);
  } else if (isCapacitor) {
    const { SecureStoragePlugin } = await import(
      "capacitor-secure-storage-plugin"
    );
    try {
      await SecureStoragePlugin.remove({ key: NSEC_KEY });
    } catch {
      // key may not exist
    }
  }
}
