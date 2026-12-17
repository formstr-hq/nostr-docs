import { pageDeleted } from "../localFiles";
import { isDesktopApp } from "../platform";
import { removeFolderCopy } from "./pagesFolder";

/** Desktop: a deleted page's Word copy goes with it, and files synced to it stop. */
export function forgetDeletedPage(address: string): void {
  if (!isDesktopApp()) return;
  void removeFolderCopy(address);
  pageDeleted(address);
}
