import { isAppProtocol } from "../../../server/shared/appAddress";
import { desktopBridge } from "../desktop/bridge";
import { TICKET_ID_PATTERN } from "./ticketId";

export type AppPreview = { kind: "app-preview"; href: string };

let desktopOrigin: string | null = null;

/** Desktop screens without a release SHA do not carry the server address in their HTML. */
export async function readPreviewOrigin(): Promise<void> {
  if (isAppProtocol(location.protocol)) desktopOrigin = await desktopBridge().storedServerAddress();
}

export function regularStaffOrigin(): string {
  return desktopOrigin ?? (typeof location === "undefined" ? "" : location.origin);
}

/** The one rule for a link to a page of the app: the hash it opens (empty for the app's
 * front page), or null for any other link. `page` is the window that the app runs in, and
 * `server` is the Regular Staff server, whose address the Mac app's window does not have. */
export function appPageHash(url: URL, page: { protocol: string; host: string }, server: string): string | null {
  const here = url.protocol === page.protocol && url.host === page.host;
  const atServer = url.origin !== "null" && url.origin === server;
  if (!(here || atServer) || (url.pathname !== "/" && url.pathname !== "")) return null;
  if (!url.href.includes("#")) return "";
  return url.hash.startsWith("#/") ? url.hash : null;
}

const PREVIEW_PATH = new RegExp(`^/dev/tickets/${TICKET_ID_PATTERN}/[a-f0-9]{32}/`);

/** Only a generation on the connected server belongs in the viewer. A similar path
 * on a different site is still an outside link. */
export function appPreview(href: string | null, origin: string): AppPreview | null {
  if (!href || !origin || !href.includes("/dev/tickets/")) return null;
  let url: URL;
  try { url = new URL(href, origin); } catch { return null; }
  // A relative link inside a desktop HTML file resolves against the app scheme.
  if (isAppProtocol(url.protocol) && url.host === "app") {
    url = new URL(origin + url.pathname + url.search + url.hash);
  }
  if (url.origin !== origin || url.username || url.password ||
      !PREVIEW_PATH.test(url.pathname)) return null;
  return { kind: "app-preview", href: url.href };
}
