// Desktop: files that are also kept as a page in the user's account: what the screens show about the upload.

export type CloudSyncStatus =
  | { state: "uploading" }
  | { state: "uploaded"; at: number }
  | { state: "failed"; error: string };

const statuses = new Map<string, CloudSyncStatus>();
const listeners = new Set<() => void>();

export function cloudSyncStatus(id: string): CloudSyncStatus | undefined {
  return statuses.get(id);
}

export function setCloudSyncStatus(id: string, status: CloudSyncStatus): void {
  statuses.set(id, status);
  for (const listener of listeners) listener();
}

/** Calls `listener` whenever a file's upload status changes. Returns the unsubscribe function. */
export function onCloudSyncStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
