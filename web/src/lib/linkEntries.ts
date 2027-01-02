import { isAppProtocol } from "../../../server/shared/appAddress";
import { regularStaffOrigin } from "./appPreview";
import { copyToClipboard } from "./clipboard";
import type { PageMenuEntry } from "./pageHeader/contracts";

/** What a right click offers for each page of the app. The desktop app has no tabs. */
export function linkEntries(href: string, failed: (error: Error | null) => void): PageMenuEntry[] {
  async function copy(): Promise<void> {
    failed(null);
    if (!await copyToClipboard(new URL(href, `${regularStaffOrigin()}/`).href)) failed(new Error("The link could not be copied."));
  }
  return [
    ...(isAppProtocol(location.protocol) ? [] : [{ id: "open-new-tab", label: "Open in new tab", run: () => void window.open(href, "_blank", "noopener") }]),
    { id: "copy-link", label: "Copy link", run: () => void copy() }
  ];
}
